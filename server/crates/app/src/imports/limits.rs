//! Per-provider deployment limits can reduce the independent parser and
//! worker safeguards. They cannot raise a decoder's memory ceiling.
use super::{MIB, Problem, Result, StatusCode};
use crate::config::setting;
use sqlx::{PgConnection, PgPool};
use std::time::Duration;

#[derive(Clone, Copy, Debug, Default)]
pub(in crate::imports) struct Limits {
    pub rows: usize,
    pub items: usize,
    pub entries: usize,
    pub bytes: usize,
    storage: i64,
    lease: Duration,
}

pub(super) const ITEMS: Problem = Problem::Request(
    StatusCode::BAD_REQUEST,
    14018,
    "The import contains more items than the configured maximum.",
);
pub(super) const FILES: Problem = Problem::Request(
    StatusCode::BAD_REQUEST,
    14007,
    "The export exceeds the file count or decompressed size limit.",
);
const QUOTA: Problem = Problem::Request(
    StatusCode::BAD_REQUEST,
    14007,
    "The export would exceed your storage limit for imports.",
);

type Check<T> = std::result::Result<T, &'static str>;

fn size(s: &str) -> Option<usize> {
    let s = s.trim();
    let boundary = s.find(|c: char| !c.is_ascii_digit()).unwrap_or(s.len());
    let amount = s[..boundary].parse::<usize>().ok()?;
    let shift = match s[boundary..].trim().to_ascii_lowercase().as_str() {
        "" | "b" => 0,
        "k" | "kb" | "kib" => 10,
        "m" | "mb" | "mib" => 20,
        "g" | "gb" | "gib" => 30,
        "t" | "tb" | "tib" => 40,
        _ => return None,
    };
    amount.checked_mul(1usize.checked_shl(shift)?)
}

// Go duration components as used by .81. A nonpositive duration disables
// stale claim recovery and heartbeats, but never releases an old pending file.
fn duration(text: &str) -> Option<Duration> {
    let text = text.trim();
    let mut input = text.strip_prefix(['-', '+']).unwrap_or(text);
    if input == "0" {
        return Some(Duration::ZERO);
    }
    if input.is_empty() || input.len() > 128 {
        return None;
    }
    let mut total = Duration::ZERO;
    while !input.is_empty() {
        let pos = input.find(|c: char| !c.is_ascii_digit() && c != '.')?;
        let amount = input[..pos].parse::<f64>().ok()?;
        let (unit, factor) = [
            ("ns", 1e-9),
            ("us", 1e-6),
            ("µs", 1e-6),
            ("μs", 1e-6),
            ("ms", 1e-3),
            ("s", 1.),
            ("m", 60.),
            ("h", 3600.),
        ]
        .into_iter()
        .find(|(unit, _)| input[pos..].starts_with(unit))?;
        input = &input[pos + unit.len()..];
        total = total.checked_add(Duration::try_from_secs_f64(amount * factor).ok()?)?;
    }
    if total.as_nanos() > i64::MAX as u128 {
        return None;
    }
    Some(if text.starts_with('-') {
        Duration::ZERO
    } else {
        total
    })
}

