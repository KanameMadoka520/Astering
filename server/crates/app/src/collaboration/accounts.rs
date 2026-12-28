//! Deployment operators control account state and credential validity only.
//! Every operation rechecks both the allowlist and current human session.
//! The audit record and the revocation must either both commit or neither.

pub(super) mod usage;

use crate::object::NamedJson;
use crate::{
    Actor, Application, Problem, Result,
    access::Tx,
    query::{Page, snapshot_instant},
};
use axum::{
    Json,
    extract::{Path, RawQuery, State},
    http::StatusCode,
};
use chrono::{NaiveDateTime, Utc};
use serde::Deserialize;
use serde_json::{Value, json};
use sqlx::{PgConnection, Row};

const FORBIDDEN: Problem =
    Problem::Request(StatusCode::FORBIDDEN, 0, "account_management_forbidden");
const PROTECTED: Problem = Problem::Request(StatusCode::FORBIDDEN, 0, "account_protected");

fn configured(uid: i64) -> bool {
    uid > 0
        && std::env::var("ASTERING_SUPERADMIN_IDS").is_ok_and(|value| {
            value
                .split(',')
                .any(|token| token.trim().parse::<i64>() == Ok(uid))
        })
}

async fn permitted(db: &mut PgConnection, actor: &Actor) -> Result<bool> {
    if !configured(actor.id()) {
        return Ok(false);
    }
    eligible(db, actor).await
}

// A queued account deletion suspends both kinds of operational access.
// The session itself remains usable to withdraw the deletion request.
async fn eligible(db: &mut PgConnection, actor: &Actor) -> Result<bool> {
    Ok(sqlx::query_scalar(
        "SELECT EXISTS(SELECT FROM users WHERE id=$1 AND status=0 AND COALESCE(bot_owner_id,0)=0
         AND (deletion_scheduled_at IS NULL OR deletion_scheduled_at=TIMESTAMP '0001-01-01'))",
    )
    .bind(actor.id())
    .fetch_one(db)
    .await?)
}

async fn authorized(app: &Application, actor: &Actor) -> Result<Tx> {
    if !configured(actor.id()) {
        return Err(FORBIDDEN);
    }
    let mut tx = app.0.auth.begin_authorized(&actor.0).await?;
    if !permitted(&mut tx, actor).await? {
        return Err(FORBIDDEN);
    }
    Ok(tx)
}

pub(super) async fn access(State(app): State<Application>, actor: Actor) -> Result<Json<Value>> {
    let mut tx = app.0.auth.begin_authorized(&actor.0).await?;
    let allowed = permitted(&mut tx, &actor).await?;
    tx.commit().await?;
    Ok(app.envelope(
        "AccountManagementAccessBodyBody",
        json!({
            "can_manage_accounts":allowed,"current_user_id":actor.id()
        }),
    ))
}

fn page(q: Option<&str>, max: u32) -> Result<Page> {
    let max = max.min(100);
    let mut p = Page::parse(q, max)?;
    if p.get("per_page").is_empty() {
        p.size = i64::from(max.min(25));
        p.offset = (p.number - 1) * p.size;
    }
    Ok(p)
}

pub(super) async fn events(
    State(app): State<Application>,
    actor: Actor,
    RawQuery(q): RawQuery,
) -> Result<Json<Value>> {
    let page = page(q.as_deref(), app.0.page_max)?;
    // The .81 journal has explicit query bounds. Account and usage lists
    // instead cap a requested page size to the service maximum.
    if page.number > 10_000_000 || page.get("per_page").parse::<u64>().is_ok_and(|v| v > 100) {
        return Err(Problem::invalid());
    }
    let target = match page.get("target_id") {
        "" => 0,
        s => s
            .parse::<i64>()
            .ok()
            .filter(|id| *id >= 0)
            .ok_or_else(Problem::invalid)?,
    };
    let mut tx = authorized(&app, &actor).await?;
    let rows=sqlx::query(
        "WITH events AS (SELECT id,actor_id,actor_username,target_id,target_username,action,old_status,
          new_status,revoked_sessions,revoked_api_tokens,reason,created FROM account_admin_events
          WHERE $1::bigint=0 OR target_id=$1)
        SELECT c.total,to_jsonb(e) AS event,e.created FROM (SELECT COUNT(*) AS total FROM events)c
        LEFT JOIN (SELECT * FROM events ORDER BY id DESC LIMIT $2 OFFSET $3)e ON true ORDER BY e.id DESC")
        .bind(target).bind(page.size).bind(page.offset).fetch_all(&mut *tx).await?;
    tx.commit().await?;
    let mut items = Vec::new();
    let mut total = 0;
    for row in rows {
        total = row.try_get("total")?;
        if let Some(mut item) = row.try_get::<Option<Value>, _>("event")? {
            item["created"] = created(row.try_get("created")?).into();
            items.push(item)
        }
    }
    Ok(page.response(&app, "PaginatedAccountAdminEvent", items, total))
}

