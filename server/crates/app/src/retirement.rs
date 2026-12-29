//! A scheduled account is not a deleted account. Every removal re-reads the
//! eligibility, ownership and collaboration graph under ordered locks. No
//! physical file is touched before a durable cleanup marker commits.
use crate::{Application, Problem, Result};
use axum::http::StatusCode;
use chrono::NaiveDateTime;
use sqlx::PgConnection;
use std::time::Duration;
use tokio::task::JoinHandle;

mod queue;

const CROSS: Problem = Problem::Request(
    StatusCode::CONFLICT,
    1054,
    "Resolve cross-project history, outstanding transfers or incomplete project ownership before deleting this account.",
);
const ACTIVE_IMPORT: Problem = Problem::Request(
    StatusCode::CONFLICT,
    1055,
    "Wait for this account's data import to finish before deleting it.",
);

impl Application {
    pub async fn start_account_expiry(
        &self,
    ) -> std::result::Result<Option<JoinHandle<()>>, &'static str> {
        match std::env::var("ASTERING_JOBS_ACCOUNT_EXPIRY") {
            Err(std::env::VarError::NotPresent) => return Ok(None),
            Ok(s) if s == "0" || s.eq_ignore_ascii_case("false") => return Ok(None),
            Ok(s) if s == "1" || s.eq_ignore_ascii_case("true") => {}
            _ => return Err("Expected ASTERING_JOBS_ACCOUNT_EXPIRY=0 or 1"),
        }
        sqlx::query("SELECT owner_id,queued_at,retry_at,attempts,file_ids FROM astering_account_cleanup LIMIT 0")
            .execute(&self.0.pool).await.map_err(|_|"Account cleanup schema unavailable")?;
        let app = self.clone();
        Ok(Some(tokio::spawn(async move {
            let mut tick = tokio::time::interval(Duration::from_secs(60));
            tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
            let mut scan = tokio::time::Instant::now();
            loop {
                tokio::select! {
                    biased;
                    _=app.0.stopping.cancelled()=>break,
                    _=app.0.pool.close_event()=>break,
                    _=tick.tick()=>(),
                }
                if scan <= tokio::time::Instant::now() {
                    if sweep(&app).await.is_err() {
                        tracing::warn!("Account expiry scan incomplete; retrying next hour");
                    }
                    scan = tokio::time::Instant::now() + Duration::from_secs(3600);
                }
                if queue::drain(&app).await.is_err() {
                    tracing::warn!("Account cleanup scan interrupted; retained for retry");
                }
            }
        })))
    }
}

async fn sweep(app: &Application) -> Result<()> {
    // Freeze the upper date only. A completed cancellation must win even
    // when an older scan already selected that account.
    let cutoff: NaiveDateTime =
        sqlx::query_scalar("SELECT statement_timestamp() AT TIME ZONE 'UTC'")
            .fetch_one(&app.0.pool)
            .await?;
    let mut after = 0i64;
    loop {
        let ids: Vec<i64> = sqlx::query_scalar(
            "SELECT id FROM users WHERE id>$1 AND deletion_scheduled_at>TIMESTAMP '0001-01-01'
             AND deletion_scheduled_at<$2 ORDER BY id LIMIT 32",
        )
        .bind(after)
        .bind(cutoff)
        .fetch_all(&app.0.pool)
        .await?;
        let Some(&next) = ids.last() else {
            return Ok(());
        };
        after = next;
        for id in ids {
            if app.0.stopping.is_cancelled() {
                return Ok(());
            }
            let mut tx = app.0.pool.begin().await?;
            match retire(&mut tx, id, Some(cutoff)).await {
                Ok(()) => tx.commit().await?,
                Err(error) => {
                    tx.rollback().await?;
                    let code = match error {
                        Problem::Auth(e) => e.code,
                        Problem::Request(_, code, _) => code,
                    };
                    tracing::warn!(id, code, "Account expiry blocked; retained for review");
                }
            }
        }
    }
}

