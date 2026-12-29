//! Account deletion is serialized with owner-issued credentials and bot
//! writes. Maintain authorship on surviving shared tasks, versions and logs.
use super::*;

pub(super) async fn delete(
    State(app): State<Application>,
    actor: Actor,
    Path(id): Path<i64>,
    headers: HeaderMap,
) -> Result<StatusCode> {
    let mut tx = app.0.auth.begin_authorized(&actor.0).await?;
    let bot = one(&mut tx, actor.id(), id, true).await?;
    check_revision(&app, &headers, &bot)?;
    // Membership edits take team locks before looking up users. Fail fast
    // on an in-flight edit rather than waiting with the bot row locked.
    sqlx::query(
        "SELECT id FROM teams WHERE id IN (SELECT team_id FROM team_members WHERE user_id=$1)
        ORDER BY id FOR UPDATE NOWAIT",
    )
    .bind(id)
    .execute(&mut *tx)
    .await?;
    // A legacy bot may have acquired a project or private workspace via an
    // older scope. Never silently transfer ownership or strand private data.
    // As with team member removal, keep the successor eligible until commit.
    // A user already scheduled for erasure cannot be the last administrator.
    let blocked: bool=sqlx::query_scalar("SELECT
           EXISTS(SELECT FROM projects WHERE owner_id=$1)
        OR EXISTS(SELECT FROM users WHERE bot_owner_id=$1)
        OR EXISTS(SELECT FROM users WHERE id=$1 AND (is_admin OR avatar_file_id>0 OR export_file_id>0))
        OR EXISTS(SELECT FROM aster_notes WHERE owner_id=$1)
        OR EXISTS(SELECT FROM compass_spaces WHERE owner_id=$1 AND team_id=0)
        OR EXISTS(SELECT FROM drive_chat_refs WHERE owner_id=$1)
        OR EXISTS(SELECT FROM team_members m WHERE m.user_id=$1 AND m.admin AND NOT EXISTS(
            SELECT FROM team_members k JOIN users u ON u.id=k.user_id
            WHERE k.team_id=m.team_id AND k.admin AND k.user_id<>$1 AND u.status=0 AND coalesce(u.bot_owner_id,0)=0
             AND NULLIF(u.deletion_scheduled_at,TIMESTAMP '0001-01-01') IS NULL
             ORDER BY u.id LIMIT 1 FOR SHARE OF u NOWAIT))")
        .bind(id).fetch_one(&mut *tx).await?;
    if blocked {
        return Err(Problem::Request(
            StatusCode::CONFLICT,
            0,
            "Transfer the bot's owned resources or sole administrative role before deleting it.",
        ));
    }
    // Static relation names only. Shared task data, authors and check-in
    // facts are distinct from a bot's private access, preferences or inbox.
    for (column, tables) in [
        ("owner_id", &["api_tokens", "saved_filters"][..]),
        (
            "user_id",
            &[
                "task_assignees",
                "subscriptions",
                "team_members",
                "users_projects",
                "reactions",
                "favorites",
                "task_unread_statuses",
                "sessions",
                "totp",
                "oauth_codes",
                "user_tokens",
            ][..],
        ),
        ("created_by_id", &["webhooks", "user_invite_links"][..]),
        ("notifiable_id", &["notifications"][..]),
        ("shared_by_id", &["link_shares"][..]),
    ] {
        for table in tables {
            sqlx::QueryBuilder::<sqlx::Postgres>::new("DELETE FROM ")
                .push(table)
                .push(" WHERE ")
                .push(column)
                .push("=$1")
                .build()
                .bind(id)
                .execute(&mut *tx)
                .await?;
        }
    }
    sqlx::query("DELETE FROM ai_connection_shares WHERE owner_id=$1 OR recipient_id=$1")
        .bind(id)
        .execute(&mut *tx)
        .await?;
    let retired = sqlx::query("DELETE FROM users WHERE id=$1 AND bot_owner_id=$2")
        .bind(id)
        .bind(actor.id())
        .execute(&mut *tx)
        .await?;
    if retired.rows_affected() != 1 {
        return Err(OWNER);
    }
    tx.commit().await?;
    crate::drive::reap_bot(&app, id).await;
    Ok(StatusCode::NO_CONTENT)
}
