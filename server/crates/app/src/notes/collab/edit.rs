use super::*;
use sha2::{Digest, Sha256};
use splice::Splice;
use uuid::Uuid;

#[derive(Deserialize, serde::Serialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Patch {
    client_id: String,
    expected_revision: i64,
    changes: Vec<Splice>,
    title: Option<String>,
    pinned: Option<bool>,
}
struct Receipt {
    id: String,
    digest: Vec<u8>,
}

async fn locked(db: &mut PgConnection, id: i64, actor: i64) -> Result<Note> {
    access(db, id, actor, true, true).await?;
    Ok(sqlx::query_as::<_, Note>(const_str::concat!(
        "SELECT ",
        META,
        ",content FROM aster_notes WHERE id=$1"
    ))
    .bind(id)
    .fetch_one(db)
    .await?)
}

pub(in crate::notes) async fn replace(
    db: &mut PgConnection,
    actor: i64,
    id: i64,
    edit: Edit,
    kind: &'static str,
) -> Result<Value> {
    let row = locked(db, id, actor).await?;
    if edit.expected_revision != Some(row.revision) {
        return Err(CONFLICT);
    }
    let changes = splice::difference(&row.content, &edit.content);
    let change = Change {
        changes,
        title: Some(edit.title),
        pinned: Some(edit.pinned),
        kind,
        receipt: None,
    };
    let mut result = save(db, row, actor, change).await?.json();
    decorate(db, actor, std::slice::from_mut(&mut result)).await?;
    Ok(result)
}

struct Change {
    changes: Vec<Splice>,
    title: Option<String>,
    pinned: Option<bool>,
    kind: &'static str,
    receipt: Option<Receipt>,
}
async fn save(db: &mut PgConnection, row: Note, actor: i64, change: Change) -> Result<Note> {
    let (content, mut details) = splice::apply(&row.content, &change.changes)?;
    let mut edit = Edit {
        title: change.title.unwrap_or_else(|| row.title.clone()),
        content,
        pinned: change.pinned.unwrap_or(row.pinned),
        expected_revision: Some(row.revision),
    };
    edit.normalize()?;
    if row.title == edit.title && row.pinned == edit.pinned && row.content == edit.content {
        return Ok(row);
    }
    let mut delta = json!({"changes":change.changes});
    if row.title != edit.title {
        details["title_changed"] = true.into();
        delta["title"] = edit.title.clone().into();
        if change.changes.is_empty() {
            details["before"] = excerpt(&row.title).into();
            details["after"] = excerpt(&edit.title).into();
        }
    }
    if row.pinned != edit.pinned {
        details["pin_changed"] = true.into();
        delta["pinned"] = edit.pinned.into();
    }
    let mut saved = sqlx::query_as::<_, Note>(const_str::concat!(
        "UPDATE aster_notes SET title=$3,content=$4,pinned=$5,
        title_bytes=$6,content_bytes=$7,excerpt=$8,revision=revision+1,updated=$9,last_editor_id=$2
        WHERE id=$1 AND revision=$10 RETURNING ",
        META,
        ",''::text AS content"
    ))
    .bind(row.id)
    .bind(actor)
    .bind(&edit.title)
    .bind(&edit.content)
    .bind(edit.pinned)
    .bind(edit.title.len() as i64)
    .bind(edit.content.len() as i64)
    .bind(excerpt(&edit.content))
    .bind(now())
    .bind(row.revision)
    .fetch_optional(&mut *db)
    .await?
    .ok_or(CONFLICT)?;
    let event = activity::record(db, row.id, actor, saved.revision, change.kind, details).await?;
    if let Some(receipt) = change.receipt {
        sqlx::query("UPDATE astering_note_activity SET client_id=$2::text::uuid,request_hash=$3 WHERE id=$1")
            .bind(event).bind(&receipt.id).bind(receipt.digest).execute(&mut *db).await?;
        delta["client_id"] = receipt.id.into();
    }
    activity::delta(db, row.id, saved.revision, event, delta).await?;
    announce(db, row.id, None).await?;
    saved.content = edit.content;
    Ok(saved)
}

fn response(row: Note) -> Json<Value> {
    Json(
        json!({"revision":row.revision,"updated":stamp(Some(row.updated)),"content_bytes":row.content_bytes,
        "title":row.title,"pinned":row.pinned,"excerpt":row.excerpt}),
    )
}