/// A None cutoff is reserved for an already authorized immediate admin deletion.
/// Caller commits the transaction before triggering any cleanup.
pub(crate) async fn retire(
    db: &mut PgConnection,
    id: i64,
    cutoff: Option<NaiveDateTime>,
) -> Result<()> {
    if id <= 0 {
        return Err(Problem::denied());
    }
    sqlx::query("SET LOCAL lock_timeout='3s'")
        .execute(&mut *db)
        .await?;
    let accounts: Vec<i64> = sqlx::query_scalar(
        "SELECT id FROM users WHERE id=$1 OR bot_owner_id=$1 ORDER BY id FOR UPDATE",
    )
    .bind(id)
    .fetch_all(&mut *db)
    .await?;
    if accounts.binary_search(&id).is_err() {
        if cutoff.is_some() {
            return Ok(());
        }
        return Err(Problem::Request(
            StatusCode::NOT_FOUND,
            1005,
            "The user does not exist.",
        ));
    }
    let due: bool = sqlx::query_scalar(
        "SELECT $2::timestamp IS NULL OR COALESCE(deletion_scheduled_at>TIMESTAMP '0001-01-01'
        AND deletion_scheduled_at<$2,false) FROM users WHERE id=$1",
    )
    .bind(id)
    .bind(cutoff)
    .fetch_one(&mut *db)
    .await?;
    if !due {
        return Ok(());
    }
    // An in-flight bot creation may have committed between the first SELECT
    // and acquisition of the owner lock. Do not leave an orphan credential.
    let valid:bool=sqlx::query_scalar(
        "SELECT NOT EXISTS(SELECT FROM users WHERE (bot_owner_id=ANY($1) AND (bot_owner_id<>$2 OR id<>ALL($1)))
            OR (id=$2 AND COALESCE(bot_owner_id,0)>0))")
        .bind(&accounts).bind(id).fetch_one(&mut *db).await?;
    if !valid {
        return Err(CROSS);
    }
    sqlx::query(
        "SELECT id FROM teams WHERE id IN (SELECT team_id FROM team_members WHERE user_id=ANY($1))
       ORDER BY id FOR UPDATE NOWAIT",
    )
    .bind(&accounts)
    .execute(&mut *db)
    .await?;
    let projects: Vec<i64> =
        sqlx::query_scalar("SELECT id FROM projects WHERE owner_id=ANY($1) ORDER BY id FOR UPDATE")
            .bind(&accounts)
            .fetch_all(&mut *db)
            .await?;
    astering_identity::check_account_removal(db, id).await?;
    if sqlx::query_scalar::<_, bool>(
        "SELECT EXISTS(SELECT FROM migration_status WHERE active_user_id=ANY($1))",
    )
    .bind(&accounts)
    .fetch_one(&mut *db)
    .await?
    {
        return Err(ACTIVE_IMPORT);
    }
    let blocked: bool = sqlx::query_scalar(include_str!("retirement/blocked.sql"))
        .bind(&accounts)
        .bind(&projects)
        .fetch_one(&mut *db)
        .await?;
    if blocked {
        return Err(CROSS);
    }

    // Matching the public API, lock default preferences before deleting any
    // view, and refuse a concurrent update rather than stomping its value.
    sqlx::query("SELECT id FROM users WHERE default_project_id=ANY($1) ORDER BY id FOR NO KEY UPDATE NOWAIT")
        .bind(&projects).execute(&mut *db).await?;
    let mut files = if projects.is_empty() {
        vec![]
    } else {
        Application::erase_locked_projects(db, &projects, None).await?
    };
    // Attachment and restore take a shared lock on each label. Re-read
    // their surviving task and version references in the next statement.
    sqlx::query("SELECT id FROM labels WHERE created_by_id=ANY($1) ORDER BY id FOR UPDATE NOWAIT")
        .bind(&accounts)
        .execute(&mut *db)
        .await?;
    let (removed, private): (Vec<i64>, Vec<i64>) =
        sqlx::query_as(include_str!("retirement/account.sql"))
            .bind(&accounts)
            .fetch_one(&mut *db)
            .await?;
    if removed != accounts {
        return Err(Problem::conflict());
    }
    files.extend(private);
    files.sort_unstable();
    files.dedup();
    // An untracked numeric file is never a candidate, even if a damaged
    // legacy reference happens to contain its ID. Only a locked file row
    // can enter the durable retry list. IDs are immutable and never reused.
    files = sqlx::query_scalar("SELECT id FROM files WHERE id=ANY($1) ORDER BY id FOR UPDATE")
        .bind(&files)
        .fetch_all(&mut *db)
        .await?;
    // A previous marker for the same ID indicates unsafe account-ID reuse.
    // The conflict must roll the entire account operation back.
    sqlx::query("INSERT INTO astering_account_cleanup(owner_id,file_ids)
          SELECT uid,CASE WHEN uid=$2 THEN $3 ELSE '{}'::bigint[] END FROM unnest($1::bigint[]) AS ids(uid)")
        .bind(&accounts).bind(id).bind(&files).execute(db).await?;
    Ok(())
}

pub(super) async fn cleanup_after_delete(
    app: &Application,
) -> std::result::Result<(), &'static str> {
    queue::drain(app)
        .await
        .map_err(|_| "Account deleted. Retry pending file cleanup before rollback.")
}
