//! .81 API token management is available to active, human SID holders only.
//! Cleartext keys appear solely in a successful issuance response.
use crate::object::NamedJson;
mod bots;
pub(crate) mod personal_scopes;
mod project_scopes;
pub(crate) mod scopes;
pub(crate) mod task_scopes;
pub(crate) mod team_scopes;
pub(crate) use scopes::authorize;

use crate::{
    Actor, Application, Problem, Result,
    access::SharedActor,
    query::{Page, stamp},
};
use astering_identity::Permissions;
use axum::{
    Json, Router,
    extract::{DefaultBodyLimit, Path, RawQuery, State},
    http::StatusCode,
    routing::{delete, get},
};
use chrono::{DateTime, NaiveDateTime, Utc};
use serde::Deserialize;
use serde_json::{Value, json};
use sqlx::{PgConnection, types::Json as DbJson};

const UNKNOWN: Problem = Problem::Request(
    StatusCode::NOT_FOUND,
    14017,
    "The API token does not exist.",
);
const OWNER: Problem = Problem::Request(StatusCode::NOT_FOUND, 1005, "The user does not exist.");
const SCOPE: Problem = Problem::Request(
    StatusCode::BAD_REQUEST,
    14002,
    "The API token permission is not available.",
);

pub(crate) fn routes() -> Router<Application> {
    Router::new()
        .merge(bots::routes())
        .route("/routes", get(available))
        .route("/tokens", get(list).post(create))
        .route("/tokens/{token}", delete(remove))
        .layer(DefaultBodyLimit::max(64 * 1024))
}

async fn available(State(app): State<Application>, actor: SharedActor) -> Result<Json<Value>> {
    if matches!(actor, SharedActor::Link(_)) {
        return Err(Problem::denied());
    }
    Ok(Json(scopes::catalog(&app)))
}

#[derive(sqlx::FromRow)]
struct Record {
    id: i64,
    owner_id: i64,
    title: String,
    permissions: DbJson<Permissions>,
    created: NaiveDateTime,
    expires_at: NaiveDateTime,
}

impl Record {
    fn json(self) -> Value {
        json!({"id":self.id,"owner_id":self.owner_id,"title":self.title,"permissions":self.permissions.0,
            "created":stamp(Some(self.created)),"expires_at":stamp(Some(self.expires_at))})
    }
}

async fn owner(db: &mut PgConnection, user: i64, requested: i64, issue: bool) -> Result<i64> {
    if requested == 0 || requested == user {
        return Ok(user);
    }
    if requested < 1 {
        return Err(OWNER);
    }
    const SELECT_ONE: &str = "SELECT id FROM users WHERE id=$1 AND bot_owner_id=$2";
    sqlx::query_scalar(if issue {
        const_str::concat!(SELECT_ONE, " AND status=0 FOR SHARE")
    } else {
        SELECT_ONE
    })
    .bind(requested)
    .bind(user)
    .fetch_optional(db)
    .await?
    .ok_or(OWNER)
}

async fn list(
    State(app): State<Application>,
    actor: Actor,
    RawQuery(q): RawQuery,
) -> Result<Json<Value>> {
    let page = Page::parse(q.as_deref(), app.0.page_max)?;
    let target = match page.params.get("owner_id").map(|v| v.as_slice()) {
        Some([id]) => id.parse::<i64>().map_err(|_| Problem::invalid())?,
        Some(_) => return Err(Problem::invalid()),
        None => 0,
    };
    let search = page.get("q");
    if search.contains('\0') {
        return Err(Problem::invalid());
    }
    let mut tx = app.0.pool.begin().await?;
    sqlx::query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY")
        .execute(&mut *tx)
        .await?;
    let id = owner(&mut tx, actor.id(), target, false).await?;
    const FILTER: &str =
        " FROM api_tokens WHERE owner_id=$1 AND ($2='' OR position(lower($2) IN lower(title))>0)";
    let total = sqlx::query_scalar(const_str::concat!("SELECT count(*)", FILTER))
        .bind(id)
        .bind(search)
        .fetch_one(&mut *tx)
        .await?;
    let rows = sqlx::query_as::<_, Record>(const_str::concat!(
        "SELECT id,owner_id,title,permissions,created,expires_at",
        FILTER,
        " ORDER BY id LIMIT $3 OFFSET $4"
    ))
    .bind(id)
    .bind(search)
    .bind(page.size)
    .bind(page.offset)
    .fetch_all(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(page.response(
        &app,
        "PaginatedAPIToken",
        rows.into_iter().map(Record::json).collect(),
        total,
    ))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct NewKey {
    title: String,
    permissions: Permissions,
    expires_at: DateTime<Utc>,
    #[serde(default)]
    owner_id: i64,
}

async fn create(
    State(app): State<Application>,
    actor: Actor,
    NamedJson(req): NamedJson<NewKey>,
) -> Result<(StatusCode, Json<Value>)> {
    if req.title.trim().is_empty()
        || req.title.chars().count() > 255
        || req.title.contains('\0')
        || req.permissions.is_empty()
        || req.permissions.values().any(Vec::is_empty)
    {
        return Err(Problem::invalid());
    }
    if !scopes::valid(&app, &req.permissions) {
        return Err(SCOPE);
    }
    let mut tx = app.0.auth.begin_authorized(&actor.0).await?;
    let id = owner(&mut tx, actor.id(), req.owner_id, true).await?;
    let (value, digest) = app.0.auth.new_api_key()?;
    let row = sqlx::query_as::<_, Record>(
        "INSERT INTO api_tokens(owner_id,title,permissions,expires_at,created,token_sha256)
        VALUES($1,$2,$3,$4,clock_timestamp() AT TIME ZONE 'UTC',$5)
        RETURNING id,owner_id,title,permissions,created,expires_at",
    )
    .bind(id)
    .bind(req.title)
    .bind(DbJson(req.permissions))
    .bind(req.expires_at.naive_utc())
    .bind(digest)
    .fetch_one(&mut *tx)
    .await?;
    tx.commit().await?;
    app.0
        .auth
        .record_token_issued(&actor.0, row.id, row.owner_id);
    let mut data = row.json();
    data["token"] = value.as_str().into();
    Ok((StatusCode::CREATED, Json(data)))
}

async fn remove(
    State(app): State<Application>,
    actor: Actor,
    Path(id): Path<i64>,
) -> Result<StatusCode> {
    let mut tx = app.0.auth.begin_authorized(&actor.0).await?;
    let target: i64 = sqlx::query_scalar("SELECT owner_id FROM api_tokens WHERE id=$1")
        .bind(id)
        .fetch_optional(&mut *tx)
        .await?
        .ok_or(UNKNOWN)?;
    if target != actor.id() {
        let bot = sqlx::query_scalar::<_, i64>(
            "SELECT id FROM users WHERE id=$1 AND bot_owner_id=$2 FOR SHARE",
        )
        .bind(target)
        .bind(actor.id())
        .fetch_optional(&mut *tx)
        .await?;
        if bot.is_none() {
            return Err(Problem::denied());
        }
    }
    let retired = sqlx::query("DELETE FROM api_tokens WHERE id=$1 AND owner_id=$2")
        .bind(id)
        .bind(target)
        .execute(&mut *tx)
        .await?;
    if retired.rows_affected() != 1 {
        return Err(UNKNOWN);
    }
    tx.commit().await?;
    app.0.auth.record_token_revoked(&actor.0, id);
    Ok(StatusCode::NO_CONTENT)
}