pub(super) async fn submit(
    State(app): State<Application>,
    actor: Actor,
    Key(id): Key,
    NamedJson(patch): NamedJson<Patch>,
) -> Result<Json<Value>> {
    if patch.expected_revision <= 0 || patch.changes.len() > 4096 {
        return Err(Problem::invalid());
    }
    let uuid = Uuid::parse_str(&patch.client_id).map_err(|_| Problem::invalid())?;
    if uuid.is_nil() || uuid.to_string() != patch.client_id {
        return Err(Problem::invalid());
    }
    let digest =
        Sha256::digest(serde_json::to_vec(&patch).map_err(|_| Problem::invalid())?).to_vec();
    let mut tx = app.0.auth.begin_authorized(&actor.0).await?;
    let row = locked(&mut tx, id, actor.id()).await?;
    // A response may be lost after commit. A retry can only acknowledge
    // this same actor and same edit. A later revision must be reconciled.
    let prior = sqlx::query_as::<_, (i64, Vec<u8>)>(
        "SELECT revision,request_hash FROM astering_note_activity
        WHERE note_id=$1 AND author_id=$2 AND client_id=$3::text::uuid",
    )
    .bind(id)
    .bind(actor.id())
    .bind(&patch.client_id)
    .fetch_optional(&mut *tx)
    .await?;
    if let Some((revision, hash)) = prior {
        if hash != digest || revision != row.revision {
            return Err(CONFLICT);
        }
        tx.commit().await?;
        return Ok(response(row));
    }
    if patch.expected_revision != row.revision {
        return Err(CONFLICT);
    }
    let change = Change {
        changes: patch.changes,
        title: patch.title,
        pinned: patch.pinned,
        kind: "edit",
        receipt: Some(Receipt {
            id: patch.client_id,
            digest,
        }),
    };
    let saved = save(&mut tx, row, actor.id(), change).await?;
    tx.commit().await?;
    Ok(response(saved))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Since {
    since: i64,
}

pub(super) async fn updates(
    State(app): State<Application>,
    actor: Actor,
    Key(id): Key,
    Query(q): Query<Since>,
) -> Result<Json<Value>> {
    if q.since <= 0 {
        return Err(Problem::invalid());
    }
    let mut tx = snapshot(&app, &actor).await?;
    let scope = rights(&mut tx, id, actor.id(), false).await?;
    let mut info = sqlx::query_as::<_, Note>(const_str::concat!(
        "SELECT ",
        META,
        ",''::text AS content FROM aster_notes WHERE id=$1"
    ))
    .bind(id)
    .fetch_one(&mut *tx)
    .await?
    .json();
    decorate(&mut tx, actor.id(), std::slice::from_mut(&mut info)).await?;
    let mut reset = q.since < scope.joined_revision
        || q.since > scope.revision
        || scope.revision - q.since > activity::WINDOW;
    let mut changes = Vec::new();
    if !reset && q.since < scope.revision {
        let ops=sqlx::query_as::<_,(i64,i64,Value)>("SELECT revision,author_id,patch FROM (
            SELECT revision,author_id,patch,sum(patch_bytes) OVER (ORDER BY revision) total FROM astering_note_activity
            WHERE note_id=$1 AND patch IS NOT NULL AND revision>$2 AND id>=$3
        ) stream WHERE total<=$4 ORDER BY revision")
            .bind(id).bind(q.since).bind(scope.joined_activity_id).bind(activity::MAX_BYTES)
            .fetch_all(&mut *tx).await?;
        if ops.len() as i64 != scope.revision - q.since {
            reset = true;
        } else {
            for (revision, author, mut op) in ops {
                op["revision"] = revision.into();
                op["author_id"] = author.into();
                changes.push(op);
            }
        }
    }
    tx.commit().await?;
    Ok(Json(
        json!({"revision":scope.revision,"version":scope.collab_version,"role":scope.role,"reset":reset,
        "changes":changes,"updated":info["updated"],"segment_count":info["segment_count"],
        "content_bytes":info["content_bytes"],"transcript_bytes":info["transcript_bytes"],"excerpt":info["excerpt"],
        "last_editor":info["last_editor"],"shared":info["shared"],"member_count":info["member_count"]}),
    ))
}
