use super::*;
use astering_conversations::Owner;

/// Lease briefly, then release the database connection while waiting for
/// independent conversation operations. A process killed here loses only the
/// lease. A raw user ID or a temporarily suspended user is never sufficient.
pub(super) async fn drain(app: &Application) -> Result<()> {
    for _ in 0..32 {
        if app.0.stopping.is_cancelled() {
            break;
        }
        let job:Option<(i64,i64)>=sqlx::query_as(
            "WITH next AS (SELECT c.owner_id FROM astering_account_cleanup c WHERE retry_at<=clock_timestamp()
              AND NOT EXISTS(SELECT FROM users WHERE id=c.owner_id) ORDER BY retry_at,owner_id LIMIT 1 FOR UPDATE SKIP LOCKED)
             UPDATE astering_account_cleanup c SET retry_at=clock_timestamp()+interval '5 minutes',
             attempts=c.attempts+1 FROM next WHERE c.owner_id=next.owner_id RETURNING c.owner_id,c.attempts")
            .fetch_optional(&app.0.pool).await?;
        let Some((id, attempt)) = job else { break };
        if finish(app, id, attempt).await.is_err() {
            tracing::warn!(id, attempt, "Private account files retained for retry");
        }
    }
    Ok(())
}
async fn finish(app: &Application, id: i64, attempt: i64) -> Result<()> {
    let owner = Owner::new(id).map_err(|_| Problem::denied())?;
    // A malformed private path must not defer unpublishing a public page.
    // Independently attempt both operations before releasing any pins.
    let unpublished = app.0.showcase.forget_retired(id).await;
    app.0
        .conversations
        .cleanup_retired(&app.0.pool, owner)
        .await
        .map_err(|_| Problem::conflict())?;
    unpublished?;
    // Conversation references must outlive the private data they protect.
    // Re-check the lease after cancellation and filesystem work.
    let mut tx = app.0.pool.begin().await?;
    let live=sqlx::query_scalar::<_,i64>("SELECT owner_id FROM astering_account_cleanup
         WHERE owner_id=$1 AND attempts=$2 AND NOT EXISTS(SELECT FROM users WHERE id=$1) FOR UPDATE")
         .bind(id).bind(attempt).fetch_optional(&mut *tx).await?;
    if live != Some(id) {
        return Err(Problem::conflict());
    }
    sqlx::query("DELETE FROM drive_chat_refs WHERE owner_id=$1")
        .bind(id)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    app.cleanup_retired_files(id, attempt).await?;
    sqlx::query(
        "DELETE FROM astering_account_cleanup WHERE owner_id=$1 AND attempts=$2
        AND NOT EXISTS(SELECT FROM users WHERE id=$1)",
    )
    .bind(id)
    .bind(attempt)
    .execute(&app.0.pool)
    .await?;
    Ok(())
}
