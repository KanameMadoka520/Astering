//! Markdown documents and immutable final speech. Only an authenticated human
//! session enters these routes. New documents are private until explicitly shared.
use crate::object::NamedJson;
pub(crate) mod agent;
pub(crate) mod capture;
pub(crate) mod collab;
mod creation;
mod input;
mod search;
pub(crate) mod segments;

use crate::{
    Actor, Application, Problem, Result,
    query::{Page, stamp},
};
use axum::{
    Json, Router,
    extract::{DefaultBodyLimit, Path, Query, State},
    http::StatusCode,
    routing::{get, post},
};
use chrono::{NaiveDateTime, Timelike, Utc};
use input::{Article, Key};
use serde::Deserialize;
use serde_json::{Value, json};

pub(crate) const ARTICLE: usize = 8 * 1024 * 1024;
pub(crate) const ABSENT: Problem = Problem::Request(StatusCode::NOT_FOUND, 0, "note_not_found");
pub(crate) const CONFLICT: Problem =
    Problem::Request(StatusCode::CONFLICT, 0, "note_revision_conflict");

pub(crate) fn routes() -> Router<Application> {
    let article = DefaultBodyLimit::max(10 * 1024 * 1024);
    let sentence = DefaultBodyLimit::max(256 * 1024);
    Router::new()
        .merge(collab::routes())
        .route("/notes", get(search::list).post(create).layer(article))
        .route(
            "/notes/with-receipt",
            astering_identity::confirmed_post(create).layer(article),
        )
        .route("/notes/lookup", post(search::lookup).layer(sentence))
        .route(
            "/notes/{id}",
            get(read).put(update).delete(remove).layer(article),
        )
        .route(
            "/notes/{id}/segments",
            get(segments::page).post(segments::append).layer(sentence),
        )
        .route(
            "/notes/{id}/segments/import",
            post(segments::import).layer(sentence),
        )
}

fn invalid(message: &'static str) -> Problem {
    Problem::Request(StatusCode::UNPROCESSABLE_ENTITY, 0, message)
}

fn note_id(id: i64) -> Result<i64> {
    if id <= 0 {
        return Err(Problem::invalid());
    }
    Ok(id)
}

// Xorm stores these .81 timestamps to whole seconds. Capture clocks have a
// separate millisecond precision and are never inferred from 'created'.
pub(crate) fn now() -> NaiveDateTime {
    Utc::now()
        .with_nanosecond(0)
        .expect("zero nanoseconds")
        .naive_utc()
}

// Avoid proportional allocation on articles up to 8 MiB.
fn excerpt(text: &str) -> String {
    let mut out = String::with_capacity(180);
    let mut space = false;
    let mut n = 0;
    for c in text.chars() {
        if c.is_whitespace() {
            space = n > 0;
            continue;
        }
        if space {
            out.push(' ');
            n += 1;
            if n == 180 {
                break;
            }
        }
        out.push(c);
        n += 1;
        if n == 180 {
            break;
        }
        space = false;
    }
    out
}

// The archive importer has its own decoding contract. HTTP edits are
// checked by input::Article before reaching this shared domain type.
#[derive(Deserialize)]
pub(crate) struct Edit {
    pub title: String,
    #[serde(default)]
    pub content: String,
    #[serde(default)]
    pub pinned: bool,
    pub expected_revision: Option<i64>,
}

impl Edit {
    fn normalize(&mut self) -> Result<()> {
        self.title = self.title.trim().into();
        if self.title.is_empty()
            || self.title.chars().count() > 250
            || self.title.contains(['\n', '\r', '\0'])
        {
            return Err(invalid("note_invalid_title"));
        }
        if self.content.len() > ARTICLE || self.content.contains('\0') {
            return Err(invalid("note_invalid_content"));
        }
        Ok(())
    }
}

#[derive(sqlx::FromRow)]
struct Note {
    id: i64,
    title: String,
    pinned: bool,
    revision: i64,
    content_bytes: i64,
    transcript_bytes: i64,
    segment_count: i64,
    excerpt: String,
    created: NaiveDateTime,
    updated: NaiveDateTime,
    content: String,
}

const META: &str =
    "id,title,pinned,revision,content_bytes,transcript_bytes,segment_count,excerpt,created,updated";

impl Note {
    fn json(self) -> Value {
        let mut data = json!({"id":self.id,"title":self.title,"pinned":self.pinned,"revision":self.revision,
            "content_bytes":self.content_bytes,"transcript_bytes":self.transcript_bytes,
            "segment_count":self.segment_count,"excerpt":self.excerpt,"created":stamp(Some(self.created)),
            "updated":stamp(Some(self.updated))});
        if !self.content.is_empty() {
            data["content"] = Value::String(self.content);
        }
        data
    }
}

async fn read(State(app): State<Application>, actor: Actor, Key(id): Key) -> Result<Json<Value>> {
    let mut tx = collab::snapshot(&app, &actor).await?;
    let item = sqlx::query_as::<_, Note>(const_str::concat!(
        "SELECT ",
        META,
        ",content FROM aster_notes WHERE id=$1 AND astering_note_role(id,owner_id,$2) IS NOT NULL"
    ))
    .bind(note_id(id)?)
    .bind(actor.id())
    .fetch_optional(&mut *tx)
    .await?
    .ok_or(ABSENT)?;
    let mut data = item.json();
    collab::decorate(&mut tx, actor.id(), std::slice::from_mut(&mut data)).await?;
    tx.commit().await?;
    Ok(app.envelope("AsterNote", data))
}

