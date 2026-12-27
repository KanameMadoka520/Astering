//! Cross-process cleanup outcomes. Never hold a database connection while
//! waiting for the owner, scanning references or operating on file storage.
use super::{Result, UNAVAILABLE, confirmation::Receipt};
use sqlx::PgPool;
use std::time::Duration;

#[derive(Clone, Copy, PartialEq)]
pub(super) enum Claim {
    Local,
    Acquired,
    Completed,
}

impl Receipt<'_> {
    pub(super) async fn claim(&self, pool: &PgPool, uid: i64, expiry: i64) -> Result<Claim> {
        // A pristine .81 schema has no extensions. CLI migrations are explicit
        // and offline, never on a user-facing request.
        let shared = *self
            .storage
            .shared
            .get_or_try_init(|| async {
                sqlx::query_scalar::<_, bool>(
                    "SELECT to_regclass('public.astering_cleanup_receipts') IS NOT NULL",
                )
                .fetch_one(pool)
                .await
            })
            .await?;
        if !shared {
            return Ok(Claim::Local);
        }
        let mut tx = pool.begin().await?;
        // Bound each sweep even if a large installation has been idle for days.
        sqlx::query(
            "DELETE FROM public.astering_cleanup_receipts WHERE digest IN (
               SELECT digest FROM public.astering_cleanup_receipts
               WHERE expires_at <= floor(extract(epoch FROM now()))::bigint
               ORDER BY expires_at LIMIT 64 FOR UPDATE SKIP LOCKED)",
        )
        .execute(&mut *tx)
        .await?;
        let inserted = sqlx::query(
            "INSERT INTO public.astering_cleanup_receipts(digest,user_id,expires_at)
             VALUES($1,$2,$3) ON CONFLICT(digest) DO NOTHING",
        )
        .bind(self.key.as_slice())
        .bind(uid)
        .bind(expiry)
        .execute(&mut *tx)
        .await?;
        tx.commit().await?;
        if inserted.rows_affected() == 1 {
            return Ok(Claim::Acquired);
        }
        // A lost worker must never grant a second deletion with an ambiguous
        // outcome. A fresh preview obtains a new confirmation after repair.
        for delay in [0, 20, 50, 100, 200, 300] {
            if delay > 0 {
                tokio::time::sleep(Duration::from_millis(delay)).await;
            }
            let done=sqlx::query_scalar::<_,bool>(
                "SELECT completed FROM public.astering_cleanup_receipts WHERE digest=$1 AND user_id=$2")
                .bind(self.key.as_slice()).bind(uid).fetch_optional(pool).await?;
            match done {
                Some(true) => return Ok(Claim::Completed),
                Some(false) => (),
                None => break,
            }
        }
        Err(UNAVAILABLE)
    }

    pub(super) async fn settle(&self, pool: &PgPool, uid: i64, done: bool) -> Result<()> {
        let statement = if done {
            "UPDATE public.astering_cleanup_receipts SET completed=true
             WHERE digest=$1 AND user_id=$2 AND NOT completed"
        } else {
            "DELETE FROM public.astering_cleanup_receipts
             WHERE digest=$1 AND user_id=$2 AND NOT completed"
        };
        sqlx::query(statement)
            .bind(self.key.as_slice())
            .bind(uid)
            .execute(pool)
            .await?;
        Ok(())
    }
}
