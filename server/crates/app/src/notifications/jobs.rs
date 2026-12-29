//! Opt-in, local-only scheduling. A database cursor and delivery receipts
//! commit atomically with the .81 inbox. No external service is contacted.
use super::*;
use chrono::Duration;
use sqlx::PgPool;
use std::time::Duration as Sleep;
use tokio::task::JoinHandle;

const PREPARE: &str = "SELECT
    has_table_privilege('astering_reminder_state','SELECT') AND
    has_table_privilege('astering_reminder_state','UPDATE') AND
    has_table_privilege('astering_reminder_receipts','INSERT') AND
    has_table_privilege('astering_reminder_receipts','SELECT') AND
    has_table_privilege('astering_reminder_receipts','DELETE') AND
    has_table_privilege('notifications','INSERT') AND EXISTS(
      SELECT through_at,swept_at FROM astering_reminder_state WHERE singleton)
    AND NOT EXISTS(SELECT reminder_id,task_id,trigger_at,trigger_minute
                   FROM astering_reminder_receipts WHERE false)";
const UNAVAILABLE: &str = "Notification scheduling requires server/migrations/0001_reminders.up.sql and database write permissions";
const DELIVER: &str = concat!(include_str!("audience.sql"), include_str!("due.sql"));

impl Application {
    /// Start only in explicitly selected worker processes, after the lab
    /// migration. Do not silently drop a requested background service.
    pub async fn start_reminders(
        &self,
    ) -> std::result::Result<Option<JoinHandle<()>>, &'static str> {
        match std::env::var("ASTERING_JOBS_REMINDERS") {
            Err(std::env::VarError::NotPresent) => return Ok(None),
            Ok(s) if s == "0" || s.eq_ignore_ascii_case("false") => return Ok(None),
            Ok(s) if s == "1" || s.eq_ignore_ascii_case("true") => {}
            _ => return Err("Expected ASTERING_JOBS_REMINDERS=0 or 1"),
        }
        let pool = self.0.pool.clone();
        if !sqlx::query_scalar::<_, bool>(PREPARE)
            .fetch_one(&pool)
            .await
            .map_err(|_| UNAVAILABLE)?
        {
            return Err(UNAVAILABLE);
        }
        let stopping = self.0.stopping.clone();
        Ok(Some(tokio::spawn(async move {
            while !stopping.is_cancelled() {
                let delay = match tick(&pool).await {
                    Ok(true) => Sleep::from_millis(100),
                    Ok(false) => Sleep::from_secs(10),
                    Err(_) => {
                        tracing::warn!("Reminder scan rolled back; retrying the same window");
                        Sleep::from_secs(10)
                    }
                };
                tokio::select! {
                    _=tokio::time::sleep(delay)=>{},
                    _=pool.close_event()=>break,
                    _=stopping.cancelled()=>break,
                }
            }
        })))
    }
}

#[derive(sqlx::FromRow)]
struct Due {
    id: i64,
    task_id: i64,
    project_id: i64,
    trigger_at: NaiveDateTime,
    offset_seconds: i64,
}
impl Due {
    async fn persist(&self, db: &mut PgConnection) -> Result<()> {
        sqlx::query(DELIVER)
            .bind(self.task_id)
            .bind(self.project_id)
            .bind(self.id)
            .bind(self.trigger_at)
            .execute(db)
            .await?;
        Ok(())
    }
}
const BATCH: i64 = 128;
struct Range {
    from: NaiveDateTime,
    until: NaiveDateTime,
}
impl Range {
    fn bounded(since: NaiveDateTime, now: NaiveDateTime) -> Self {
        // Backfill brief restarts without flooding users with days-old
        // notifications. Do not announce triggers before they are due.
        let from = since.max(now - Duration::minutes(15));
        let until = now.min(from + Duration::minutes(1));
        Self { from, until }
    }
    async fn absolute(&self, db: &mut PgConnection) -> Result<()> {
        let mut cursor = (self.from, 0i64);
        loop {
            let batch = sqlx::query_as::<_, Due>(
                "SELECT r.id,t.id AS task_id,t.project_id,
                r.reminder AS trigger_at,0::bigint AS offset_seconds FROM task_reminders r
                JOIN tasks t ON t.id=r.task_id JOIN projects p ON t.project_id=p.id
                WHERE r.relative_to IS DISTINCT FROM 'routine_period_end' AND r.reminder<$2
                AND (r.reminder,r.id)>($1,$3) AND NOT coalesce(t.done,false)
                AND t.deleted_at IS NULL AND NOT p.is_archived
                ORDER BY r.reminder,r.id LIMIT $4",
            )
            .bind(cursor.0)
            .bind(self.until)
            .bind(cursor.1)
            .bind(BATCH)
            .fetch_all(&mut *db)
            .await?;
            let more = batch.len() == BATCH as usize;
            for row in batch {
                cursor = (row.trigger_at, row.id);
                row.persist(db).await?;
            }
            if !more {
                return Ok(());
            }
        }
    }

