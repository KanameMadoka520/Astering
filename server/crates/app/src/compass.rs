//! Personal writings and explicitly shared team spaces. Current membership
//! governs every entry, revision and image, independent of global admin roles.
pub(crate) mod agent;
mod audience;
mod content;
mod credit;
mod entries;
mod library;
mod spaces;
mod wire;
use wire::Form;

use crate::{
    Actor, Application, Problem, Result,
    access::{AccountActor, Subject, SubjectRef, Tx},
    drive::mounts::{Mounted, Prepared},
    query::{Page, conditional, stamp},
};
use axum::{
    Json, Router,
    extract::{DefaultBodyLimit, Path, Query, RawQuery, State},
    http::{HeaderMap, StatusCode},
    response::Response,
    routing::{get, post},
};
use chrono::{NaiveDateTime, Timelike, Utc};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sqlx::PgConnection;

const ABSENT: Problem = Problem::Request(
    StatusCode::NOT_FOUND,
    20102,
    "This space, entry or revision no longer exists.",
);
const STALE: Problem = Problem::Request(
    StatusCode::CONFLICT,
    20101,
    "This writing changed. Read the latest revision before saving your draft.",
);

fn invalid(detail: &'static str) -> Problem {
    Problem::Request(StatusCode::BAD_REQUEST, 20103, detail)
}

pub(crate) fn routes() -> Router<Application> {
    let article = DefaultBodyLimit::max(4 * 1024 * 1024);
    Router::new()
        .route("/compass/spaces", get(spaces::list).post(spaces::create))
        .route(
            "/compass/spaces/{space}",
            get(spaces::read).put(spaces::replace).patch(spaces::patch),
        )
        .route(
            "/compass/spaces/{space}/entries",
            get(library::list).post(entries::create).layer(article),
        )
        .route(
            "/compass/spaces/{space}/entries/with-receipt",
            astering_identity::confirmed_post(entries::create).layer(article),
        )
        .route("/compass/spaces/{space}/topics", get(library::topics))
        .route(
            "/compass/spaces/{space}/audience-options",
            get(audience::options),
        )
        .route("/compass/spaces/{space}/images/{file}", get(image))
        .route(
            "/compass/entries/{entry}",
            get(entries::read)
                .put(entries::replace)
                .patch(entries::patch)
                .delete(entries::remove)
                .layer(article),
        )
        .route("/compass/entries/{entry}/revisions", get(library::history))
        .route(
            "/compass/entries/{entry}/revisions/{revision}",
            get(entries::version),
        )
        .route(
            "/compass/entries/{entry}/revisions/{revision}/restore",
            post(entries::restore),
        )
}

fn now() -> NaiveDateTime {
    Utc::now()
        .with_nanosecond(0)
        .expect("zero nanoseconds")
        .naive_utc()
}

async fn snapshot(app: &Application, actor: &dyn Subject) -> Result<Tx> {
    let mut tx = app.0.pool.begin().await?;
    sqlx::query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY")
        .execute(&mut *tx)
        .await?;
    if let SubjectRef::Key(key) = actor.subject() {
        key.revalidate(&mut tx, false).await?;
    }
    Ok(tx)
}

async fn team(db: &mut PgConnection, uid: i64, tid: i64, lock: bool) -> Result<i32> {
    const SELECT_ONE: &str = "SELECT CASE WHEN m.admin THEN 2 ELSE 1 END
        FROM team_members m JOIN teams t ON t.id=m.team_id WHERE t.id=$1 AND m.user_id=$2";
    sqlx::query_scalar(if lock {
        const_str::concat!(SELECT_ONE, " FOR SHARE OF t,m")
    } else {
        SELECT_ONE
    })
    .bind(tid)
    .bind(uid)
    .fetch_optional(db)
    .await?
    .ok_or_else(Problem::denied)
}

/// Lock order matches membership management. The immutable parent ID is
/// resolved first, then the team, then the space, then entries and images.
async fn access(db: &mut PgConnection, uid: i64, sid: i64, write: bool) -> Result<i32> {
    let (owner, tid) =
        sqlx::query_as::<_, (i64, i64)>("SELECT owner_id,team_id FROM compass_spaces WHERE id=$1")
            .bind(sid)
            .fetch_optional(&mut *db)
            .await?
            .ok_or(ABSENT)?;
    let role = if tid > 0 {
        team(db, uid, tid, write).await?
    } else if owner == uid && tid == 0 {
        2
    } else {
        return Err(Problem::denied());
    };
    if write {
        sqlx::query(
            "SELECT id FROM compass_spaces WHERE id=$1 AND owner_id=$2 AND team_id=$3 FOR UPDATE",
        )
        .bind(sid)
        .bind(owner)
        .bind(tid)
        .fetch_optional(db)
        .await?
        .ok_or(ABSENT)?;
    }
    Ok(role)
}

pub(crate) async fn historical_access(
    db: &mut PgConnection,
    uid: i64,
    sid: i64,
    entry: Option<i64>,
) -> Result<()> {
    let role = access(db, uid, sid, false).await?;
    if let Some(id) = entry {
        audience::visible(db, uid, sid, id, false).await?;
    } else if role < 2 {
        return Err(Problem::denied());
    }
    Ok(())
}

async fn parent(db: &mut PgConnection, id: i64) -> Result<i64> {
    sqlx::query_scalar("SELECT space_id FROM compass_entries WHERE id=$1")
        .bind(id)
        .fetch_optional(db)
        .await?
        .ok_or(ABSENT)
}

async fn gc(db: &mut PgConnection, sid: i64) -> Result<()> {
    sqlx::query("DELETE FROM compass_media m WHERE m.space_id=$1
        AND NOT EXISTS(SELECT FROM compass_spaces s WHERE s.id=m.space_id AND s.background_file_id=m.file_id)
        AND NOT EXISTS(SELECT FROM compass_entry_media e WHERE e.space_id=m.space_id AND e.file_id=m.file_id)")
        .bind(sid).execute(db).await?;
    Ok(())
}

async fn image(
    State(app): State<Application>,
    actor: Actor,
    Path((sid, id)): Path<(i64, i64)>,
    headers: HeaderMap,
) -> Result<Response> {
    let mut tx = snapshot(&app, &actor).await?;
    access(&mut tx, actor.id(), sid, false)
        .await
        .map_err(|e| match e {
            Problem::Request(StatusCode::FORBIDDEN, ..) => ABSENT,
            _ => e,
        })?;
    let item = Mounted::read(&mut tx, &actor, sid, id)
        .await?
        .ok_or(ABSENT)?;
    tx.commit().await?;
    item.send(&app, headers).await
}

fn theme(name: &str) -> bool {
    matches!(name, "aurora" | "solar" | "nebula" | "ink")
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn bounded_patches_cover_tags_and_revision_tests() {
        let value = json!({"revision":3,"tags":["one"]});
        let change = |doc| Form::Entry.patch::<Value>(value.clone(), doc, true);
        let out = change(json!([{"op":"test","path":"/revision","value":3},
            {"op":"add","path":"/tags/-","value":"two"}]))
        .unwrap();
        assert_eq!(out["tags"], json!(["one", "two"]));
        assert!(change(json!([{"op":"test","path":"/revision","value":2}])).is_err());
        assert!(change(json!({"owner_id":3})).is_err());
        assert!(change(json!([{"op":"copy","from":"/tags","path":"/tags/-"}])).is_err());
        assert!(matches!(
            change(json!([])),
            Err(Problem::Request(StatusCode::NOT_MODIFIED, ..))
        ));
        assert!(Form::Entry.patch::<Value>(value, json!({}), false).is_ok());
    }
}
