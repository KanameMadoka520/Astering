use super::{rules::Target, *};
use chrono::{NaiveTime, TimeDelta, TimeZone};

// Use the local calendar date on both sides of UTC midnight. The first
// occurrence wins on a fold. A spring-forward gap advances to the first
// real minute of the same day. Never create a receipt for a skipped day.
fn instant(zone: Tz, day: NaiveDate, time: NaiveTime) -> Option<NaiveDateTime> {
    let requested = day.and_time(time);
    for step in 0..=180 {
        let local = requested.checked_add_signed(TimeDelta::minutes(step))?;
        if local.date() != day {
            return None;
        }
        if let Some(at) = zone.from_local_datetime(&local).earliest() {
            return Some(at.naive_utc());
        }
    }
    None
}

#[derive(sqlx::FromRow)]
struct Receipt {
    user_id: i64,
    local_day: NaiveDate,
    trigger_at: NaiveDateTime,
    mail: bool,
    hooks: bool,
}
impl Worker {
    fn clock(&self, time: &str) -> Option<NaiveTime> {
        if time.is_empty() {
            Some(self.options.default_time)
        } else {
            NaiveTime::parse_from_str(time, "%H:%M").ok()
        }
    }

    pub(super) fn daily_matches(&self, target: &Target, at: NaiveDateTime) -> bool {
        let Some(tz) = target.zone(self.zone) else {
            return false;
        };
        let Some(time) = self.clock(&target.daily) else {
            return false;
        };
        let day = at.and_utc().with_timezone(&tz).date_naive();
        instant(tz, day, time) == Some(at)
    }

    pub(super) async fn schedule(&self) -> Result<()> {
        let mut tx = self.pool().begin().await?;
        let Some((cursor, now, sweep)) = sqlx::query_as::<_, (NaiveDateTime, NaiveDateTime, bool)>(
            "SELECT through_at,date_trunc('minute',timezone('UTC',now())),
              swept_at<=timezone('UTC',now())-interval '1 hour' FROM astering_overdue_state
             WHERE singleton FOR UPDATE SKIP LOCKED",
        )
        .fetch_optional(&mut *tx)
        .await?
        else {
            return Ok(());
        };
        if sweep {
            sqlx::query("DELETE FROM astering_notification_outbox WHERE trigger_at<$1")
                .bind(now - TimeDelta::hours(24))
                .execute(&mut *tx)
                .await?;
            sqlx::query("DELETE FROM astering_overdue_receipts WHERE trigger_at<$1")
                .bind(now - TimeDelta::days(7))
                .execute(&mut *tx)
                .await?;
            sqlx::query("UPDATE astering_overdue_state SET swept_at=$1 WHERE singleton")
                .bind(now)
                .execute(&mut *tx)
                .await?;
        }
        if self.options.overdue && now > cursor {
            let pending=sqlx::query_scalar::<_,bool>(
                "SELECT EXISTS(SELECT FROM tasks WHERE deleted_at IS NULL AND NOT coalesce(done,false)
                 AND due_date>timestamp '0001-01-01' AND due_date<$1)")
                 .bind(now).fetch_one(&mut *tx).await?;
            if pending {
                self.plan(&mut tx, cursor.max(now - TimeDelta::minutes(15)), now)
                    .await?;
            }
            sqlx::query("UPDATE astering_overdue_state SET through_at=$1 WHERE singleton")
                .bind(now)
                .execute(&mut *tx)
                .await?;
        }
        tx.commit().await?;
        Ok(())
    }

