use super::*;

/// Invalidation only. No note identifier, title, transcript or selection
/// travels through LISTEN/NOTIFY. PostgreSQL delivers these on commit.
pub(in crate::notes) async fn announce(
    db: &mut PgConnection,
    id: i64,
    changed: Option<i64>,
) -> Result<()> {
    sqlx::query(
        "SELECT pg_notify('astering_live_v1',$3||uid::text) FROM (
        SELECT owner_id uid FROM aster_notes WHERE id=$1
        UNION SELECT user_id FROM astering_note_members WHERE note_id=$1
        UNION SELECT $2::bigint) recipients WHERE uid>0",
    )
    .bind(id)
    .bind(changed)
    .bind(if changed.is_some() { "d:" } else { "b:" })
    .execute(db)
    .await?;
    Ok(())
}

pub(super) async fn record(
    db: &mut PgConnection,
    id: i64,
    actor: i64,
    revision: i64,
    kind: &str,
    details: Value,
) -> Result<i64> {
    Ok(sqlx::query_scalar(
        "INSERT INTO astering_note_activity(note_id,author_id,revision,kind,details)
        VALUES($1,$2,$3,$4,$5) RETURNING id",
    )
    .bind(id)
    .bind(actor)
    .bind(revision)
    .bind(kind)
    .bind(details)
    .fetch_one(db)
    .await?)
}

pub(in crate::notes) async fn created(
    db: &mut PgConnection,
    id: i64,
    actor: i64,
    content: &str,
    kind: &'static str,
) -> Result<()> {
    record(
        db,
        id,
        actor,
        1,
        kind,
        json!({"added":content.chars().count()}),
    )
    .await?;
    announce(db, id, None).await
}

pub(super) const WINDOW: i64 = 128;
pub(super) const MAX_BYTES: i64 = 1024 * 1024;

// Keep no more than 128 revisions or 2 MiB of shared edit operations.
// Editors outside this window must fetch a new snapshot. Receipts, counts
// and short excerpts outlive the stream, full articles are never versioned.
pub(super) async fn delta(
    db: &mut PgConnection,
    id: i64,
    revision: i64,
    event: i64,
    patch: Value,
) -> Result<()> {
    let bytes = patch.to_string().len();
    if bytes as i64 > MAX_BYTES {
        return Ok(());
    }
    let affected = sqlx::query(
        "UPDATE astering_note_activity SET patch=$2,patch_bytes=$3 WHERE id=$1
        AND EXISTS(SELECT FROM astering_note_members WHERE note_id=$4)",
    )
    .bind(event)
    .bind(patch)
    .bind(bytes as i32)
    .bind(id)
    .execute(&mut *db)
    .await?;
    if affected.rows_affected() != 0 {
        sqlx::query(
            "WITH old AS (SELECT id,revision,sum(patch_bytes) OVER (ORDER BY revision DESC) size
            FROM astering_note_activity WHERE note_id=$1 AND patch IS NOT NULL)
            UPDATE astering_note_activity SET patch=NULL,patch_bytes=0 WHERE id IN
            (SELECT id FROM old WHERE revision <= $2 OR size > $3)",
        )
        .bind(id)
        .bind(revision - WINDOW)
        .bind(2 * MAX_BYTES)
        .execute(&mut *db)
        .await?;
    }
    Ok(())
}

pub(crate) async fn speech(
    db: &mut PgConnection,
    note_id: i64,
    user_id: i64,
    revision: i64,
    segment_id: i64,
    appended: &str,
    imported: bool,
) -> Result<()> {
    let kind = if imported { "import" } else { "voice" };
    let mut details = json!({"segment_id":segment_id,"appended":!appended.is_empty()});
    if !appended.is_empty() {
        details["added"] = appended.chars().count().into();
        details["after"] = excerpt(appended).into();
    }
    let event = record(db, note_id, user_id, revision, kind, details).await?;
    if !appended.is_empty() {
        delta(
            db,
            note_id,
            revision,
            event,
            json!({"changes":[],"append":appended}),
        )
        .await?;
    }
    sqlx::query("UPDATE aster_notes SET last_editor_id=$2 WHERE id=$1 AND last_editor_id<>$2")
        .bind(note_id)
        .bind(user_id)
        .execute(&mut *db)
        .await?;
    announce(db, note_id, None).await
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Cursor {
    before: Option<i64>,
    per_page: Option<i64>,
}
#[derive(sqlx::FromRow)]
struct Log {
    id: i64,
    revision: i64,
    author_id: i64,
    created: NaiveDateTime,
    kind: String,
    details: Value,
}

pub(super) async fn page(
    State(app): State<Application>,
    actor: Actor,
    Key(id): Key,
    Query(cursor): Query<Cursor>,
) -> Result<Json<Value>> {
    let before = cursor.before.unwrap_or(i64::MAX);
    let per_page = cursor.per_page.unwrap_or(35);
    if before <= 0 || !(1..=100).contains(&per_page) {
        return Err(Problem::invalid());
    }
    let mut tx = snapshot(&app, &actor).await?;
    let scope = rights(&mut tx, id, actor.id(), false).await?;
    let mut rows = sqlx::query_as::<_, Log>(
        "SELECT id,revision,author_id,created,kind,details FROM astering_note_activity
        WHERE note_id=$1 AND id>=$2 AND id<$3 ORDER BY id DESC LIMIT $4",
    )
    .bind(id)
    .bind(scope.joined_activity_id)
    .bind(before)
    .bind(per_page + 1)
    .fetch_all(&mut *tx)
    .await?;
    let more = rows.len() > per_page as usize;
    rows.truncate(per_page as usize);
    let people = People::load(
        &mut tx,
        rows.iter()
            .flat_map(|r| std::iter::once(r.author_id).chain(r.details["subject_id"].as_i64()))
            .collect(),
    )
    .await?;
    tx.commit().await?;
    let mut page = json!({"has_more":more});
    if more && let Some(last) = rows.last() {
        page["next_cursor"] = last.id.into();
    }
    let mut items = Vec::with_capacity(rows.len());
    for r in rows {
        let mut row = json!({"id":r.id,"revision":r.revision,"kind":r.kind,"created":stamp(Some(r.created)),
            "author":people.get(r.author_id),"added":0,"removed":0});
        for key in [
            "before",
            "after",
            "title_changed",
            "pin_changed",
            "added",
            "removed",
            "segment_id",
            "appended",
            "role",
        ] {
            if let Some(value) = r.details.get(key) {
                row[key] = value.clone();
            }
        }
        if let Some(user) = r.details["subject_id"].as_i64() {
            row["subject"] = people.get(user);
        }
        items.push(row);
    }
    page["items"] = Value::Array(items);
    Ok(Json(page))
}