impl Limits {
    pub(super) fn load() -> Check<Self> {
        let count = |key, cap| {
            let value = setting(key, "100000")
                .parse::<i64>()
                .map_err(|_| "Invalid migration item or CSV row limit")?;
            Ok::<usize, &'static str>(if value > 0 {
                (value as usize).min(cap)
            } else {
                100_000
            })
        };
        let bytes = size(&setting("MIGRATION_VIKUNJAFILE_MAXSIZE", "256MB"))
            .ok_or("Invalid migration.vikunjafile.maxsize")?
            .min(128 * MIB);
        let entries = setting("MIGRATION_VIKUNJAFILE_MAXFILES", "10000")
            .parse::<usize>()
            .map_err(|_| "Invalid migration.vikunjafile.maxfiles")?
            .min(20_000);
        let storage = size(&setting("MIGRATION_VIKUNJAFILE_MAXUSERSTORAGE", "1GB"))
            .and_then(|n| i64::try_from(n).ok())
            .ok_or("Invalid migration.vikunjafile.maxuserstorage")?;
        let lease = duration(&setting("MIGRATION_CLAIMTIMEOUT", "5m"))
            .ok_or("Invalid migration.claimtimeout duration")?;
        if !lease.is_zero() && lease < Duration::from_secs(2) {
            tracing::warn!(
                "migration.claimtimeout is too short to distinguish a slow request from a crashed worker"
            );
        }
        Ok(Self {
            bytes,
            entries,
            storage,
            lease,
            rows: count("MIGRATION_MAXCSVROWS", 100_000)?,
            items: count("MIGRATION_MAXITEMS", 500_000)?,
        })
    }

    pub(super) async fn release(self, db: &mut PgConnection, uid: i64) -> Result<()> {
        if self.lease.is_zero() {
            return Ok(());
        }
        // Never take over, discard or infer ownership of a legacy job's blob.
        sqlx::query(
            "UPDATE migration_status SET finished_at=clock_timestamp(),active_user_id=NULL,
             error_kind='interrupted',error_message='' WHERE active_user_id=$1 AND user_id=$1
             AND upload_file_id IS NULL AND coalesce(heartbeat_at,started_at)<
             clock_timestamp()-$2::bigint*interval '1 microsecond'",
        )
        .bind(uid)
        .bind(self.lease.as_micros().max(1) as i64)
        .execute(db)
        .await?;
        Ok(())
    }

    pub(super) async fn heartbeat(self, db: &PgPool, uid: i64, run: i64) {
        if self.lease.is_zero() {
            return std::future::pending::<()>().await;
        }
        let period = (self.lease / 10).clamp(Duration::from_secs(1), Duration::from_secs(30));
        loop {
            tokio::time::sleep(period).await;
            let beat = sqlx::query(
                "UPDATE migration_status SET heartbeat_at=clock_timestamp()
                     WHERE id=$1 AND user_id=$2 AND active_user_id=$2",
            )
            .bind(run)
            .bind(uid)
            .execute(db)
            .await;
            if beat.is_ok_and(|r| r.rows_affected() == 0) {
                return;
            }
        }
    }

    pub(super) async fn check_upload(
        self,
        db: &mut PgConnection,
        uid: i64,
        projects: &[super::sources::Project],
    ) -> Result<()> {
        // Repeated references cost one imported copy for each actual use.
        let attachments = projects.iter().flat_map(|p| {
            p.background
                .iter()
                .chain(p.tasks.iter().flat_map(|task| task.attachments.iter()))
        });
        let additional = attachments
            .map(|a| a.data.len())
            .try_fold(0usize, usize::checked_add)
            .ok_or(QUOTA)?;
        self.storage(db, uid, additional).await
    }

    /// Check once before staging data and again inside the writing transaction.
    /// At the second check all staged metadata is visible, so add zero bytes.
    pub(super) async fn storage(
        self,
        db: &mut PgConnection,
        uid: i64,
        additional: usize,
    ) -> Result<()> {
        let remaining = self
            .storage
            .checked_sub(i64::try_from(additional).map_err(|_| QUOTA)?)
            .ok_or(QUOTA)?;
        let fits: bool = sqlx::query_scalar(
            "SELECT coalesce(sum(greatest(f.size,0)),0)<=$2::bigint
             FROM files f WHERE f.created_by_id=$1
             AND NOT EXISTS(SELECT FROM migration_status s WHERE s.upload_file_id=f.id)",
        )
        .bind(uid)
        .bind(remaining)
        .fetch_one(db)
        .await?;
        if fits { Ok(()) } else { Err(QUOTA) }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn legacy_budget_units_and_lease() {
        for (s, n) in [
            ("0", 0),
            ("1GB", 1_073_741_824),
            ("2MB", 2_097_152),
            ("10kb", 10240),
            ("311 B", 311),
        ] {
            assert_eq!(size(s), Some(n));
        }
        for s in ["1.5MB", "-1K", "2000PB", "999999999999999999TB"] {
            assert_eq!(size(s), None)
        }
        for (s, n) in [
            ("5m", 300000),
            ("1h30m", 5400000),
            ("0", 0),
            ("-1s", 0),
            ("10ms", 10),
            ("1.5s", 1500),
            ("1000µs", 1),
        ] {
            assert_eq!(duration(s), Some(Duration::from_millis(n)));
        }
        for s in ["", "9", "x", "10mm", "5s-1m", "1e4s", "infs", "-", "1.5.1m"] {
            assert_eq!(duration(s), None)
        }
    }
}
