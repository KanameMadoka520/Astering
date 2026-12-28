//! .81 project history. Scope is the project today, never a saved grant.
//! References pin originals; private data, comments and user activity stay live.
use crate::object::NamedJson;
pub(crate) mod agent;
mod apply;
mod codec;
mod preview;
mod restore;
mod schedule;
mod snapshot;
pub(crate) use snapshot::audit as audit_versions;
mod store;
use crate::{
    Application, Problem, Result,
    access::{Access, ProjectId, SharedActor, Subject, Tx},
    drive::history,
    query::Page,
};
use axum::{
    Json, Router,
    extract::{FromRequestParts, Path, RawQuery, State},
    http::{HeaderMap, StatusCode, request::Parts},
    response::Response,
    routing::get,
};
use chrono::{NaiveDateTime, Utc};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use snapshot::{Entry, Snapshot};
use sqlx::PgConnection;
use std::collections::{BTreeMap, BTreeSet};
use tokio::sync::Semaphore;

const INVALID: Problem = Problem::Request(
    StatusCode::UNPROCESSABLE_ENTITY,
    20250,
    "project_version_invalid",
);
const MISSING: Problem = Problem::Request(StatusCode::NOT_FOUND, 20250, "project_version_missing");
const CORRUPT: Problem = conflict("project_version_corrupt");
const FILE_MISSING: Problem = conflict("project_version_file_missing");
const REPLAY: Problem = conflict("project_version_request_conflict");
const TOO_LARGE: Problem = Problem::Request(
    StatusCode::PAYLOAD_TOO_LARGE,
    20250,
    "project_version_too_large",
);
const MAX_BYTES: i64 = 256 * 1024 * 1024;
const MAX_ENTITIES: usize = 500_000;
const fn conflict(msg: &'static str) -> Problem {
    Problem::Request(StatusCode::CONFLICT, 20250, msg)
}

// Bound parallel full captures and decompression. Point reads and listings
// do not need to wait behind a full-project restore.
static SLOTS: Semaphore = Semaphore::const_new(2);
async fn slot() -> Result<tokio::sync::SemaphorePermit<'static>> {
    tokio::time::timeout(std::time::Duration::from_secs(3), SLOTS.acquire())
        .await
        .ok()
        .and_then(|v| v.ok())
        .ok_or(Problem::Request(
            StatusCode::SERVICE_UNAVAILABLE,
            20250,
            "project_version_busy",
        ))
}

pub(crate) fn routes() -> Router<Application> {
    Router::new()
        .route(
            "/projects/{project}/versions/{version}/restore",
            axum::routing::post(restore::restore),
        )
        .route(
            "/projects/{project}/versions/{version}/preview",
            get(preview::get_preview),
        )
        .route("/projects/{project}/versions", get(list).post(create))
        .route(
            "/projects/{project}/versions/schedule",
            get(schedule::read)
                .put(schedule::put)
                .patch(schedule::patch),
        )
        .route(
            "/projects/{project}/versions/{version}",
            get(read).delete(remove),
        )
        .route(
            "/projects/{project}/versions/{version}/entities",
            get(entities),
        )
        .route(
            "/projects/{project}/versions/{version}/entities/{kind}/{entity}",
            get(entity),
        )
        .route(
            "/projects/{project}/versions/{version}/files/{file}",
            get(file),
        )
}
fn valid_request(s: &str) -> bool {
    (16..=80).contains(&s.len()) && s.chars().count() >= 16 && !s.contains(['\0', '\n', '\r'])
}
// .81 validates route parameters together with the named request.
// In particular, malformed numbers must not escape as Axum text errors.
struct VersionPath<T>(T);

impl<S: Send + Sync, T: serde::de::DeserializeOwned + Send> FromRequestParts<S> for VersionPath<T> {
    type Rejection = Problem;

    async fn from_request_parts(parts: &mut Parts, state: &S) -> Result<Self> {
        let Path(value) = Path::<T>::from_request_parts(parts, state)
            .await
            .map_err(|_| Problem::invalid())?;
        Ok(Self(value))
    }
}