async fn create(
    State(app): State<Application>,
    actor: Actor,
    headers: axum::http::HeaderMap,
    NamedJson(body): NamedJson<Article>,
) -> Result<(StatusCode, Json<Value>)> {
    let request = crate::creation::NOTE.request(actor.id(), &headers)?;
    let edit = body.edit()?;
    let mut tx = app.0.auth.begin_authorized(&actor.0).await?;
    let mut item = if let Some(receipt) = request {
        creation::once(&mut tx, actor.id(), receipt, edit)
            .await?
            .json()
    } else {
        create_in(&mut tx, actor.id(), edit).await?
    };
    collab::decorate(&mut tx, actor.id(), std::slice::from_mut(&mut item)).await?;
    tx.commit().await?;
    Ok((StatusCode::CREATED, app.envelope("AsterNote", item)))
}
pub(crate) async fn create_in(
    db: &mut sqlx::PgConnection,
    owner: i64,
    mut edit: Edit,
) -> Result<Value> {
    edit.normalize()?;
    Ok(insert(db, owner, edit, "created").await?.json())
}

async fn insert(
    db: &mut sqlx::PgConnection,
    owner: i64,
    edit: Edit,
    kind: &'static str,
) -> Result<Note> {
    let row = sqlx::query_as::<_, Note>(const_str::concat!(
        "INSERT INTO aster_notes(owner_id,title,content,pinned,revision,
        content_bytes,title_bytes,transcript_bytes,segment_count,excerpt,created,updated)
        VALUES($1,$2,$3,$4,1,$5,$6,0,0,$7,$8,$8) RETURNING ",
        META,
        ",''::text AS content"
    ))
    .bind(owner)
    .bind(&edit.title)
    .bind(&edit.content)
    .bind(edit.pinned)
    .bind(edit.content.len() as i64)
    .bind(edit.title.len() as i64)
    .bind(excerpt(&edit.content))
    .bind(now())
    .fetch_one(&mut *db)
    .await?;
    collab::created(db, row.id, owner, &edit.content, kind).await?;
    Ok(Note {
        content: edit.content,
        ..row
    })
}

async fn update(
    State(app): State<Application>,
    actor: Actor,
    Key(id): Key,
    NamedJson(body): NamedJson<Article>,
) -> Result<Json<Value>> {
    let edit = body.edit()?;
    let mut tx = app.0.auth.begin_authorized(&actor.0).await?;
    let data = write_article(&mut tx, actor.id(), id, edit, "edit").await?;
    tx.commit().await?;
    Ok(app.envelope("AsterNote", data))
}

pub(crate) async fn write_article(
    db: &mut sqlx::PgConnection,
    actor: i64,
    id: i64,
    edit: Edit,
    kind: &'static str,
) -> Result<Value> {
    collab::replace(db, actor, note_id(id)?, edit, kind).await
}

#[derive(Deserialize)]
struct Delete {
    #[serde(default)]
    expected_revision: i64,
    expected_segments: Option<i64>,
}

async fn remove(
    State(app): State<Application>,
    actor: Actor,
    Key(id): Key,
    query: std::result::Result<Query<Delete>, axum::extract::rejection::QueryRejection>,
) -> Result<StatusCode> {
    let Query(guard) = query.map_err(|_| Problem::invalid())?;
    if guard.expected_revision < 0 || guard.expected_segments.is_some_and(|count| count < 0) {
        return Err(Problem::invalid());
    }
    let mut tx = app.0.auth.begin_authorized(&actor.0).await?;
    delete_in(
        &mut tx,
        actor.id(),
        id,
        guard.expected_revision,
        guard.expected_segments,
    )
    .await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}
async fn delete_in(
    db: &mut sqlx::PgConnection,
    owner: i64,
    id: i64,
    expected: i64,
    expected_segments: Option<i64>,
) -> Result<()> {
    let (revision, count) = sqlx::query_as::<_, (i64, i64)>(
        "SELECT revision,segment_count FROM aster_notes
        WHERE id=$1 AND owner_id=$2 FOR UPDATE",
    )
    .bind(note_id(id)?)
    .bind(owner)
    .fetch_optional(&mut *db)
    .await?
    .ok_or(ABSENT)?;
    // A transcript may be appended without changing the article revision.
    if (expected > 0 && expected != revision) || expected_segments.is_some_and(|n| n != count) {
        return Err(CONFLICT);
    }
    collab::announce(db, id, Some(owner)).await?;
    sqlx::query("DELETE FROM aster_note_organizations WHERE note_id=$1")
        .bind(id)
        .execute(&mut *db)
        .await?;
    sqlx::query("DELETE FROM aster_note_segments WHERE note_id=$1")
        .bind(id)
        .execute(&mut *db)
        .await?;
    sqlx::query("DELETE FROM aster_notes WHERE id=$1 AND owner_id=$2")
        .bind(id)
        .bind(owner)
        .execute(&mut *db)
        .await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn preview_is_bounded_and_unicode_safe() {
        assert_eq!(
            excerpt("  文字 \t\r\n mixed\u{3000}末尾  "),
            "文字 mixed 末尾"
        );
        assert_eq!(
            excerpt(&format!("{}  x", "字".repeat(179))),
            format!("{} ", "字".repeat(179))
        );
        assert_eq!(excerpt(&"🔭".repeat(400)).chars().count(), 180);
    }
}
