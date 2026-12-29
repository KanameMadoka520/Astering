pub(super) mod attachments;
mod history;
mod personal_storage;
use super::{Api, Body, NamedJson};
use crate::{
    Error, Metadata, Owner, Result, Uuid,
    detail::{references::References, wire::Conversation},
    record::{Record, go_time},
    storage::Files,
};
use astering_identity::{Identity, Principal};
use axum::{
    Extension, Router,
    extract::{DefaultBodyLimit, Path, State, rejection::PathRejection},
    http::StatusCode,
    response::{IntoResponse, Response},
    routing::{get, post},
};
use chrono::Utc;
use serde::Deserialize;
use sqlx::{Postgres, Transaction};
use std::collections::{BTreeSet, HashMap};

type Actor = Extension<(Owner, Principal)>;
type ChatPath = std::result::Result<Path<String>, PathRejection>;

pub(super) fn routes() -> Router<Api> {
    Router::new()
        .route("/user/storage/conversations", get(personal_storage::list))
        .route("/ai/conversations", post(create))
        .route("/ai/conversations/{id}", get(detail).delete(delete))
        .route("/ai/conversations/{id}/history-window", get(history::read))
        .route("/ai/conversations/{id}/organization", post(organize))
        .route("/ai/conversations/{id}/title", post(rename))
        .route("/ai/conversations/{id}/fork", post(fork))
        .layer(DefaultBodyLimit::max(128 * 1024))
        .merge(attachments::routes())
}

pub(super) fn id_of(path: ChatPath) -> Option<Uuid> {
    path.ok().and_then(|Path(raw)| {
        Uuid::parse_str(&raw)
            .ok()
            .filter(|id| id.to_string() == raw)
    })
}

pub(super) struct Access {
    pub identity: Identity,
    pub principal: Principal,
}

impl Access {
    // All methods of this guard run on a bounded blocking worker. A read-only
    // transaction holds the SID and user share locks across atomic publication.
    pub fn guard(&self) -> Result<Transaction<'static, Postgres>> {
        tokio::runtime::Handle::current()
            .block_on(self.identity.begin_authorized(&self.principal))
            .map_err(|error| {
                if error.status.is_server_error() {
                    Error::Storage
                } else {
                    Error::Forbidden
                }
            })
    }

    pub(super) fn drive(&self, ids: BTreeSet<i64>) -> Result<HashMap<i64, i64>> {
        if ids.is_empty() {
            return Ok(HashMap::new());
        }
        let mut tx = self.guard()?;
        let rows = tokio::runtime::Handle::current().block_on(
            sqlx::query_as::<_, (i64, i64)>(
                "SELECT d.file_id, f.size::bigint FROM drive_files d JOIN files f ON f.id=d.file_id
                 WHERE d.owner_id=$1 AND d.file_id = ANY($2) AND NOT d.purging"
            )
            .bind(self.principal.user_id.get())
            .bind(ids.into_iter().collect::<Vec<_>>())
            .fetch_all(&mut *tx)
        ).map_err(|_| Error::Storage)?;
        Ok(rows.into_iter().collect())
    }

    fn pin(&self, id: Uuid, refs: &References) -> Result<()> {
        if refs.drive.is_empty() {
            return Ok(());
        }
        let mut tx = self.guard()?;
        tokio::runtime::Handle::current().block_on(async {
            let uid = self.principal.user_id.get();
            let ids: Vec<_> = refs.drive.iter().copied().collect();
            // The assignment invalidates any stale drive purge preview. Collect
            // locks in numeric order when two branches share more than one file.
            let rows = sqlx::query_as::<_, (i64, bool)>(
                "SELECT file_id,purging FROM drive_files WHERE owner_id=$1 AND file_id=ANY($2)
                 ORDER BY file_id FOR UPDATE",
            )
            .bind(uid)
            .bind(&ids)
            .fetch_all(&mut *tx)
            .await
            .map_err(|_| Error::Storage)?;
            if rows.iter().any(|(_, purging)| *purging) {
                return Err(Error::Changed);
            }
            let owned: Vec<i64> = rows.into_iter().map(|(file, _)| file).collect();
            sqlx::query(
                "UPDATE drive_files SET revision=revision+1 WHERE owner_id=$1 AND file_id=ANY($2)",
            )
            .bind(uid)
            .bind(&owned)
            .execute(&mut *tx)
            .await
            .map_err(|_| Error::Storage)?;
            sqlx::query(
                "INSERT INTO drive_chat_refs(owner_id,conversation_id,file_id,created)
                 SELECT $1,$2,file_id,now() FROM drive_files WHERE owner_id=$1 AND file_id=ANY($3)
                 ON CONFLICT DO NOTHING",
            )
            .bind(uid)
            .bind(id.to_string())
            .bind(&owned)
            .execute(&mut *tx)
            .await
            .map_err(|_| Error::Storage)?;
            tx.commit().await.map_err(|_| Error::Unknown)
        })
    }

    fn release(&self, id: Uuid) -> Result<()> {
        let mut tx = self.guard()?;
        tokio::runtime::Handle::current()
            .block_on(async {
                sqlx::query("DELETE FROM drive_chat_refs WHERE owner_id=$1 AND conversation_id=$2")
                    .bind(self.principal.user_id.get())
                    .bind(id.to_string())
                    .execute(&mut *tx)
                    .await?;
                tx.commit().await
            })
            .map_err(|_| Error::Storage)
    }
}