fn pagination(q: Option<&str>, default: u32) -> Result<Page> {
    let mut page = Page::parse(q, 100)?;
    if page.number > 10_000_000 || page.get("per_page").parse::<i64>().is_ok_and(|n| n > 100) {
        return Err(INVALID);
    }
    if page.get("per_page").is_empty() {
        page.size = default.into();
        page.offset = (page.number - 1) * page.size;
    }
    Ok(page)
}
async fn reader(app: &Application, actor: &SharedActor, p: i64, level: i64) -> Result<Tx> {
    if matches!(actor, SharedActor::Link(_)) {
        return Err(Problem::denied());
    }
    if p <= 0 {
        return Err(INVALID);
    }
    let (tx, acl) = app.snapshot(actor).await?;
    if acl.permission(ProjectId(p))? < level {
        return Err(Problem::denied());
    }
    Ok(tx)
}
/// Archived projects can still be inspected and have their history disabled.
/// The exact ancestor chain is rechecked after locking so a concurrent move
/// cannot change inherited permissions underneath the mutation.
async fn guard(db: &mut PgConnection, p: i64) -> Result<bool> {
    let chain =
        "SELECT ancestor_id FROM project_ancestors WHERE project_id=$1 ORDER BY ancestor_id";
    let before = sqlx::query_scalar::<_, i64>(chain)
        .bind(p)
        .fetch_all(&mut *db)
        .await?;
    if !before.contains(&p) {
        return Err(Problem::denied());
    }
    let mut archived = false;
    for &id in &before {
        let query = if id == p {
            "SELECT is_archived FROM projects WHERE id=$1 FOR UPDATE"
        } else {
            "SELECT is_archived FROM projects WHERE id=$1 FOR SHARE"
        };
        let row = sqlx::query_scalar::<_, bool>(query)
            .bind(id)
            .fetch_optional(&mut *db)
            .await?;
        archived |= row.ok_or_else(Problem::denied)?;
    }
    if before
        != sqlx::query_scalar::<_, i64>(chain)
            .bind(p)
            .fetch_all(db)
            .await?
    {
        return Err(Problem::conflict());
    }
    Ok(archived)
}
async fn begin(
    app: &Application,
    actor: &SharedActor,
    p: i64,
    level: i64,
) -> Result<(Tx, bool, i64)> {
    if p <= 0 {
        return Err(INVALID);
    }
    let mut tx = match actor {
        SharedActor::Link(_) => return Err(Problem::denied()),
        SharedActor::Human(user) => app.0.auth.begin_authorized(&user.0).await?,
        SharedActor::Key(key) => {
            let mut tx = app.0.pool.begin().await?;
            key.revalidate(&mut tx, true).await?;
            tx
        }
    };
    if Access::load(&mut tx, actor)
        .await?
        .permission(ProjectId(p))?
        < level
    {
        return Err(Problem::denied());
    }
    let archived = guard(&mut tx, p).await?;
    match actor {
        SharedActor::Human(user) => user.0.revalidate(&mut tx).await?,
        SharedActor::Key(key) => key.revalidate(&mut tx, false).await?,
        SharedActor::Link(_) => return Err(Problem::denied()),
    };
    let permission = Access::load(&mut tx, actor)
        .await?
        .permission(ProjectId(p))?;
    if permission < level {
        return Err(Problem::denied());
    }
    Ok((tx, archived, permission))
}
async fn list(
    State(app): State<Application>,
    actor: SharedActor,
    VersionPath(p): VersionPath<i64>,
    RawQuery(q): RawQuery,
) -> Result<Json<Value>> {
    let page = pagination(q.as_deref(), 24)?;
    let mut tx = reader(&app, &actor, p, 0).await?;
    let (items, total) = store::list(&mut tx, p, &page).await?;
    tx.commit().await?;
    Ok(page.response(&app, "PaginatedProjectVersionSummary", items, total))
}
async fn read(
    State(app): State<Application>,
    actor: SharedActor,
    VersionPath((p, v)): VersionPath<(i64, i64)>,
) -> Result<Json<Value>> {
    let mut tx = reader(&app, &actor, p, 0).await?;
    let item = store::metadata(&mut tx, p, v).await?;
    tx.commit().await?;
    Ok(app.envelope("ProjectVersionSummary", item))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Create {
    name: String,
    request_id: String,
    #[serde(rename = "$schema")]
    _schema: Option<serde::de::IgnoredAny>,
}
async fn create(
    State(app): State<Application>,
    actor: SharedActor,
    VersionPath(p): VersionPath<i64>,
    NamedJson(input): NamedJson<Create>,
) -> Result<Json<Value>> {
    save_checkpoint(app, actor, p, input, None).await
}
async fn save_checkpoint(
    app: Application,
    actor: SharedActor,
    p: i64,
    input: Create,
    expected_review: Option<&Value>,
) -> Result<Json<Value>> {
    let name = input.name.trim();
    if name.is_empty()
        || input.name.chars().count() > 160
        || name.contains('\0')
        || !valid_request(&input.request_id)
    {
        return Err(INVALID);
    }
    let _slot = slot().await?;
    let (mut tx, _, permission) = begin(&app, &actor, p, 1).await?;
    if let Some(expected) = expected_review {
        agent::validate(&mut tx, p, permission, None, expected).await?;
    }
    let item = if let Some(row) =
        store::previous(&mut tx, p, actor.id(), "manual", &input.request_id).await?
    {
        if row["name"] != name {
            return Err(REPLAY);
        }
        row
    } else {
        let snapshot = snapshot::capture(&mut tx, p, None).await?;
        store::save(
            &app,
            &mut tx,
            &snapshot,
            store::Label {
                name,
                kind: "manual",
                source: 0,
                user: actor.id(),
                request: &input.request_id,
            },
        )
        .await?
    };
    tx.commit().await?;
    Ok(app.envelope("ProjectVersionSummary", item))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Delete {
    confirm_name: String,
    #[serde(rename = "$schema")]
    _schema: Option<serde::de::IgnoredAny>,
}
async fn remove(
    State(app): State<Application>,
    actor: SharedActor,
    VersionPath((p, v)): VersionPath<(i64, i64)>,
    NamedJson(input): NamedJson<Delete>,
) -> Result<StatusCode> {
    let (mut tx, _, _) = begin(&app, &actor, p, 2).await?;
    let row = store::metadata(&mut tx, p, v).await?;
    if input.confirm_name.is_empty() || row["name"] != input.confirm_name {
        return Err(INVALID);
    }
    let released = store::remove(&mut tx, p, v).await?;
    tx.commit().await?;
    crate::drive::reap_attachments(&app, &released).await;
    Ok(StatusCode::NO_CONTENT)
}

async fn entities(
    State(app): State<Application>,
    actor: SharedActor,
    VersionPath((p, v)): VersionPath<(i64, i64)>,
    RawQuery(q): RawQuery,
) -> Result<Json<Value>> {
    let page = pagination(q.as_deref(), 50)?;
    let kind = page.get("kind");
    if !kind.is_empty() && !codec::KINDS.contains(&kind) {
        return Err(INVALID);
    }
    let mut tx = reader(&app, &actor, p, 0).await?;
    store::metadata(&mut tx, p, v).await?;
    let total = sqlx::query_scalar(
        "SELECT count(*) FROM project_version_entities WHERE version_id=$1 AND ($2='' OR kind=$2)",
    )
    .bind(v)
    .bind(kind)
    .fetch_one(&mut *tx)
    .await?;
    let items=sqlx::query_scalar("SELECT json_build_object('kind',kind,'entity_id',entity_id,'title',coalesce(title,''),'content_hash',hash)
        FROM project_version_entities WHERE version_id=$1 AND ($2='' OR kind=$2) ORDER BY kind,entity_id LIMIT $3 OFFSET $4")
        .bind(v).bind(kind).bind(page.size).bind(page.offset).fetch_all(&mut *tx).await?;
    tx.commit().await?;
    Ok(page.response(&app, "PaginatedProjectVersionEntityIndex", items, total))
}
fn expected(meta: &Value) -> Result<&str> {
    if meta["schema_version"] != 1 {
        return Err(conflict("project_version_schema"));
    }
    meta["content_hash"].as_str().ok_or(CORRUPT)
}
async fn entity(
    State(app): State<Application>,
    actor: SharedActor,
    VersionPath((p, v, kind, id)): VersionPath<(i64, i64, String, String)>,
) -> Result<Json<Value>> {
    if !codec::KINDS.contains(&kind.as_str()) || id.chars().count() > 100 || id.contains('\0') {
        return Err(INVALID);
    }
    let mut tx = reader(&app, &actor, p, 0).await?;
    let meta = store::metadata(&mut tx, p, v).await?;
    // The entity key is opaque on the wire, but all stored single and
    // compound keys start with a positive numeric ID. Never widen a lookup
    // for a malformed key into a full project capture.
    if snapshot::positive(id.split(':').next().unwrap_or_default()).is_none() {
        return Err(MISSING);
    }
    let only = Some((kind.as_str(), id.as_str()));
    let old = snapshot::load(
        &mut tx,
        p,
        v,
        expected(&meta)?,
        Some((&kind, std::slice::from_ref(&id))),
    )
    .await?;
    let current = snapshot::capture(&mut tx, p, only).await?;
    let mut value = Value::Null;
    let mut hash = "";
    if let Some(e) = old.entries.values().next() {
        hash = &e.hash;
        value = e.value()?;
        if kind == "task" {
            render(&app, &mut tx, p, v, expected(&meta)?, &mut value).await?;
        }
    }
    let live = current
        .entries
        .values()
        .next()
        .map(Entry::value)
        .transpose()?;
    if value.is_null() && live.is_none() {
        return Err(MISSING);
    }
    tx.commit().await?;
    Ok(app.envelope(
        "ProjectVersionEntityContent",
        json!({"project_id":p,"version_id":v,"kind":kind,
        "entity_id":id,"content_hash":hash,"content":value,"current_content":live}),
    ))
}
async fn render(
    app: &Application,
    db: &mut PgConnection,
    p: i64,
    v: i64,
    hash: &str,
    value: &mut Value,
) -> Result<()> {
    let Some(body) = value["description"].as_str().filter(|s| s.contains('<')) else {
        return Ok(());
    };
    let mut touched = BTreeSet::new();
    history::rewrite(&app.0.drive, body, |_, id| {
        touched.insert(id);
        None
    })?;
    if touched.is_empty() {
        return Ok(());
    }
    let mut urls = BTreeMap::new();
    let keys: Vec<_> = touched.iter().map(i64::to_string).collect();
    let saved = snapshot::load(db, p, v, hash, Some(("attachment", &keys))).await?;
    for entry in saved.entries.values() {
        let a = entry.value()?;
        urls.insert(
            (a["task_id"].as_i64().ok_or(CORRUPT)?, entry.number()?),
            format!("/api/v2/projects/{p}/versions/{v}/files/{}", a["file_id"]),
        );
    }
    value["description"] =
        history::rewrite(&app.0.drive, body, |t, a| urls.get(&(t, a)).cloned())?.into();
    Ok(())
}
async fn file(
    State(app): State<Application>,
    actor: SharedActor,
    VersionPath((p, v, f)): VersionPath<(i64, i64, i64)>,
    headers: HeaderMap,
) -> Result<Response> {
    if f <= 0 {
        return Err(Problem::invalid());
    }
    let mut tx = reader(&app, &actor, p, 0).await?;
    store::metadata(&mut tx, p, v).await?;
    let stream = history::download(&mut tx, &app, p, v, f, headers).await?;
    tx.commit().await?;
    Ok(stream)
}
