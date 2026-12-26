//! .81 token expiry and account deletion warnings remain independent of task
//! preferences. Receipts outlive an emptied inbox and never contain a token.
use super::{delivery::Outcome, projection::Letter, *};
use chrono::TimeDelta;
use zeroize::Zeroizing;

const PREPARE:&str="SELECT
    (SELECT bool_and(has_table_privilege('astering_account_warnings',action))
        FROM unnest(ARRAY['SELECT','INSERT','UPDATE','DELETE']) action)
    AND has_sequence_privilege(pg_get_serial_sequence('astering_account_warnings','id'),'USAGE')
    AND has_table_privilege('notifications','INSERT')
    AND has_table_privilege('api_tokens','SELECT')
    AND has_table_privilege('users','UPDATE')
    AND NOT EXISTS(SELECT queued_at,sending_at,finished_at FROM astering_account_warnings WHERE false)";
const MIGRATION: &str = "Account warnings require server/migrations/0006_account_warnings.up.sql";

#[derive(sqlx::FromRow)]
struct Warning {
    id: i64,
    kind: String,
    deadline: NaiveDateTime,
    attempts: i32,
    email: String,
    language: String,
    timezone: String,
    title: Option<String>,
    valid: bool,
}

fn warning_type(token: bool, remaining: TimeDelta) -> Option<&'static str> {
    if remaining <= TimeDelta::zero() {
        return None;
    }
    match token {
        true if remaining <= TimeDelta::days(1) => Some("api_token.expiring.day"),
        true if remaining <= TimeDelta::days(7) => Some("api_token.expiring.week"),
        false if remaining <= TimeDelta::days(1) => Some("deletion.1"),
        false if remaining <= TimeDelta::days(2) => Some("deletion.2"),
        false if remaining <= TimeDelta::days(3) => Some("deletion.3"),
        _ => None,
    }
}