    async fn plan(
        &self,
        db: &mut PgConnection,
        cursor: NaiveDateTime,
        now: NaiveDateTime,
    ) -> Result<()> {
        let mail = self.options.capture && self.options.reminders;
        let hooks=self.app.0.capture_hooks&&sqlx::query_scalar::<_,bool>(
            "SELECT EXISTS(SELECT FROM webhooks WHERE events::jsonb ?| ARRAY['task.overdue','tasks.overdue'])")
            .fetch_one(&mut *db).await?;
        if !(mail || hooks) {
            return Ok(());
        }
        let settings = sqlx::query_as::<_, (String, String)>(
            "SELECT DISTINCT coalesce(timezone,''),overdue_tasks_reminders_time
            FROM users WHERE status=0 AND coalesce(bot_owner_id,0)=0
            AND nullif(deletion_scheduled_at,timestamp '0001-01-01') IS NULL
            AND ($1 OR (overdue_tasks_reminders_enabled AND coalesce(email,'')<>''))",
        )
        .bind(hooks)
        .fetch_all(&mut *db)
        .await?;
        let mut zones = vec![];
        let mut slots = vec![];
        let mut dates = vec![];
        let mut instants = vec![];
        for (timezone, daily) in settings {
            let Some(time) = self.clock(&daily) else {
                continue;
            };
            let zone = if timezone.is_empty() {
                self.zone
            } else if let Ok(z) = timezone.parse() {
                z
            } else {
                continue;
            };
            let from = cursor.and_utc().with_timezone(&zone).date_naive();
            let to = now.and_utc().with_timezone(&zone).date_naive();
            for date in [Some(from), (from != to).then_some(to)]
                .into_iter()
                .flatten()
            {
                let Some(at) = instant(zone, date, time) else {
                    continue;
                };
                if at <= cursor || at > now {
                    continue;
                }
                zones.push(timezone.clone());
                slots.push(daily.clone());
                dates.push(date);
                instants.push(at);
            }
        }
        if slots.is_empty() {
            return Ok(());
        }
        sqlx::query(
            "INSERT INTO astering_overdue_receipts(user_id,local_day,trigger_at,mail,hooks)
             SELECT u.id,slot.day,slot.at,
                $5 AND coalesce(u.overdue_tasks_reminders_enabled,false) AND coalesce(u.email,'')<>'',$6
             FROM users u JOIN unnest($1::text[],$2::text[],$3::date[],$4::timestamp[])
                AS slot(zone,clock,day,at)
                ON slot.zone=coalesce(u.timezone,'') AND slot.clock=u.overdue_tasks_reminders_time
             WHERE u.status=0 AND coalesce(u.bot_owner_id,0)=0
             AND nullif(u.deletion_scheduled_at,timestamp '0001-01-01') IS NULL
             AND ($6 OR ($5 AND u.overdue_tasks_reminders_enabled AND coalesce(u.email,'')<>''))
             ON CONFLICT DO NOTHING")
            .bind(zones).bind(slots).bind(dates).bind(instants).bind(mail).bind(hooks).execute(db).await?;
        Ok(())
    }

    pub(super) async fn fanout(&self) -> Result<bool> {
        let mut tx = self.pool().begin().await?;
        sqlx::query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ")
            .execute(&mut *tx)
            .await?;
        let Some(receipt) = sqlx::query_as::<_, Receipt>(
            "SELECT user_id,local_day,trigger_at,mail,hooks FROM astering_overdue_receipts
             WHERE NOT processed ORDER BY trigger_at,user_id LIMIT 1 FOR UPDATE SKIP LOCKED",
        )
        .fetch_optional(&mut *tx)
        .await?
        else {
            tx.commit().await?;
            return Ok(false);
        };
        if let Some(target) = Target::current(&mut tx, receipt.user_id).await?
            && receipt.trigger_at > Utc::now().naive_utc() - TimeDelta::hours(24)
            && self.daily_matches(&target, receipt.trigger_at)
        {
            let mail = receipt.mail
                && self.options.capture
                && self.options.reminders
                && target.overdue
                && !target.email.is_empty();
            let hooks = receipt.hooks && self.app.0.capture_hooks;
            if mail || hooks {
                let tasks = rules::overdue(&mut tx, &target, receipt.trigger_at, None).await?;
                if !tasks.is_empty() {
                    let ids = tasks.iter().map(|t| t.id).collect::<Vec<_>>();
                    if mail {
                        sqlx::query("INSERT INTO astering_notification_outbox(user_id,task_ids,trigger_at,recipient)
                                VALUES ($1,$2,$3,sha256(convert_to($4,'UTF8')))")
                                .bind(target.id).bind(&ids).bind(receipt.trigger_at).bind(&target.email)
                                .execute(&mut *tx).await?;
                    }
                    if hooks {
                        hooks::capture(&mut tx, target.id, &ids, receipt.trigger_at).await?;
                    }
                }
            }
        }
        sqlx::query(
            "UPDATE astering_overdue_receipts SET processed=true WHERE user_id=$1 AND local_day=$2",
        )
        .bind(receipt.user_id)
        .bind(receipt.local_day)
        .execute(&mut *tx)
        .await?;
        tx.commit().await?;
        Ok(true)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn at(zone: Tz, input: &str) -> String {
        let n = NaiveDateTime::parse_from_str(input, "%Y-%m-%d %H:%M").unwrap();
        instant(zone, n.date(), n.time())
            .unwrap()
            .format("%Y-%m-%d %H:%M")
            .to_string()
    }
    #[test]
    fn folds_gaps_and_midnight() {
        let ny = chrono_tz::America::New_York;
        assert_eq!(at(ny, "2026-03-08 02:35"), "2026-03-08 07:00");
        assert_eq!(at(ny, "2026-11-01 01:15"), "2026-11-01 05:15");
        assert_eq!(
            at(chrono_tz::Asia::Kathmandu, "2026-12-01 00:01"),
            "2026-11-30 18:16"
        );
        assert_eq!(
            at(chrono_tz::Pacific::Pago_Pago, "2026-12-31 23:59"),
            "2027-01-01 10:59"
        );
    }
}
