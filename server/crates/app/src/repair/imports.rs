//! A legacy upload and its claim share a row, but they have independent
//! lifecycles. Preserve the original in its owner's Drive before clearing
//! the old event/cleanup pointer and releasing the interrupted claim.
use super::{Connection, Failure, HELP, Result, begin};
use crate::{Config, config};
use futures_util::TryStreamExt;
use sha2::{Digest, Sha256};

const READY: &str = "ready";
const RELEASED: &str = "already_released";
const OFFLINE: &str =
    "Stop all other database sessions and writers before confirming import repair";
const STATE: &str = "Import upload is active, missing, or unrecognized. Inspect it with --dry-run";
const CONFIRM: &str = "Import repair confirmation no longer matches. Repeat the selected --dry-run";

// Go writes timestamps in GMT. Check both the current configured lease and
// the .81 default so a shortened deployment lease is never used to age out
// an upload more aggressively during the cutover.
fn lease_micros() -> Result<i64> {
    let lease = config::duration(&config::setting("MIGRATION_CLAIMTIMEOUT", "5m"))
        .ok_or(Failure("Invalid migration.claimtimeout duration"))?;
    if lease.is_zero() {
        return Ok(0);
    }
    // PostgreSQL scales the one-microsecond interval with a double. Reject
    // values it cannot represent exactly before binding them to the query.
    let micros = i64::try_from(lease.as_micros())
        .ok()
        .filter(|value| *value <= (1_i64 << 53))
        .ok_or(Failure(
            "Migration claim timeout is too large for import repair",
        ))?;
    Ok(micros.max(300_000_000))
}

#[derive(sqlx::FromRow)]
struct Claim {
    id: i64,
    owner: i64,
    upload: Option<i64>,
    state: String,
    snapshot: String,
}

impl Claim {
    fn token(&self) -> String {
        format!("{:x}", Sha256::digest(self.snapshot.as_bytes()))
    }
}

const CLAIMS: &str = "SELECT m.id,coalesce(m.user_id,0) AS owner,m.upload_file_id AS upload,
    CASE
        WHEN m.upload_file_id IS NULL THEN
            CASE WHEN m.active_user_id IS NULL AND isfinite(m.finished_at)
                       AND m.error_kind='interrupted' THEN 'already_released' ELSE 'no_upload' END
        WHEN m.id<=0 OR coalesce(m.user_id,0)<=0 OR m.active_user_id IS DISTINCT FROM m.user_id
            OR m.finished_at IS NOT NULL OR coalesce(m.error_kind,'')<>''
            OR coalesce(m.error_message,'')<>'' OR isfinite(m.started_at) IS DISTINCT FROM true
            OR (m.heartbeat_at IS NOT NULL AND (NOT isfinite(m.heartbeat_at) OR m.heartbeat_at<m.started_at))
            OR coalesce(m.migrator_name,'') NOT IN ('csv','ticktick','vikunja-file','wekan')
            OR u.id IS NULL OR u.status IS DISTINCT FROM 0 OR coalesce(u.bot_owner_id,0)<>0
            OR f.id IS NULL OR f.id<=0 OR f.created_by_id IS DISTINCT FROM m.user_id OR coalesce(f.size,0)<=0
            OR f.name IS DISTINCT FROM m.migrator_name||'-import'
            OR f.mime IS DISTINCT FROM 'application/octet-stream'
            OR (d.file_id IS NOT NULL AND (d.owner_id IS DISTINCT FROM m.user_id
                OR d.purging IS DISTINCT FROM false OR d.trashed_at IS NOT NULL
                OR coalesce(d.revision,0)<=0 OR d.pinned IS NULL))
            OR EXISTS (SELECT FROM migration_status other WHERE other.id<>m.id AND other.upload_file_id=f.id)
            THEN 'unrecognized'
        WHEN $2::bigint=0 THEN 'lease_disabled'
        WHEN coalesce(m.heartbeat_at,m.started_at)>=(statement_timestamp() AT TIME ZONE 'UTC')
            -$2::bigint*interval '1 microsecond' THEN 'fresh'
        ELSE 'ready' END AS state,
    json_build_array(current_database(),(SELECT oid FROM pg_database WHERE datname=current_database()),
        inet_server_addr(),inet_server_port(),$2,m.id,m.xmin::text,f.id,f.xmin::text,
        d.xmin::text,u.xmin::text)::text AS snapshot
  FROM migration_status m LEFT JOIN users u ON u.id=m.user_id
  LEFT JOIN files f ON f.id=m.upload_file_id LEFT JOIN drive_files d ON d.file_id=f.id
  WHERE ($1::bigint IS NULL AND m.upload_file_id IS NOT NULL) OR m.id=$1 ORDER BY m.id";

fn status(raw: &str) -> Result<i64> {
    raw.parse::<i64>()
        .ok()
        .filter(|id| *id > 0)
        .ok_or(Failure(HELP))
}