    async fn routines(&self, db: &mut PgConnection) -> Result<()> {
        let mut cursor = 0i64;
        loop {
            let batch=sqlx::query_as::<_,Due>("SELECT r.id,t.id AS task_id,t.project_id,
                r.reminder AS trigger_at,coalesce(r.relative_period,0) AS offset_seconds
                FROM task_reminders r JOIN tasks t ON t.id=r.task_id JOIN projects p ON t.project_id=p.id
                JOIN task_routines c ON c.task_id=t.id AND c.enabled AND NOT c.paused
                WHERE r.relative_to='routine_period_end' AND r.id>$1
                AND NOT coalesce(t.done,false) AND t.deleted_at IS NULL AND NOT p.is_archived
                ORDER BY r.id LIMIT $2").bind(cursor).bind(BATCH).fetch_all(&mut *db).await?;
            if batch.is_empty() {
                return Ok(());
            }
            let more = batch.len() == BATCH as usize;
            let ids: Vec<_> = batch.iter().map(|r| r.task_id).collect();
            // The final instant belongs to the next period. Include the
            // previous period for zero-offset midnight resets and the period
            // after a reset when its reminder sits near the start.
            let first = self.from - Duration::microseconds(1);
            let last = self.until - Duration::microseconds(1);
            let left = windows(db, &ids, first.and_utc()).await?;
            let right = windows(db, &ids, last.and_utc()).await?;
            for mut row in batch {
                cursor = row.id;
                for map in [&left, &right] {
                    let Some(&period) = map.get(&row.task_id) else {
                        continue;
                    };
                    if let Some(at) = project(period, row.offset_seconds)
                        && (self.from..self.until).contains(&at)
                    {
                        row.trigger_at = at;
                        row.persist(db).await?;
                        break;
                    }
                }
            }
            if !more {
                return Ok(());
            }
        }
    }
}

use crate::client_notifications::schedule::routine_at as project;
use crate::tasks::routine::reminder_windows as windows;

async fn tick(pool: &PgPool) -> Result<bool> {
    let mut tx = pool.begin().await?;
    sqlx::query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ")
        .execute(&mut *tx)
        .await?;
    let Some((since, swept, now)) =
        sqlx::query_as::<_, (NaiveDateTime, NaiveDateTime, NaiveDateTime)>(
            "SELECT through_at,swept_at,statement_timestamp() AT TIME ZONE 'UTC'
         FROM astering_reminder_state WHERE singleton FOR UPDATE SKIP LOCKED",
        )
        .fetch_optional(&mut *tx)
        .await?
    else {
        return Ok(false);
    };
    if since >= now {
        return Ok(false);
    }
    let window = Range::bounded(since, now);
    window.absolute(&mut tx).await?;
    window.routines(&mut tx).await?;
    let mut sweep = swept;
    if now - swept >= Duration::hours(1) {
        sqlx::query("DELETE FROM astering_reminder_receipts WHERE trigger_at<$1")
            .bind(now - Duration::days(7))
            .execute(&mut *tx)
            .await?;
        sweep = now;
    }
    sqlx::query("UPDATE astering_reminder_state SET through_at=$1,swept_at=$2 WHERE singleton")
        .bind(window.until)
        .bind(sweep)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    Ok(window.until < now)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn bounded_recovery() {
        let now = chrono::DateTime::<Utc>::UNIX_EPOCH.naive_utc();
        let range = Range::bounded(now - Duration::days(100), now);
        assert_eq!(range.from, now - Duration::minutes(15));
        assert_eq!(range.until - range.from, Duration::minutes(1));
        assert_eq!(Range::bounded(now - Duration::seconds(5), now).until, now);
    }
}
