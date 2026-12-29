//! An ordinary DELETE creates a recoverable task tombstone. This optional
//! worker is the *only* automatic route to physical removal. Start it only
//! after the rollback rehearsal. No destination outside this database or the
//! configured local file store is contacted.
use super::*;
use chrono::{NaiveDateTime, Timelike, Utc};
use std::collections::{BTreeMap, BTreeSet};
use std::time::Duration;
use tokio::task::JoinHandle;

const BATCH: i64 = 512;
const CANDIDATES: &str = "SELECT t.project_id,t.id FROM tasks t
    WHERE t.id>$1 AND t.deleted_at<$2 AND t.project_id>0
      AND NOT EXISTS(SELECT FROM project_version_task_refs v WHERE v.task_id=t.id)
    ORDER BY t.id LIMIT $3";

impl Application {
    pub async fn start_task_expiry(
        &self,
    ) -> std::result::Result<Option<JoinHandle<()>>, &'static str> {
        match std::env::var("ASTERING_JOBS_TASK_EXPIRY") {
            Err(std::env::VarError::NotPresent) => return Ok(None),
            Ok(s) if s == "0" || s.eq_ignore_ascii_case("false") => return Ok(None),
            Ok(s) if s == "1" || s.eq_ignore_ascii_case("true") => {}
            _ => return Err("Expected ASTERING_JOBS_TASK_EXPIRY=0 or 1"),
        }
        sqlx::query(
            "SELECT t.deleted_at,r.task_id,e.entity_id FROM tasks t,
            project_version_task_refs r,project_version_entities e LIMIT 0",
        )
        .execute(&self.0.pool)
        .await
        .map_err(|_| "Task retention schema unavailable")?;
        let app = self.clone();
        Ok(Some(tokio::spawn(async move {
            while !app.0.stopping.is_cancelled() {
                if sweep(&app).await.is_err() {
                    tracing::warn!("Expired task scan stopped; retrying next hour");
                }
                tokio::select! {
                    _=tokio::time::sleep(until_next_hour(Utc::now().naive_utc()))=>{},
                    _=app.0.stopping.cancelled()=>break,
                    _=app.0.pool.close_event()=>break,
                }
            }
        })))
    }
}
fn until_next_hour(t: NaiveDateTime) -> Duration {
    Duration::from_secs(u64::from(3600 - t.minute() * 60 - t.second()))
}

async fn sweep(app: &Application) -> Result<()> {
    let cutoff: NaiveDateTime =
        sqlx::query_scalar("SELECT clock_timestamp() AT TIME ZONE 'UTC' - interval '30 days'")
            .fetch_one(&app.0.pool)
            .await?;
    let mut after = 0i64;
    loop {
        let rows: Vec<(i64, i64)> = sqlx::query_as(CANDIDATES)
            .bind(after)
            .bind(cutoff)
            .bind(BATCH)
            .fetch_all(&app.0.pool)
            .await?;
        let Some(&(_, last)) = rows.last() else {
            return Ok(());
        };
        after = last;
        let more = rows.len() == BATCH as usize;
        // A missing retention pin on a damaged import must not destroy the
        // only remaining comments and check-ins. Probe old manifests once per
        // batch, not once per project or task. Healthy records only need pins.
        let protected=sqlx::query_scalar::<_,String>(
            "SELECT DISTINCT entity_id FROM project_version_entities WHERE kind='task' AND entity_id=ANY($1)")
            .bind(rows.iter().map(|(_,t)|t.to_string()).collect::<Vec<_>>())
            .fetch_all(&app.0.pool).await?.into_iter().collect::<BTreeSet<_>>();
        if !protected.is_empty() {
            tracing::warn!(
                retained = protected.len(),
                "Incomplete project history pin set; check migration"
            );
        }
        let mut groups = BTreeMap::<i64, Vec<i64>>::new();
        for (project, task) in rows {
            if !protected.contains(&task.to_string()) {
                groups.entry(project).or_default().push(task);
            }
        }
        for (project, tasks) in groups {
            if app.0.stopping.is_cancelled() {
                return Ok(());
            }
            if expire(app, project, &tasks, cutoff).await.is_err() {
                tracing::warn!(project, "Could not commit task cleanup; retrying next hour");
            }
        }
        if !more {
            return Ok(());
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
}

async fn expire(app: &Application, project: i64, ids: &[i64], cutoff: NaiveDateTime) -> Result<()> {
    let mut tx = app.0.pool.begin().await?;
    // This transaction never needs a second project. Writers and restores
    // already hold this gate before acquiring any task rows. Skip rather than
    // slowing foreground work, then re-read all predicates in a new statement.
    let locked =
        sqlx::query_scalar::<_, i64>("SELECT id FROM projects WHERE id=$1 FOR UPDATE SKIP LOCKED")
            .bind(project)
            .fetch_optional(&mut *tx)
            .await?;
    if locked.is_none() {
        return Ok(());
    }
    let current: Vec<i64> = sqlx::query_scalar(
        "SELECT id FROM tasks t WHERE project_id=$1 AND id=ANY($2) AND deleted_at<$3
            AND NOT EXISTS(SELECT FROM project_version_task_refs v WHERE v.task_id=t.id)
            ORDER BY id FOR UPDATE SKIP LOCKED",
    )
    .bind(project)
    .bind(ids)
    .bind(cutoff)
    .fetch_all(&mut *tx)
    .await?;
    let files = purge(&mut tx, &current).await?;
    tx.commit().await?;
    drive::reap_attachments(app, &files).await;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn follows_the_next_hour() {
        let t = chrono::NaiveDate::from_ymd_opt(2026, 1, 1).unwrap();
        for (min, sec, expected) in [(0, 0, 3600), (10, 9, 2991), (59, 59, 1)] {
            assert_eq!(
                until_next_hour(t.and_hms_opt(23, min, sec).unwrap()).as_secs(),
                expected
            );
        }
    }
}
