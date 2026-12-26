use super::{projection::Letter, rules::Target, *};

#[derive(sqlx::FromRow)]
struct Job {
    id: i64,
    user_id: i64,
    notification_id: Option<i64>,
    task_ids: Option<Vec<i64>>,
    trigger_at: NaiveDateTime,
    attempts: i32,
    valid: bool,
}

#[derive(sqlx::FromRow)]
struct Notice {
    project_id: i64,
    #[sqlx(flatten)]
    event: Event,
}

pub(super) enum Outcome {
    Done,
    Retry(f64),
    Unconfirmed,
}

impl Worker {
    async fn letter(&self, db: &mut PgConnection, job: &Job) -> Result<Option<Letter>> {
        if !job.valid || job.attempts >= 5 {
            return Ok(None);
        }
        let Some(target) = Target::current(db, job.user_id).await? else {
            return Ok(None);
        };
        let Some(tz) = target.zone(self.zone) else {
            return Ok(None);
        };
        let url = &self.app.0.public_url;
        if let Some(id) = job.notification_id {
            let Some(mut item) = sqlx::query_as::<_, Notice>(
                "SELECT id,project_id,name,notification,read_at,created FROM notifications
                    WHERE id=$1 AND notifiable_id=$2 AND created=$3",
            )
            .bind(id)
            .bind(target.id)
            .bind(job.trigger_at)
            .fetch_optional(&mut *db)
            .await?
            else {
                return Ok(None);
            };
            if (item.event.name == "task.reminder" && !self.options.reminders)
                || !rules::allowed(db, &target, item.project_id, &item.event).await?
            {
                return Ok(None);
            }
            refresh_users(db, std::slice::from_mut(&mut item.event)).await?;
            return Ok(Letter::event(url, &target, &item.event, tz));
        }
        let Some(ids) = job.task_ids.as_deref() else {
            return Ok(None);
        };
        if !target.overdue
            || !self.options.reminders
            || !self.daily_matches(&target, job.trigger_at)
        {
            return Ok(None);
        }
        let rows = rules::overdue(db, &target, job.trigger_at, Some(ids)).await?;
        Ok(Letter::summary(url, &target, &rows, tz))
    }

    pub(super) async fn dispatch(&self) -> Result<bool> {
        let mut tx = self.pool().begin().await?;
        sqlx::query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ")
            .execute(&mut *tx)
            .await?;
        let Some(job) = sqlx::query_as::<_, Job>(
            "SELECT o.id,o.user_id,o.notification_id,o.task_ids,o.trigger_at,o.attempts,
                o.trigger_at>timezone('UTC',now())-interval '24 hours'
                AND o.recipient=sha256(convert_to(coalesce(u.email,''),'UTF8')) AS valid
             FROM astering_notification_outbox o JOIN users u ON u.id=o.user_id
             WHERE o.available_at<=now() AND o.sending_at IS NULL
             ORDER BY o.available_at,o.id LIMIT 1 FOR UPDATE OF o SKIP LOCKED",
        )
        .fetch_optional(&mut *tx)
        .await?
        else {
            tx.commit().await?;
            return Ok(false);
        };
        let Some(letter) = self.letter(&mut tx, &job).await? else {
            sqlx::query("DELETE FROM astering_notification_outbox WHERE id=$1")
                .bind(job.id)
                .execute(&mut *tx)
                .await?;
            tx.commit().await?;
            return Ok(true);
        };
        // Claim before any network I/O. If the process crashes after SMTP DATA,
        // automatic replay would be unsafe. Leave uncertain claims for review.
        sqlx::query(
            "UPDATE astering_notification_outbox
            SET sending_at=clock_timestamp(),attempts=attempts+1 WHERE id=$1",
        )
        .bind(job.id)
        .execute(&mut *tx)
        .await?;
        tx.commit().await?;

        match self.transmit(letter, job.attempts).await {
            Outcome::Done => {
                sqlx::query("DELETE FROM astering_notification_outbox WHERE id=$1")
                    .bind(job.id)
                    .execute(self.pool())
                    .await?;
            }
            Outcome::Retry(delay) => {
                sqlx::query(
                    "UPDATE astering_notification_outbox SET sending_at=NULL,
                   available_at=now()+make_interval(secs=>$2) WHERE id=$1",
                )
                .bind(job.id)
                .bind(delay)
                .execute(self.pool())
                .await?;
            }
            Outcome::Unconfirmed => {}
        }
        Ok(true)
    }

    pub(super) async fn transmit(&self, letter: Letter, attempts: i32) -> Outcome {
        let delivery =
            self.app
                .0
                .system
                .notification(&letter.address, letter.subject, &letter.text);
        match tokio::time::timeout(Duration::from_secs(30), delivery).await {
            Ok(Ok(())) => Outcome::Done,
            Ok(Err(stage @ ("settings" | "connect" | "secure connection" | "ehlo")))
                if (0..4).contains(&attempts) =>
            {
                tracing::warn!(stage, "Notification mail deferred before submission");
                Outcome::Retry(f64::from(10i32 << attempts))
            }
            Err(_) | Ok(Err("delivery")) => {
                tracing::warn!("Mail submission unconfirmed; automatic replay suppressed");
                Outcome::Unconfirmed
            }
            Ok(Err(stage)) => {
                tracing::warn!(stage, "Notification mail not submitted");
                Outcome::Done
            }
        }
    }
}
