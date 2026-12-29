//! .81 project link management. Every operation requires a project
//! administrator and a session or matching API scope. A link can never issue, enumerate or revoke other links.
use crate::object::NamedJson;
use crate::{
    Application, Problem, Result,
    access::{AccountActor, ProjectId, Subject},
    collaboration::project_tx,
    query::{Page, conditional, stamp},
};
use astering_identity::Identity;
use axum::{
    Json, Router,
    extract::{DefaultBodyLimit, Path, RawQuery, State},
    http::{HeaderMap, StatusCode},
    response::{IntoResponse, Response},
    routing::get,
};
use chrono::NaiveDateTime;
use serde::Deserialize;
use serde_json::{Value, json};

const NOT_FOUND: Problem = Problem::Request(
    StatusCode::NOT_FOUND,
    3006,
    "The project share does not exist.",
);

pub(crate) fn routes(identity: &Identity) -> Router<Application> {
    if !identity.links_enabled() {
        return Router::new();
    }
    Router::new()
        .route("/projects/{project}/shares", get(list).post(create))
        .route(
            "/projects/{project}/shares/{share}",
            get(read).delete(remove),
        )
        .layer(DefaultBodyLimit::max(64 * 1024))
}

#[derive(sqlx::FromRow)]
struct Share {
    id: i64,
    hash: String,
    name: String,
    permission: i64,
    sharing_type: i64,
    created: NaiveDateTime,
    updated: NaiveDateTime,
    author_id: Option<i64>,
    username: Option<String>,
    author_name: Option<String>,
    author_created: Option<NaiveDateTime>,
    author_updated: Option<NaiveDateTime>,
}

impl Share {
    fn json(&self, author: bool) -> Value {
        let user=self.author_id.filter(|_|author).map(|id|json!({
            "id":id,"username":self.username,"name":self.author_name.as_deref().unwrap_or_default(),
            "created":stamp(self.author_created),"updated":stamp(self.author_updated)
        }));
        json!({"id":self.id,"hash":self.hash,"name":self.name,"permission":self.permission,"sharing_type":self.sharing_type,
            "created":stamp(Some(self.created)),"updated":stamp(Some(self.updated)),"password":"","shared_by":user})
    }
}

// Password hashes and user email addresses are never selected for these views.
const SELECT:&str="SELECT s.id,s.hash,COALESCE(s.name,'') AS name,s.permission,s.sharing_type,s.created,s.updated,
        u.id AS author_id,u.username,u.name AS author_name,u.created AS author_created,u.updated AS author_updated
    FROM link_shares s LEFT JOIN users u ON u.id=s.shared_by_id WHERE s.project_id=$1";

async fn one(db: &mut sqlx::PgConnection, p: ProjectId, id: i64) -> Result<Share> {
    sqlx::query_as(const_str::concat!(SELECT, " AND s.id=$2"))
        .bind(p)
        .bind(id)
        .fetch_optional(db)
        .await?
        .ok_or(NOT_FOUND)
}

async fn admin(app: &Application, actor: &AccountActor, p: ProjectId) -> Result<crate::access::Tx> {
    let (tx, scope) = app.snapshot(actor).await?;
    if scope.permission(p)? != 2 {
        return Err(Problem::denied());
    }
    Ok(tx)
}