impl Api {
    pub(super) fn access(&self, principal: Principal) -> Access {
        Access {
            identity: self.identity.clone(),
            principal,
        }
    }

    pub(super) fn invalid(&self) -> Response {
        self.failure(StatusCode::UNPROCESSABLE_ENTITY, "validation failed")
    }
}

pub(super) async fn detail(State(api): State<Api>, actor: Actor, path: ChatPath) -> Response {
    read_detail(api, actor, path, None).await
}

async fn read_detail(
    api: Api,
    Extension((owner, principal)): Actor,
    path: ChatPath,
    window: Option<history::Request>,
) -> Response {
    let Some(id) = id_of(path) else {
        return api.invalid();
    };
    let access = api.access(principal);
    let response = api.clone();
    let result = api
        .directory
        .job(&api.directory.0.readers, move |inner, cancel| {
            // Optimistic snapshot for ordinary reads. A busy agent may have
            // checkpointed during attachment validation. In that case serialize
            // one retry against only this conversation's writer.
            let snapshot = || {
                let files = inner.files(owner)?;
                let (stamp, bytes) = files.load_record(id)?;
                let live = inner.live.get(owner, id);
                let active = live.is_some();
                let record = Record::parse(&bytes, id, active)?;
                let mut detail = Conversation::from_record(&record, &bytes)?;
                if let Some(live) = live {
                    live.overlay(&mut detail)
                } else {
                    super::runs::recovery::describe(owner, id, &bytes, &mut detail);
                }
                drop(record);
                drop(bytes);
                cancel.check()?;
                let sizes = access.drive(detail.drive_ids())?;
                detail.decorate(&files, stamp.size(), &sizes)?;
                if stamp != files.stamp(id)? {
                    return Err(Error::Changed);
                }
                cancel.check()?;
                match &window {
                    Some(request) => request.render(&response, detail, active),
                    None => Ok(response.success("Conversation", detail)),
                }
            };
            match snapshot() {
                Err(Error::Changed) => {
                    let account = inner.account(owner);
                    let writer = account.writer(id);
                    let _write = writer.lock();
                    cancel.check()?;
                    snapshot()
                }
                result => result,
            }
        })
        .await;
    result.unwrap_or_else(|e| api.error(e))
}

