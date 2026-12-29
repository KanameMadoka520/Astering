//! The web inbox and the Android snapshot use separate permissions and
//! payloads. Scope and page in SQL before loading any event content.
use crate::object::NamedJson;
mod atom;
pub(super) use atom::feed;
mod collaboration;
mod display;
pub(crate) mod events;
pub(crate) use collaboration::{joined, project};
mod jobs;
pub(crate) mod mail;
pub(crate) mod subscriptions;

use crate::{
    Application, Problem, Result,
    access::{Access, SharedActor, Subject, Tx},
    query::{Page, stamp},
};
use axum::{
    Json, Router,
    extract::{DefaultBodyLimit, Path, RawQuery, State},
    http::{HeaderValue, StatusCode, header::ACCESS_CONTROL_EXPOSE_HEADERS},
    response::{IntoResponse, Response},
    routing::{get, put},
};
use chrono::{NaiveDateTime, Utc};
use serde::Deserialize;
use serde_json::{Value, json};
use sqlx::PgConnection;

pub(crate) fn routes() -> Router<Application> {
    Router::new()
        .merge(subscriptions::routes())
        .route("/notifications", get(list).post(mark_all).delete(delete))
        .route("/notifications/{id}", put(mark))
        .route("/notifications.atom", get(atom::feed))
        .layer(DefaultBodyLimit::max(64 * 1024))
}

const FIELDS: &str = "id,project_id,name,notification,read_at,created";
const VISIBLE: &str =
    " FROM notifications WHERE notifiable_id=$1 AND (project_id=0 OR project_id=ANY($2))";