impl Warning {
    fn letter(&self, base: &str, zone: Tz) -> Option<Letter> {
        let token = self.kind.starts_with("api_token.");
        let remaining = self.deadline - Utc::now().naive_utc();
        if !self.valid
            || self.attempts >= 5
            || warning_type(token, remaining) != Some(self.kind.as_str())
        {
            return None;
        }
        let base = base.trim_end_matches('/');
        let zone = self.timezone.parse().unwrap_or(zone);
        let date = self
            .deadline
            .and_utc()
            .with_timezone(&zone)
            .format("%Y-%m-%d %H:%M");
        let zh = self.language.to_ascii_lowercase().starts_with("zh");
        let (subject, text) = if token {
            let title = projection::clean(self.title.as_deref()?, 120);
            if zh {
                (
                    "API 令牌即将到期",
                    format!(
                        "令牌「{title}」将于 {date}（{zone}）到期。如仍需使用，请提前更新并替换应用中的令牌。\n\n{base}/user/settings/api-tokens"
                    ),
                )
            } else {
                (
                    "API token expiring",
                    format!(
                        "The API token “{title}” expires on {date} ({zone}). If you still need it, replace it in your applications before it expires.\n\n{base}/user/settings/api-tokens"
                    ),
                )
            }
        } else if zh {
            (
                "账号即将注销",
                format!(
                    "你的账号计划于 {date}（{zone}）注销。若要保留账号，请在该时间前登录并取消注销。\n\n{base}/user/settings/deletion"
                ),
            )
        } else {
            (
                "Account deletion scheduled",
                format!(
                    "Your account is scheduled for deletion on {date} ({zone}). To keep your account, sign in and cancel deletion before that time.\n\n{base}/user/settings/deletion"
                ),
            )
        };
        Some(Letter {
            address: Zeroizing::new(self.email.clone()),
            subject,
            text: Zeroizing::new(text),
        })
    }
}
impl Worker {
    pub(super) async fn warning_check(&self) -> std::result::Result<(), &'static str> {
        if self.options.warnings
            && !sqlx::query_scalar::<_, bool>(PREPARE)
                .fetch_one(self.pool())
                .await
                .map_err(|_| MIGRATION)?
        {
            return Err(MIGRATION);
        }
        Ok(())
    }

    pub(super) async fn warning_scan(&self) -> Result<()> {
        let now: NaiveDateTime = sqlx::query_scalar("SELECT timezone('UTC',statement_timestamp())")
            .fetch_one(self.pool())
            .await?;
        sqlx::query("DELETE FROM astering_account_warnings WHERE deadline<$1")
            .bind(now - TimeDelta::days(7))
            .execute(self.pool())
            .await?;
        // Never start a security notification run if disabled or the encrypted
        // settings cannot be read. The account proof queue remains separate.
        match self.app.0.system.notification_enabled().await {
            Ok(true) => {}
            Ok(false) => return Ok(()),
            Err(_) => {
                return Err(Problem::Request(
                    StatusCode::SERVICE_UNAVAILABLE,
                    1,
                    "Mail settings unavailable.",
                ));
            }
        };
        for query in [
            include_str!("warnings/countdown.sql"),
            include_str!("warnings/token.sql"),
        ] {
            let mut cursor = 0i64;
            while let Some(last) = sqlx::query_scalar::<_, Option<i64>>(query)
                .bind(now)
                .bind(cursor)
                .fetch_one(self.pool())
                .await?
            {
                cursor = last;
            }
        }
        Ok(())
    }

    pub(super) async fn send_warning(&self) -> Result<bool> {
        let mut tx = self.pool().begin().await?;
        let Some(row) = sqlx::query_as::<_, Warning>(
            "SELECT w.id,w.kind,w.deadline,w.attempts,coalesce(u.email,'') AS email,
                coalesce(u.language,'') AS language,coalesce(u.timezone,'') AS timezone,t.title,
                coalesce(u.status=0 AND coalesce(u.bot_owner_id,0)=0
                   AND w.recipient=sha256(convert_to(u.email,'UTF8'))
                   AND w.queued_at>now()-interval '24 hours' AND
                 CASE WHEN w.subject_id=0 THEN w.deadline=u.deletion_scheduled_at
                      ELSE nullif(u.deletion_scheduled_at,timestamp '0001-01-01') IS NULL
                        AND t.id IS NOT NULL AND t.expires_at=w.deadline
                        AND EXISTS(SELECT FROM notifications n WHERE n.notifiable_id=w.user_id
                            AND n.name=w.kind AND n.subject_id=w.subject_id) END,false) AS valid
             FROM astering_account_warnings w JOIN users u ON u.id=w.user_id
             LEFT JOIN api_tokens t ON t.id=w.subject_id AND t.owner_id=w.user_id
             WHERE w.sending_at IS NULL AND w.finished_at IS NULL AND w.available_at<=now()
             ORDER BY w.available_at,w.id LIMIT 1 FOR UPDATE OF w SKIP LOCKED",
        )
        .fetch_optional(&mut *tx)
        .await?
        else {
            tx.commit().await?;
            return Ok(false);
        };
        let Some(letter) = row.letter(&self.app.0.public_url, self.zone) else {
            sqlx::query(
                "UPDATE astering_account_warnings SET finished_at=clock_timestamp() WHERE id=$1",
            )
            .bind(row.id)
            .execute(&mut *tx)
            .await?;
            tx.commit().await?;
            return Ok(true);
        };
        sqlx::query("UPDATE astering_account_warnings SET sending_at=clock_timestamp(),attempts=attempts+1 WHERE id=$1")
            .bind(row.id).execute(&mut *tx).await?;
        tx.commit().await?;
        match self.transmit(letter, row.attempts).await {
            Outcome::Done => {
                sqlx::query("UPDATE astering_account_warnings SET finished_at=clock_timestamp() WHERE id=$1")
                    .bind(row.id).execute(self.pool()).await?;
            }
            Outcome::Retry(delay) => {
                sqlx::query("UPDATE astering_account_warnings SET sending_at=NULL,available_at=now()+make_interval(secs=>$2) WHERE id=$1")
                    .bind(row.id).bind(delay).execute(self.pool()).await?;
            }
            Outcome::Unconfirmed => {}
        }
        Ok(true)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn thresholds() {
        assert_eq!(
            warning_type(true, TimeDelta::days(7)),
            Some("api_token.expiring.week")
        );
        assert_eq!(
            warning_type(true, TimeDelta::minutes(1441)),
            Some("api_token.expiring.week")
        );
        assert_eq!(
            warning_type(true, TimeDelta::hours(24)),
            Some("api_token.expiring.day")
        );
        assert_eq!(warning_type(true, TimeDelta::days(8)), None);
        assert_eq!(
            warning_type(false, TimeDelta::hours(49)),
            Some("deletion.3")
        );
        assert_eq!(
            warning_type(false, TimeDelta::hours(48)),
            Some("deletion.2")
        );
        assert_eq!(
            warning_type(false, TimeDelta::hours(23)),
            Some("deletion.1")
        );
        assert_eq!(warning_type(false, TimeDelta::zero()), None);
    }
}
