use super::receipts::Claim;
use super::*;
use crate::object::NamedJson;
use astering_conversations::Error as ChatError;
use confirmation::{Confirmation, Selection, fingerprint};
use std::collections::HashSet;
use uuid::Uuid;

type Reason = &'static str;
const UNKNOWN: Reason = "missing_or_forbidden";
const CHANGED: Reason = "changed";
const BUSY: Reason = "conversation_busy";
const INVALID_ITEM: Reason = "invalid_selection";
const FAILED: Reason = "unavailable";

fn reason(error: Problem) -> Reason {
    match error {
        Problem::Auth(_) | Problem::Request(StatusCode::NOT_FOUND, ..) => UNKNOWN,
        Problem::Request(_, _, "drive_confirm" | "drive_in_use") => "in_use",
        Problem::Request(_, _, "drive_chat_unreadable") => "references_unavailable",
        Problem::Request(_, _, "drive_purge_retry") => "purge_retry",
        Problem::Request(StatusCode::CONFLICT, ..) => CHANGED,
        _ => FAILED,
    }
}
fn chat_reason(error: ChatError) -> Reason {
    match error {
        ChatError::Forbidden | ChatError::Missing => UNKNOWN,
        ChatError::Busy => BUSY,
        ChatError::Changed => CHANGED,
        ChatError::Cancelled => "interrupted",
        _ => FAILED,
    }
}
fn chat_id(value: &str) -> Option<Uuid> {
    Uuid::parse_str(value)
        .ok()
        .filter(|id| id.to_string() == value)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Review {
    #[serde(rename = "$schema")]
    _schema: Option<serde::de::IgnoredAny>,
    #[serde(deserialize_with = "crate::object::array")]
    items: Vec<Selection>,
}

#[derive(Default, Serialize)]
struct Preview {
    name: String,
    allowed: bool,
    reason: Reason,
    bytes: i64,
    expected_freed_bytes: i64,
    usages: Vec<Value>,
    token: String,
}

async fn get_file(app: &Application, actor: &Actor, id: i64) -> Result<inventory::Item> {
    let mut db = app.0.pool.acquire().await?;
    inventory::current(&mut db, actor.id(), id).await
}

async fn check_file(
    app: &Application,
    actor: &Actor,
    q: &Selection,
    out: &mut Preview,
) -> std::result::Result<String, Reason> {
    let id = q.file_id().ok_or(INVALID_ITEM)?;
    let row = get_file(app, actor, id).await.map_err(reason)?;
    out.name = row.file.name;
    out.bytes = row.file.size;
    if q.revision != row.revision.to_string() {
        return Err(CHANGED);
    }
    if q.action != "clear_previews" && !row.in_drive {
        return Err("protected_original");
    }
    match q.action.as_str() {
        "trash" if row.trash || row.purging => return Err("already_trashed"),
        "purge" if !row.trash => return Err("must_trash_first"),
        "clear_previews" if row.purging => return Err("purge_in_progress"),
        "trash" | "purge" | "clear_previews" => (),
        _ => return Err(INVALID_ITEM),
    }
    if q.action != "clear_previews" && !row.purging {
        out.usages = references::locations(app, actor, id)
            .await
            .map_err(|_| "references_unavailable")?;
        if !out.usages.is_empty() {
            return Err("in_use");
        }
        let mut db = app.0.pool.acquire().await.map_err(|_| FAILED)?;
        let current = inventory::current(&mut db, actor.id(), id)
            .await
            .map_err(reason)?;
        if current.revision != row.revision || current.file.name != out.name {
            return Err(CHANGED);
        }
        if references::used(&mut db, id)
            .await
            .map_err(|_| "references_unavailable")?
        {
            return Err("in_use");
        }
    }
    if q.action != "trash" {
        let m = disk::measure(&app.0.drive, vec![id], None)
            .await
            .map_err(reason)?[0];
        let emptied = row.purging && m.original.is_none() && m.count == 0;
        if !m.complete || (!emptied && m.original != Some(row.file.size)) {
            return Err("original_unverified");
        }
        let original = if q.action == "purge" {
            m.original.unwrap_or_default()
        } else {
            0
        };
        out.expected_freed_bytes = original.checked_add(m.previews).ok_or(FAILED)?;
    }
    Ok(fingerprint())
}

async fn check_chat(
    app: &Application,
    actor: &Actor,
    q: &Selection,
    out: &mut Preview,
) -> std::result::Result<String, Reason> {
    let id = chat_id(&q.id).ok_or(UNKNOWN)?;
    let (title, revision, bytes, running) = app
        .0
        .conversations
        .storage_preview(&actor.0, id)
        .await
        .map_err(chat_reason)?;
    out.name = title;
    out.bytes = bytes;
    if q.action != "delete" {
        return Err(INVALID_ITEM);
    }
    if revision != q.revision {
        return Err(CHANGED);
    }
    if running {
        return Err(BUSY);
    }
    out.expected_freed_bytes = bytes;
    Ok(String::new())
}

#[derive(Serialize)]
struct Reviewed {
    #[serde(flatten)]
    choice: Selection,
    #[serde(flatten)]
    item: Preview,
}

pub(super) async fn preview(
    State(app): State<Application>,
    actor: Actor,
    NamedJson(body): NamedJson<Review>,
) -> Result<Json<Value>> {
    if !(1..=50).contains(&body.items.len()) || body.items.iter().any(|q| !q.valid()) {
        return Err(Problem::invalid());
    }
    let mut seen = HashSet::new();
    if body.items.iter().any(|q| !seen.insert((&q.kind, &q.id))) {
        return Err(INVALID);
    }
    let expiry = Storage::expires();
    let mut items = Vec::with_capacity(body.items.len());
    let mut bytes = 0i64;
    for choice in body.items {
        let mut item = Preview::default();
        let fingerprint = if choice.kind == "file" {
            check_file(&app, &actor, &choice, &mut item).await
        } else {
            check_chat(&app, &actor, &choice, &mut item).await
        };
        let choice = match fingerprint {
            Ok(usages) => {
                let value = Confirmation {
                    choice,
                    uid: actor.id(),
                    session: actor.0.session_id().into(),
                    name: item.name.clone(),
                    usages,
                    expires: expiry.timestamp(),
                };
                item.token = app.0.drive.storage.sign(&value)?;
                bytes = bytes
                    .checked_add(item.expected_freed_bytes)
                    .ok_or(UNAVAILABLE)?;
                item.allowed = true;
                value.choice
            }
            Err(r) => {
                item.reason = r;
                choice
            }
        };
        items.push(Reviewed { choice, item });
    }
    checked(
        &app,
        &actor,
        "StoragePreview",
        json!({"items":items,"expected_freed_bytes":bytes,"expires_at":expiry}),
    )
    .await
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Approved {
    #[serde(rename = "$schema")]
    _schema: Option<serde::de::IgnoredAny>,
    tokens: Vec<String>,
    confirm: bool,
}

#[derive(Serialize)]
struct Outcome {
    kind: String,
    id: String,
    action: String,
    status: Reason,
    reason: Reason,
    freed_bytes: i64,
    bytes_complete: bool,
}
impl Outcome {
    fn invalid() -> Self {
        Self {
            kind: String::new(),
            id: String::new(),
            action: String::new(),
            status: "blocked",
            reason: "preview_expired",
            freed_bytes: 0,
            bytes_complete: true,
        }
    }
    fn reject(mut self, failure: Reason) -> Self {
        if matches!(failure, "purge_retry" | "preview_cleanup_retry") {
            self.status = "failed";
            self.bytes_complete = false;
        }
        self.reason = failure;
        self
    }
    fn repeated(mut self) -> Self {
        self.status = "already_done";
        self.reason = "";
        self
    }
}

type Applied = std::result::Result<Option<blob::Removal>, Reason>;

// Lock both possible owners before touching disk. Non-Drive originals are
// protected. Only their regenerable previews may be cleared here.
async fn clear(app: &Application, actor: &Actor, id: i64, value: &Confirmation) -> Applied {
    let mut tx = app
        .0
        .auth
        .begin_authorized(&actor.0)
        .await
        .map_err(|_| UNKNOWN)?;
    sqlx::query("SELECT file_id FROM drive_files WHERE file_id=$1 FOR UPDATE")
        .bind(id)
        .execute(&mut *tx)
        .await
        .map_err(|_| FAILED)?;
    sqlx::query("SELECT id FROM files WHERE id=$1 FOR UPDATE")
        .bind(id)
        .execute(&mut *tx)
        .await
        .map_err(|_| FAILED)?;
    let current = inventory::current(&mut tx, actor.id(), id)
        .await
        .map_err(reason)?;
    if current.file.name != value.name
        || current.revision.to_string() != value.choice.revision
        || current.purging
    {
        return Err(CHANGED);
    }
    let actual = blob::remove(
        &app.0.drive,
        id,
        blob::RemovalPlan::Previews {
            size: current.file.size,
        },
    )
    .await
    .map_err(|_| "preview_cleanup_retry")?;
    tx.commit().await.map_err(|_| "preview_cleanup_retry")?;
    Ok(Some(actual))
}
async fn apply_file(app: &Application, actor: &Actor, value: &Confirmation) -> Applied {
    let q = &value.choice;
    let id = q.file_id().ok_or(INVALID_ITEM)?;
    if value.usages != fingerprint() {
        return Err(CHANGED);
    }
    let purge = q.action == "purge";
    let row = match get_file(app, actor, id).await {
        Ok(row) => row,
        Err(Problem::Request(StatusCode::NOT_FOUND, ..)) if purge => return Ok(None),
        Err(e) => return Err(reason(e)),
    };
    if row.file.name != value.name {
        return Err(CHANGED);
    }
    if q.action == "clear_previews" {
        return clear(app, actor, id, value).await;
    }
    if !row.in_drive {
        return Err("protected_original");
    }
    if purge && row.purging {
        // A previous attempt already committed the tombstone. Only the same
        // owner's signed purge may finish; finish rechecks all current pins.
        return Purge::check(app, actor, id)
            .await
            .map_err(reason)?
            .finish(true)
            .await
            .map(Some)
            .map_err(|_| "purge_retry");
    }
    if row.revision.to_string() != q.revision {
        return Err(CHANGED);
    }
    if purge && !row.trash {
        return Err("must_trash_first");
    }
    if !purge && q.action != "trash" {
        return Err(INVALID_ITEM);
    }
    let change = Change {
        _schema: None,
        revision: row.revision,
        action: if purge { Action::Purge } else { Action::Trash },
        name: String::new(),
        category: String::new(),
        pinned: false,
        temporary: None,
        confirm: purge,
        confirm_name: value.name.clone(),
    };
    let (_, freed) = apply_change(app, actor, id, change, true)
        .await
        .map_err(reason)?;
    Ok(Some(freed.unwrap_or(blob::Removal {
        bytes: 0,
        complete: true,
    })))
}
async fn apply_chat(app: &Application, actor: &Actor, value: &Confirmation) -> Applied {
    let q = &value.choice;
    if q.action != "delete" {
        return Err(INVALID_ITEM);
    }
    let id = chat_id(&q.id).ok_or(INVALID_ITEM)?;
    match app
        .0
        .conversations
        .storage_delete(&app.0.auth, &actor.0, id, &q.revision)
        .await
    {
        Ok(bytes) => Ok(Some(blob::Removal {
            bytes,
            complete: true,
        })),
        Err(ChatError::Missing) => Ok(None),
        Err(e) => Err(chat_reason(e)),
    }
}
async fn one(app: &Application, actor: &Actor, token: &str) -> Outcome {
    let storage = &app.0.drive.storage;
    let Some(value) = storage.verify(
        token,
        actor.id(),
        actor.0.session_id(),
        Utc::now().timestamp(),
    ) else {
        return Outcome::invalid();
    };
    let mut out = Outcome {
        kind: value.choice.kind.clone(),
        id: value.choice.id.clone(),
        action: value.choice.action.clone(),
        reason: "",
        ..Outcome::invalid()
    };
    let Ok(lock) = storage.lock(&value) else {
        return out.reject(FAILED);
    };
    let _guard = lock.lock().await;
    if Utc::now().timestamp() >= value.expires {
        return Outcome::invalid();
    }
    let mut receipt = match storage.reserve(token, value.expires) {
        Ok(Some(guard)) => guard,
        Ok(None) => return out.repeated(),
        Err(_) => return out.reject(FAILED),
    };
    let pool = &app.0.pool;
    let shared = match receipt.claim(pool, actor.id(), value.expires).await {
        Ok(Claim::Local) => false,
        Ok(Claim::Acquired) => true,
        Ok(Claim::Completed) => {
            receipt.done = true;
            return out.repeated();
        }
        Err(_) => return out.reject(FAILED),
    };
    let result = if Utc::now().timestamp() >= value.expires {
        Err(INVALID_ITEM)
    } else if value.choice.kind == "file" {
        apply_file(app, actor, &value).await
    } else {
        apply_chat(app, actor, &value).await
    };
    if shared
        && receipt
            .settle(pool, actor.id(), result.is_ok())
            .await
            .is_err()
    {
        // Retain a pending claim on uncertain publication. Never turn a
        // successful physical operation into permission to repeat it.
        tracing::warn!("Could not finalize a storage cleanup receipt");
    }
    match result {
        Err(e) => out.reject(e),
        Ok(None) => {
            receipt.done = true;
            out.repeated()
        }
        Ok(Some(removed)) => {
            receipt.done = true;
            out.status = "completed";
            out.freed_bytes = removed.bytes;
            out.bytes_complete = removed.complete;
            out
        }
    }
}

pub(super) async fn execute(
    State(app): State<Application>,
    actor: Actor,
    NamedJson(body): NamedJson<Approved>,
) -> Result<Json<Value>> {
    if !body.confirm {
        return Err(INVALID);
    }
    if !(1..=50).contains(&body.tokens.len()) {
        return Err(Problem::invalid());
    }
    let mut items = Vec::with_capacity(body.tokens.len());
    let mut freed = 0i64;
    let mut successes = 0;
    for token in body.tokens {
        let result = one(&app, &actor, &token).await;
        freed = freed.saturating_add(result.freed_bytes);
        successes += usize::from(matches!(result.status, "completed" | "already_done"));
        items.push(result);
    }
    checked(&app,&actor,"StorageExecute",json!({"items":items,"freed_bytes":freed,"completed":successes,"failed":items.len()-successes})).await
}