#[derive(sqlx::FromRow)]
struct Event {
    id: i64,
    project_id: i64,
    name: String,
    notification: Value,
    read_at: Option<NaiveDateTime>,
    created: NaiveDateTime,
}
impl Event {
    fn payload(self) -> Value {
        json!({"id":self.id,"name":self.name,"notification":self.notification,
            "read_at":stamp(self.read_at),"created":stamp(Some(self.created))})
    }
}
/// Read the specific recipient and the current inherited project permission
/// in one statement. The NOTIFY channel has no authority over either.
async fn delivery(db: &mut PgConnection, uid: i64, id: i64) -> Result<Option<Event>> {
    let mut row = sqlx::query_as::<_, Event>(const_str::concat!(
        "SELECT ",
        FIELDS,
        " FROM notifications n
        WHERE n.id=$2 AND n.notifiable_id=$1 AND
        (n.project_id=0 OR EXISTS(SELECT 1 FROM (",
        astering_project_core::GRANTS,
        ") permitted(pid,permission)
          WHERE pid=n.project_id AND permission BETWEEN 0 AND 2))"
    ))
    .bind(uid)
    .bind(id)
    .fetch_optional(&mut *db)
    .await?;
    display::prepare(db, uid, row.as_mut_slice()).await?;
    Ok(row)
}

pub(crate) async fn for_socket(db: &mut PgConnection, uid: i64, id: i64) -> Result<Option<Value>> {
    Ok(delivery(db, uid, id).await?.map(Event::payload))
}

/// The inbox can keep an empty historical entry. A remote notification
/// requires a displayable event on every attempt, including a retry.
pub(super) async fn for_push(
    db: &mut PgConnection,
    uid: i64,
    id: i64,
) -> Result<Option<(String, Value)>> {
    Ok(delivery(db, uid, id)
        .await?
        .filter(|e| {
            e.notification
                .as_object()
                .is_some_and(|fields| !fields.is_empty())
        })
        .map(|e| (e.name, e.notification)))
}

async fn events(
    db: &mut PgConnection,
    uid: i64,
    ids: &[i64],
    limit: i64,
    offset: i64,
) -> Result<Vec<Event>> {
    let mut batch = sqlx::query_as::<_, Event>(const_str::concat!(
        "SELECT ",
        FIELDS,
        VISIBLE,
        " ORDER BY id DESC LIMIT $3 OFFSET $4"
    ))
    .bind(uid)
    .bind(ids)
    .bind(limit)
    .bind(offset)
    .fetch_all(&mut *db)
    .await?;
    display::prepare(db, uid, &mut batch).await?;
    Ok(batch)
}
async fn list(
    State(app): State<Application>,
    actor: SharedActor,
    RawQuery(q): RawQuery,
) -> Result<Response> {
    if actor.id() <= 0 {
        return Err(Problem::denied());
    }
    let page = Page::parse(q.as_deref(), app.0.page_max)?;
    let (mut tx, acl) = app.snapshot(&actor).await?;
    let ids = acl.ids();
    let (count, unread): (i64, i64) = sqlx::query_as(const_str::concat!(
        "SELECT count(*),
        count(*) FILTER(WHERE read_at IS NULL OR read_at=timestamp '0001-01-01')",
        VISIBLE
    ))
    .bind(actor.id())
    .bind(&ids)
    .fetch_one(&mut *tx)
    .await?;
    let batch = events(&mut tx, actor.id(), &ids, page.size, page.offset).await?;
    tx.commit().await?;
    let mut response = page
        .response(
            &app,
            "PaginatedDatabaseNotification",
            batch.into_iter().map(Event::payload).collect(),
            count,
        )
        .into_response();
    response
        .headers_mut()
        .insert("x-astering-unread", HeaderValue::from(unread as u64));
    response.headers_mut().append(
        ACCESS_CONTROL_EXPOSE_HEADERS,
        HeaderValue::from_static("x-astering-unread"),
    );
    Ok(response)
}

async fn begin(app: &Application, actor: &SharedActor) -> Result<Tx> {
    match actor {
        SharedActor::Human(user) => Ok(app.0.auth.begin_authorized(&user.0).await?),
        SharedActor::Key(key) => {
            let mut tx = app.0.pool.begin().await?;
            key.revalidate(&mut tx, true).await?;
            Ok(tx)
        }
        SharedActor::Link(_) => Err(Problem::denied()),
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Change {
    read: Option<bool>,
    // .81 clients may submit a whole inbox entry. Only the URL chooses
    // the row and only the read flag may change it.
    #[serde(rename = "id")]
    _id: Option<i64>,
    #[serde(rename = "name")]
    _name: Option<String>,
    #[serde(rename = "notification")]
    _notification: Option<serde::de::IgnoredAny>,
    #[serde(rename = "created")]
    _created: Option<chrono::DateTime<Utc>>,
    #[serde(rename = "read_at")]
    _read_at: Option<chrono::DateTime<Utc>>,
    #[serde(rename = "$schema")]
    _schema: Option<serde::de::IgnoredAny>,
}

async fn mark(
    State(app): State<Application>,
    actor: SharedActor,
    Path(id): Path<i64>,
    NamedJson(req): NamedJson<Change>,
) -> Result<Json<Value>> {
    let mut tx = begin(&app, &actor).await?;
    let uid = actor.id();
    let project: i64 =
        sqlx::query_scalar("SELECT project_id FROM notifications WHERE notifiable_id=$1 AND id=$2")
            .bind(uid)
            .bind(id)
            .fetch_optional(&mut *tx)
            .await?
            .ok_or_else(Problem::denied)?;
    if project != 0 {
        // A one-row update echoes its body. A project change/revocation
        // must not race the final ACL check and return hidden payloads.
        let p = crate::access::ProjectId(project);
        Access::load(&mut tx, &actor).await?.permission(p)?;
        sqlx::query("SELECT id FROM projects WHERE id IN (SELECT ancestor_id FROM project_ancestors WHERE project_id=$1)
            ORDER BY id FOR SHARE").bind(p).execute(&mut *tx).await?;
        Access::load(&mut tx, &actor).await?.permission(p)?;
    }
    let read = req.read.unwrap_or_default();
    let mut item = sqlx::query_as::<_, Event>(const_str::concat!(
        "UPDATE notifications SET read_at=$4
        WHERE id=$1 AND notifiable_id=$2 AND project_id=$3 RETURNING ",
        FIELDS
    ))
    .bind(id)
    .bind(uid)
    .bind(project)
    .bind(read.then(|| Utc::now().naive_utc()))
    .fetch_optional(&mut *tx)
    .await?
    .ok_or_else(Problem::denied)?;
    display::prepare(&mut tx, uid, std::slice::from_mut(&mut item)).await?;
    tx.commit().await?;
    let mut result = item.payload();
    result["read"] = read.into();
    Ok(Json(result))
}

async fn mark_all(State(app): State<Application>, actor: SharedActor) -> Result<Json<Value>> {
    let mut tx = begin(&app, &actor).await?;
    sqlx::query("UPDATE notifications SET read_at=clock_timestamp() AT TIME ZONE 'UTC' WHERE notifiable_id=$1")
        .bind(actor.id()).execute(&mut *tx).await?;
    tx.commit().await?;
    Ok(app.envelope("MarkAllReadBodyBody", json!({"message":"success"})))
}
async fn delete(State(app): State<Application>, actor: SharedActor) -> Result<StatusCode> {
    let mut tx = begin(&app, &actor).await?;
    sqlx::query("DELETE FROM notifications WHERE notifiable_id=$1")
        .bind(actor.id())
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}
