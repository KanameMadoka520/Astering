use super::*;

/// A positive ID alone is never authorization to erase a private directory.
/// Verify both the committed recovery marker and the absence of the account
/// through an independent connection. Failure leaves the marker for retry.
impl Directory {
    pub async fn cleanup_retired(&self, pool: &sqlx::PgPool, owner: Owner) -> Result<()> {
        let retired: bool = sqlx::query_scalar(
            "SELECT EXISTS(SELECT FROM astering_account_cleanup WHERE owner_id=$1)
             AND NOT EXISTS(SELECT FROM users WHERE id=$1)",
        )
        .bind(owner.0)
        .fetch_one(pool)
        .await
        .map_err(|_| Error::Storage)?;
        if !retired {
            return Err(Error::Forbidden);
        }
        self.0.live.drain_account(owner).await?;
        self.job(&self.0.writers, move |inner, cancel| {
            let account = inner.account(owner);
            let _lease = account.lifecycle.try_write().ok_or(Error::Busy)?;
            let _settings = account.settings.try_lock().ok_or(Error::Busy)?;
            *account.index.lock() = None;
            let result = storage::purge::account(&inner.base, owner, cancel);
            account.inventory.discard(owner, None);
            result
        })
        .await
    }
}