async fn list(
    State(app): State<Application>,
    actor: AccountActor,
    Path(p): Path<ProjectId>,
    RawQuery(q): RawQuery,
) -> Result<Json<Value>> {
    let page = Page::parse(q.as_deref(), app.0.page_max)?;
    let search = page.get("q");
    if search.contains('\0') {
        return Err(Problem::invalid());
    }
    let mut tx = admin(&app, &actor, p).await?;
    // The .81 count accidentally searched hashes instead of names. Apply one
    // filter to both counts and results so page boundaries remain reachable.
    const FILTER: &str = " AND ($2='' OR position(lower($2) IN lower(COALESCE(s.name,'')))>0)";
    let total = sqlx::query_scalar(const_str::concat!(
        "SELECT count(*) FROM link_shares s WHERE s.project_id=$1",
        FILTER
    ))
    .bind(p)
    .bind(search)
    .fetch_one(&mut *tx)
    .await?;
    let rows = sqlx::query_as::<_, Share>(const_str::concat!(
        SELECT,
        FILTER,
        " ORDER BY s.id LIMIT $3 OFFSET $4"
    ))
    .bind(p)
    .bind(search)
    .bind(page.size)
    .bind(page.offset)
    .fetch_all(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(page.response(
        &app,
        "PaginatedLinkSharing",
        rows.iter().map(|s| s.json(true)).collect(),
        total,
    ))
}

async fn read(
    State(app): State<Application>,
    actor: AccountActor,
    Path((p, id)): Path<(ProjectId, i64)>,
    headers: HeaderMap,
) -> Result<Response> {
    let mut tx = admin(&app, &actor, p).await.map_err(Problem::on_read)?;
    let mut share = one(&mut tx, p, id).await?.json(false);
    tx.commit().await?;
    share["max_permission"] = 2.into();
    conditional(&headers, app.envelope("LinkShareReadBody", share))
}

#[derive(Deserialize, Default)]
#[serde(default, deny_unknown_fields)]
struct Create {
    name: Option<String>,
    password: Option<String>,
    #[serde(deserialize_with = "permission")]
    permission: i64,
    // These server fields may be echoed by a .81 client. They never
    // determine the generated link, author, protection or timestamps.
    #[serde(rename = "$schema")]
    _schema: Option<serde::de::IgnoredAny>,
    #[serde(rename = "id")]
    _id: Option<i64>,
    #[serde(rename = "hash")]
    _hash: Option<String>,
    #[serde(rename = "sharing_type")]
    _kind: Option<i64>,
    #[serde(rename = "shared_by")]
    _author: Option<serde_json::Map<String, Value>>,
    #[serde(rename = "created")]
    _created: Option<chrono::DateTime<chrono::FixedOffset>>,
    #[serde(rename = "updated")]
    _updated: Option<chrono::DateTime<chrono::FixedOffset>>,
}

// Missing permission defaults to read. A deliberate null is not a grant.
fn permission<'de, D: serde::Deserializer<'de>>(d: D) -> std::result::Result<i64, D::Error> {
    Ok(Option::<i64>::deserialize(d)?.unwrap_or(-1))
}

async fn create(
    State(app): State<Application>,
    actor: AccountActor,
    Path(p): Path<ProjectId>,
    NamedJson(input): NamedJson<Create>,
) -> Result<Response> {
    let name = input.name.unwrap_or_default();
    if input.permission < 0 {
        return Err(Problem::Request(
            StatusCode::BAD_REQUEST,
            9001,
            "The permission is invalid.",
        ));
    }
    if input.permission > 2 || name.contains('\0') {
        return Err(Problem::invalid());
    }
    // Avoid bcrypt work for unauthorized requests. Never hold a connection
    // across bcrypt. Recheck administration in the ordered project transaction.
    admin(&app, &actor, p).await?.commit().await?;
    let (hash, password) = app
        .0
        .auth
        .prepare_link(input.password.unwrap_or_default())
        .await?;
    let kind = if password.is_empty() { 1_i64 } else { 2 };
    let mut tx = project_tx(&app, &actor, p).await?;
    let id=sqlx::query_scalar::<_,i64>(
        "INSERT INTO link_shares(project_id,hash,name,permission,sharing_type,password,shared_by_id,created,updated)
          VALUES ($1,$2,$3,$4,$5,$6,$7,now(),now()) RETURNING id")
        .bind(p).bind(hash).bind(name).bind(input.permission).bind(kind).bind(password.as_str()).bind(actor.id())
        .fetch_one(&mut *tx).await?;
    let value = one(&mut tx, p, id).await?.json(true);
    actor.revalidate(&mut tx).await?;
    tx.commit().await?;
    Ok((StatusCode::CREATED, Json(value)).into_response())
}

async fn remove(
    State(app): State<Application>,
    actor: AccountActor,
    Path((p, id)): Path<(ProjectId, i64)>,
) -> Result<StatusCode> {
    let mut tx = project_tx(&app, &actor, p).await?;
    let deleted = sqlx::query("DELETE FROM link_shares WHERE project_id=$1 AND id=$2")
        .bind(p)
        .bind(id)
        .execute(&mut *tx)
        .await?;
    if deleted.rows_affected() != 1 {
        return Err(NOT_FOUND);
    }
    actor.revalidate(&mut tx).await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}
