//! Record only the caller and operation UUID. No food, sleep, photo or reply
//! content belongs in an idempotency receipt.
use crate::{Problem, Result};
use sqlx::PgConnection;
use std::sync::atomic::{AtomicBool, Ordering};

pub(super) async fn check(db: &mut PgConnection, owner: i64, key: &str) -> Result<()> {
    let used = sqlx::query_scalar::<_, bool>(
        "SELECT EXISTS(SELECT FROM astering_wellness_operations
             WHERE owner_id=$1 AND operation_id=$2::text::uuid)",
    )
    .bind(owner)
    .bind(key)
    .fetch_one(db)
    .await?;
    if used {
        return Err(Problem::conflict());
    }
    Ok(())
}

pub(super) async fn record(db: &mut PgConnection, owner: i64, key: &str) -> Result<bool> {
    let written = sqlx::query(
        "INSERT INTO astering_wellness_operations (owner_id,operation_id)
             VALUES ($1,$2::text::uuid) ON CONFLICT DO NOTHING",
    )
    .bind(owner)
    .bind(key)
    .execute(db)
    .await?;
    Ok(written.rows_affected() == 1)
}

pub(super) async fn mark(db: &mut PgConnection, owner: i64, key: &str) -> Result<()> {
    record(db, owner, key).await.map(|_| ())
}

/// Claim a remote request in the short authorization transaction immediately
/// before sending. In-flight permission rechecks and same-request fallback
/// credentials share a single claim. No lock is held during remote I/O.
#[derive(Default)]
pub(super) struct Dispatch(AtomicBool);
impl Dispatch {
    pub(super) async fn authorize(
        &self,
        db: &mut PgConnection,
        owner: i64,
        key: &str,
    ) -> std::result::Result<(), astering_conversations::Error> {
        use astering_conversations::Error;
        if !self.0.swap(true, Ordering::Relaxed)
            && !record(db, owner, key).await.map_err(|_| Error::Changed)?
        {
            return Err(Error::Changed);
        }
        Ok(())
    }
}