async fn update(
    api: Api,
    Extension((owner, principal)): Actor,
    path: ChatPath,
    change: Metadata,
) -> Response {
    let Some(id) = id_of(path) else {
        return api.invalid();
    };
    if change
        .title
        .as_ref()
        .is_some_and(|s| !(1..=150).contains(&s.chars().count()))
    {
        return api.invalid();
    }
    let access = api.access(principal);
    let response = api.clone();
    api.directory
        .edit(
            owner,
            id,
            move |record| record.organize(change),
            move || access.guard(),
            move |record, raw| {
                let mut out = Conversation::from_record(record, raw)?;
                if let Some(live) = response.directory.0.live.get(owner, id) {
                    live.overlay(&mut out)
                } else {
                    super::runs::recovery::describe(owner, id, raw, &mut out);
                }
                Ok(response.created("Conversation", out))
            },
        )
        .await
        .unwrap_or_else(|e| api.error(e))
}

async fn organize(
    State(api): State<Api>,
    actor: Actor,
    path: ChatPath,
    body: Body<Metadata>,
) -> Response {
    let Ok(NamedJson(change)) = body else {
        return api.invalid();
    };
    update(api, actor, path, change).await
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Title {
    title: String,
}

async fn rename(
    State(api): State<Api>,
    actor: Actor,
    path: ChatPath,
    body: Body<Title>,
) -> Response {
    let Ok(NamedJson(change)) = body else {
        return api.invalid();
    };
    update(
        api,
        actor,
        path,
        Metadata {
            title: Some(change.title),
            ..Default::default()
        },
    )
    .await
}

#[derive(Default, Deserialize)]
#[serde(default, deny_unknown_fields)]
struct Create {
    title: String,
}

async fn create(State(api): State<Api>, actor: Actor, body: Body<Create>) -> Response {
    let Ok(NamedJson(change)) = body else {
        return api.invalid();
    };
    if change.title.chars().count() > 150 {
        return api.invalid();
    }
    insert(api, actor, Origin::New(change.title)).await
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Branch {
    turn_id: Uuid,
}

async fn fork(
    State(api): State<Api>,
    actor: Actor,
    path: ChatPath,
    body: Body<Branch>,
) -> Response {
    let (Some(source), Ok(NamedJson(change))) = (id_of(path), body) else {
        return api.invalid();
    };
    insert(api, actor, Origin::Branch(source, change.turn_id)).await
}

enum Origin {
    New(String),
    Branch(Uuid, Uuid),
}

async fn insert(api: Api, Extension((owner, principal)): Actor, origin: Origin) -> Response {
    match insert_record(&api, owner, principal, origin).await {
        Ok(c) => api.created("Conversation", c),
        Err(e) => api.error(e),
    }
}
pub(super) async fn automated_conversation(
    api: &Api,
    owner: Owner,
    principal: Principal,
    title: String,
) -> Result<Uuid> {
    if !principal.is_automation() || principal.user_id.get() != owner.0 {
        return Err(Error::Forbidden);
    }
    let result = insert_record(api, owner, principal, Origin::New(title)).await?;
    Uuid::parse_str(&result.id).map_err(|_| Error::InvalidRecord)
}
async fn insert_record(
    api: &Api,
    owner: Owner,
    principal: Principal,
    origin: Origin,
) -> Result<Conversation> {
    let permit = api.directory.0.writers.for_actor(&principal).await?;
    let access = api.access(principal);
    api.directory
        .dispatch(permit, move |inner, cancel| {
            let account = inner.account(owner);
            account.load(|| inner.files(owner), false, cancel)?;
            let _shared = account.lifecycle.read();
            let _membership = account.membership.lock();
            cancel.check()?;
            if account.index.lock().as_ref().ok_or(Error::Changed)?.len() >= 100 {
                return Err(Error::Limit);
            }
            let files = Files::at(
                &inner.base,
                &inner.key,
                owner,
                matches!(origin, Origin::New(_)),
            )?;
            let new_id = Uuid::new_v4();
            let now = go_time(&Utc::now().fixed_offset());
            let bytes = match origin {
                Origin::New(title) => Conversation::create(new_id, now, &title)?.to_private()?,
                Origin::Branch(id, turn) => {
                    let slot = account.writer(id);
                    let _source = slot.lock();
                    if inner.live.get(owner, id).is_some() {
                        return Err(Error::Changed);
                    }
                    let (_, raw) = files.load_record(id)?;
                    let record = Record::from_bytes(&raw, id)?;
                    Conversation::from_record(&record, &raw)?.branch(&raw, new_id, turn, now)?
                }
            };
            let record = Record::from_bytes(&bytes, new_id)?;
            let result = Conversation::from_record(&record, &bytes)?;
            let refs = References::from_bytes(&bytes)?;
            cancel.check()?;
            let mut pinned = false;
            let stamp = files.save_record(new_id, bytes, || {
                if !matches!(files.stamp(new_id), Err(Error::Missing)) {
                    return Err(Error::Changed);
                }
                cancel.check()?;
                access.pin(new_id, &refs)?;
                pinned = !refs.drive.is_empty();
                let grant = access.guard()?;
                cancel.check()?;
                Ok(grant)
            });
            match stamp {
                Ok(stamp) => {
                    if let Some(index) = account.index.lock().as_mut() {
                        index.put(record.index(stamp)?);
                    }
                }
                Err(Error::Unknown) => {
                    *account.index.lock() = None;
                    return Err(Error::Unknown);
                }
                Err(e) => {
                    if pinned {
                        let _ = access.release(new_id);
                    }
                    return Err(e);
                }
            }
            Ok(result)
        })
        .await
}

async fn delete(
    State(api): State<Api>,
    Extension((owner, principal)): Actor,
    path: ChatPath,
) -> Response {
    let Some(id) = id_of(path) else {
        return api.invalid();
    };
    match remove(&api.directory, api.access(principal), owner, id, None).await {
        Ok(_) => StatusCode::NO_CONTENT.into_response(),
        Err(e) => api.error(e),
    }
}

// Normal deletion and space cleanup share the writer, running check, SID
// guard, ciphertext unlink, directory sync, index, pins and legacy GC.
async fn remove(
    directory: &crate::Directory,
    access: Access,
    owner: Owner,
    id: Uuid,
    expected: Option<String>,
) -> Result<i64> {
    directory
        .job(&directory.0.writers, move |inner, cancel| {
            let account = inner.account(owner);
            let _shared = account.lifecycle.read();
            let _membership = account.membership.lock();
            let slot = account.writer(id);
            let _writer = slot.lock();
            if inner.live.get(owner, id).is_some() {
                return Err(if expected.is_some() {
                    Error::Busy
                } else {
                    Error::Changed
                });
            }
            cancel.check()?;
            let files = inner.files(owner)?;
            let (stamp, bytes) = if let Some(revision) = expected {
                let (stamp, bytes, current) = files.reviewed(id)?;
                if current != revision {
                    return Err(Error::Changed);
                }
                (stamp, bytes)
            } else {
                files.load_record(id)?
            };
            Record::from_bytes(&bytes, id)?;
            let refs = References::from_bytes(&bytes)?;
            drop(bytes);
            {
                let _guard = access.guard()?;
                if stamp != files.stamp(id)? {
                    return Err(Error::Changed);
                }
                cancel.check()?;
                let removed = files.remove_record(id);
                account.inventory.discard(owner, Some(id));
                if let Err(e) = removed {
                    if e == Error::Unknown {
                        *account.index.lock() = None;
                    }
                    return Err(e);
                }
            }
            if let Some(index) = account.index.lock().as_mut() {
                index.remove(id);
            }
            // Only release pins after the ciphertext unlink and directory sync.
            // On any ambiguity a redundant pin is safer than a dangling reference.
            let _ = access.release(id);
            cleanup_legacy(&files, &refs.legacy);
            Ok(stamp.size() as i64)
        })
        .await
}

fn cleanup_legacy(files: &Files<'_>, candidates: &BTreeSet<String>) {
    if candidates.is_empty() {
        return;
    }
    let mut used = References::default();
    let scan = files.visit(|id, _| {
        let (_, raw) = files.load_record(id)?;
        used.scan(&raw)
    });
    if scan.is_ok() {
        for hash in candidates.difference(&used.legacy) {
            let _ = files.remove_attachment(hash);
        }
    }
}