fn created(value: Option<NaiveDateTime>) -> String {
    value.map_or_else(
        || "0001-01-01T00:00:00Z".into(),
        |v| snapshot_instant(v.and_utc()),
    )
}

type Target = std::result::Result<Path<i64>, axum::extract::rejection::PathRejection>;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Revoke {
    confirm_username: String,
    reason: Option<String>,
    #[serde(rename = "$schema")]
    _schema: Option<serde::de::IgnoredAny>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Status {
    status: i32,
    expected_status: i32,
    confirm_username: String,
    reason: Option<String>,
    #[serde(rename = "$schema")]
    _schema: Option<serde::de::IgnoredAny>,
}

pub(super) async fn status(
    State(app): State<Application>,
    actor: Actor,
    target: Target,
    NamedJson(body): NamedJson<Status>,
) -> Result<Json<Value>> {
    apply(
        &app,
        &actor,
        target,
        &body.confirm_username,
        body.reason.as_deref().unwrap_or_default(),
        Some((body.expected_status, body.status)),
    )
    .await
}

pub(super) async fn revoke(
    State(app): State<Application>,
    actor: Actor,
    target: Target,
    NamedJson(body): NamedJson<Revoke>,
) -> Result<Json<Value>> {
    apply(
        &app,
        &actor,
        target,
        &body.confirm_username,
        body.reason.as_deref().unwrap_or_default(),
        None,
    )
    .await
}

#[derive(sqlx::FromRow)]
struct User {
    id: i64,
    username: String,
    name: String,
    status: i32,
    is_admin: bool,
    bot_owner_id: i64,
    deletion_scheduled_at: Option<NaiveDateTime>,
}

struct Flags {
    status: bool,
    revoke: bool,
    reason: &'static str,
}

impl User {
    fn flags(&self, viewer: i64) -> Flags {
        let (status, revoke, reason) = if self.id == viewer {
            (false, false, "self")
        } else if configured(self.id) {
            (false, false, "superadmin")
        } else if self.bot_owner_id > 0 {
            (false, false, "bot")
        } else if self.deletion_scheduled_at.is_some() {
            (false, false, "deletion_scheduled")
        } else if self.is_admin {
            (false, true, "instance_admin")
        } else {
            match self.status {
                0 | 2 => (true, true, ""),
                1 => (false, true, "verification_required"),
                3 => (false, true, "locked"),
                _ => (false, false, "locked"),
            }
        };
        Flags {
            status,
            revoke,
            reason,
        }
    }
}

async fn apply(
    app: &Application,
    actor: &Actor,
    target: Target,
    confirmation: &str,
    reason: &str,
    update: Option<(i32, i32)>,
) -> Result<Json<Value>> {
    let Path(id) = target.map_err(|_| Problem::invalid())?;
    if id <= 0 || !(1..=250).contains(&confirmation.chars().count()) || reason.contains('\0') {
        return Err(Problem::invalid());
    }
    if reason.chars().count() > 250 {
        return Err(Problem::Request(
            StatusCode::UNPROCESSABLE_ENTITY,
            0,
            "account_reason_too_long",
        ));
    }
    if let Some((expected, status)) = update
        && (!matches!(status, 0 | 2) || !(0..=3).contains(&expected))
    {
        return Err(Problem::Request(
            StatusCode::UNPROCESSABLE_ENTITY,
            0,
            "account_status_invalid",
        ));
    }
    // Complete a read gate before attempting *any* write locks. The mutation
    // transaction takes all identity rows before sessions, including our own.
    authorized(app, actor).await?.commit().await?;
    let mut tx = app.0.pool.begin().await?;
    let locked:Vec<User>=sqlx::query_as(
        "SELECT id,username,COALESCE(name,'') AS name,status,COALESCE(is_admin,false) is_admin,COALESCE(bot_owner_id,0) bot_owner_id,
         NULLIF(deletion_scheduled_at,TIMESTAMP '0001-01-01') deletion_scheduled_at FROM users
         WHERE id IN ($1,$2) OR bot_owner_id=$2 ORDER BY id FOR UPDATE")
        .bind(actor.id()).bind(id).fetch_all(&mut *tx).await?;
    actor.0.revalidate(&mut tx).await?;
    if !permitted(&mut tx, actor).await? {
        return Err(FORBIDDEN);
    }
    let me = locked
        .iter()
        .find(|u| u.id == actor.id())
        .ok_or(FORBIDDEN)?;
    let target = locked.iter().find(|u| u.id == id).ok_or(Problem::Request(
        StatusCode::NOT_FOUND,
        0,
        "account_not_found",
    ))?;
    let flags = target.flags(actor.id());
    if !flags.revoke || (update.is_some() && !flags.status) {
        return Err(PROTECTED);
    }
    if confirmation != target.username {
        return Err(Problem::Request(
            StatusCode::CONFLICT,
            0,
            "account_confirmation_mismatch",
        ));
    }
    let affected: Vec<i64> =
        sqlx::query_scalar("SELECT id FROM users WHERE id=$1 OR bot_owner_id=$1 ORDER BY id")
            .bind(id)
            .fetch_all(&mut *tx)
            .await?;
    if affected
        .iter()
        .any(|uid| locked.binary_search_by_key(uid, |u| u.id).is_err())
    {
        return Err(Problem::Request(
            StatusCode::CONFLICT,
            0,
            "account_scope_changed",
        ));
    }
    let now = Utc::now().naive_utc();
    let (action, status) = if let Some((expected, status)) = update {
        if target.status != expected {
            return Err(Problem::Request(
                StatusCode::CONFLICT,
                0,
                "account_status_changed",
            ));
        }
        if target.status == status {
            return Err(Problem::Request(
                StatusCode::CONFLICT,
                0,
                "account_status_unchanged",
            ));
        }
        sqlx::query("UPDATE users SET status=$2,updated=$3 WHERE id=$1")
            .bind(id)
            .bind(status)
            .bind(now)
            .execute(&mut *tx)
            .await?;
        ("status_changed", status)
    } else {
        ("access_revoked", target.status)
    };
    let tokens = sqlx::query("DELETE FROM api_tokens WHERE owner_id=ANY($1)")
        .bind(&affected)
        .execute(&mut *tx)
        .await?
        .rows_affected() as i64;
    sqlx::query("DELETE FROM oauth_codes WHERE user_id=ANY($1)")
        .bind(&affected)
        .execute(&mut *tx)
        .await?;
    let sessions = sqlx::query(
        "DELETE FROM sessions WHERE id IN
        (SELECT id FROM sessions WHERE user_id=ANY($1) ORDER BY id FOR UPDATE)",
    )
    .bind(&affected)
    .execute(&mut *tx)
    .await?
    .rows_affected() as i64;
    let event:i64=sqlx::query_scalar(
        "INSERT INTO account_admin_events(actor_id,actor_username,target_id,target_username,action,old_status,
         new_status,revoked_sessions,revoked_api_tokens,reason,created)
         VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING id")
        .bind(me.id).bind(&me.username).bind(id).bind(&target.username).bind(action)
        .bind(target.status).bind(status).bind(sessions).bind(tokens).bind(reason.trim()).bind(now)
        .fetch_one(&mut *tx).await.map_err(journal_error)?;
    tx.commit().await.map_err(journal_error)?;
    app.0.usage.invalidate();
    Ok(app.envelope("AccountManagementResult",json!({
        "user_id":id,"status":status,"revoked_sessions":sessions,"revoked_api_tokens":tokens,"event_id":event
    })))
}

fn journal_error(error: sqlx::Error) -> Problem {
    // Preserve storage diagnostics without exposing a reason, token or username.
    let _ = Problem::from(error);
    Problem::Request(
        StatusCode::SERVICE_UNAVAILABLE,
        0,
        "account_operation_unavailable",
    )
}