async fn inventory(db: &mut Connection, lease: i64) -> Result<String> {
    let mut counts = [0u64; 4];
    let mut ready = Vec::new();
    let mut claims = sqlx::query_as::<_, Claim>(CLAIMS)
        .bind(None::<i64>)
        .bind(lease)
        .fetch(db);
    while let Some(claim) = claims.try_next().await? {
        let index = match claim.state.as_str() {
            READY => {
                if ready.len() < 50 {
                    ready.push(claim.id.to_string());
                }
                0
            }
            "fresh" => 1,
            "lease_disabled" => 2,
            _ => 3,
        };
        counts[index] += 1;
    }
    Ok(format!(
        "dry_run=true ready={} fresh={} lease_disabled={} unrecognized={} ready_status_ids={} more={}",
        counts[0],
        counts[1],
        counts[2],
        counts[3],
        ready.join(","),
        counts[0] - ready.len() as u64
    ))
}

async fn offline(db: &mut Connection) -> Result<()> {
    // Keep this check compatible with PostgreSQL 9.5. Autovacuum workers
    // have no session user. A connected application may hold a prepared
    // upload in memory without an open SQL transaction or heartbeat yet.
    sqlx::query("SELECT pg_stat_clear_snapshot()")
        .execute(&mut *db)
        .await?;
    let others: bool = sqlx::query_scalar(
        "SELECT EXISTS(SELECT FROM pg_stat_activity WHERE datname=current_database()
                        AND pid<>pg_backend_pid() AND usename IS NOT NULL)",
    )
    .fetch_one(db)
    .await?;
    if others {
        Err(Failure(OFFLINE))
    } else {
        Ok(())
    }
}

async fn apply(db: &mut Connection, claim: Claim, confirmation: &str) -> Result<String> {
    if claim.state == RELEASED {
        return Ok(format!("dry_run=false status_id={} released=0", claim.id));
    }
    if claim.state != READY {
        return Err(Failure(STATE));
    }
    if claim.token() != confirmation {
        return Err(Failure(CONFIRM));
    }
    let file = claim.upload.ok_or(Failure(STATE))?;
    sqlx::query(
        "INSERT INTO drive_files(file_id,owner_id,category,pinned,revision,purging)
         VALUES($1,$2,'Recovered imports',false,1,false) ON CONFLICT(file_id) DO NOTHING",
    )
    .bind(file)
    .bind(claim.owner)
    .execute(&mut *db)
    .await?;
    let changed = sqlx::query(
        "UPDATE migration_status SET finished_at=clock_timestamp() AT TIME ZONE 'UTC',
               active_user_id=NULL,upload_file_id=NULL,error_kind='interrupted',error_message=''
         WHERE id=$1 AND user_id=$2 AND active_user_id=$2 AND upload_file_id=$3 AND finished_at IS NULL",
    )
    .bind(claim.id)
    .bind(claim.owner)
    .bind(file)
    .execute(&mut *db)
    .await?
    .rows_affected();
    if changed != 1 {
        return Err(Failure(CONFIRM));
    }
    Ok(format!(
        "dry_run=false status_id={} released=1 retained_file_id={file}",
        claim.id
    ))
}

pub(super) async fn run(cfg: &Config, args: &[String]) -> Result<String> {
    let (selected, confirmation) = match args {
        [flag] if flag == "--dry-run" => (None, None),
        [id, flag] if flag == "--dry-run" => (Some(status(id)?), None),
        [id, flag, token]
            if flag == "--confirm"
                && token.len() == 64
                && token
                    .bytes()
                    .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b)) =>
        {
            (Some(status(id)?), Some(token.as_str()))
        }
        _ => return Err(Failure(HELP)),
    };
    let dry = confirmation.is_none();
    let lease = lease_micros()?;
    use sqlx::Connection as _;
    let mut db = Connection::connect_with(&cfg.database).await?;
    let mut tx = begin(&mut db, dry).await?;
    if !dry {
        offline(&mut tx).await?;
        sqlx::query("LOCK TABLE migration_status, files, drive_files, users IN ACCESS EXCLUSIVE MODE NOWAIT")
            .execute(&mut *tx)
            .await?;
        offline(&mut tx).await?;
    }
    let report = if let Some(id) = selected {
        let claim = sqlx::query_as::<_, Claim>(CLAIMS)
            .bind(id)
            .bind(lease)
            .fetch_optional(&mut *tx)
            .await?
            .ok_or(Failure(STATE))?;
        if let Some(confirmation) = confirmation {
            apply(&mut tx, claim, confirmation).await?
        } else if claim.state == READY {
            format!(
                "dry_run=true status_id={id} state={READY} confirmation={}",
                claim.token()
            )
        } else {
            format!("dry_run=true status_id={id} state={}", claim.state)
        }
    } else {
        inventory(&mut tx, lease).await?
    };
    if dry {
        tx.rollback().await?;
    } else {
        offline(&mut tx).await?;
        tx.commit().await?;
    }
    Ok(report)
}
