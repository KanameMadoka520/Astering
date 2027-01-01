mod drive;
mod evidence;
mod export;
mod legacy;
pub(in crate::http) use evidence::{Budget as EvidenceBudget, Evidence};
pub(in crate::http) use media::{clean as clean_name, is_image, safe_mime};
mod media;

use super::{Access, Actor, Api, Body, ChatPath, NamedJson, id_of};
use crate::{
    Error, MAX_CHAT_ATTACHMENTS, Owner, Result, Uuid, camera,
    detail::{references::References, wire::ChatAttachment},
    record::{Record, go_time},
    storage::{
        Files,
        media::{MAX_BYTES, PendingUpload},
    },
};
use axum::{
    Extension, Router,
    body::Bytes,
    extract::{
        DefaultBodyLimit, Multipart, Path, State, multipart::MultipartRejection,
        rejection::PathRejection,
    },
    http::{HeaderMap, HeaderValue, StatusCode, header},
    response::{IntoResponse, Response},
    routing::{get, post},
};
use chrono::Utc;
use percent_encoding::{NON_ALPHANUMERIC, utf8_percent_encode};
use serde::Deserialize;
use serde_json::value::{RawValue, to_raw_value};
use std::{
    collections::{BTreeMap, BTreeSet},
    time::Duration,
};

type FilePath = std::result::Result<Path<(String, String)>, PathRejection>;
pub(super) fn routes() -> Router<Api> {
    Router::new()
        .route("/ai/conversations/{id}/export", get(export::download))
        .route(
            "/ai/conversations/{id}/attachments/{file}",
            get(download).delete(remove),
        )
        .route(
            "/ai/conversations/{id}/attachments",
            post(upload).layer(DefaultBodyLimit::max(MAX_BYTES + 1024 * 1024)),
        )
        .route(
            "/ai/conversations/{id}/attachments/from-drive",
            post(from_drive).layer(DefaultBodyLimit::max(4096)),
        )
}

fn path_ids(path: FilePath) -> Option<(Uuid, String)> {
    let Path((id, hash)) = path.ok()?;
    let id = id_of(Ok(Path(id)))?;
    (hash.chars().count() == 64).then_some((id, hash))
}

fn matches_tag(headers: &HeaderMap, tag: &str) -> bool {
    headers
        .get_all(header::IF_NONE_MATCH)
        .iter()
        .filter_map(|v| v.to_str().ok())
        .flat_map(|v| v.split(','))
        .map(str::trim)
        .any(|s| s == "*" || s.strip_prefix("W/").unwrap_or(s) == tag)
}

fn response(
    name: &str,
    mime: &str,
    data: Vec<u8>,
    validator: Option<(&str, &HeaderMap)>,
) -> Result<Response> {
    let mut result = data.into_response();
    if let Some((id, headers)) = validator {
        let tag = format!("\"{id}\"");
        if matches_tag(headers, &tag) {
            result = StatusCode::NOT_MODIFIED.into_response();
        }
        let h = result.headers_mut();
        h.insert(
            header::ETAG,
            HeaderValue::from_str(&tag).map_err(|_| Error::InvalidRecord)?,
        );
        h.insert(
            header::VARY,
            HeaderValue::from_static("Authorization, Cookie"),
        );
        h.insert(
            header::CACHE_CONTROL,
            HeaderValue::from_static("private, no-cache"),
        );
    } else {
        result
            .headers_mut()
            .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    }
    let h = result.headers_mut();
    let name = media::clean(name).unwrap_or_else(|| "attachment".to_owned());
    let filename = if name
        .bytes()
        .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'.' | b'-' | b'_'))
    {
        format!("attachment; filename={name}")
    } else {
        format!(
            "attachment; filename*=UTF-8''{}",
            utf8_percent_encode(&name, NON_ALPHANUMERIC)
        )
    };
    h.insert(
        header::CONTENT_TYPE,
        HeaderValue::from_str(mime).map_err(|_| Error::InvalidRecord)?,
    );
    h.insert(
        header::CONTENT_DISPOSITION,
        HeaderValue::from_str(&filename).map_err(|_| Error::InvalidRecord)?,
    );
    h.insert(
        header::X_CONTENT_TYPE_OPTIONS,
        HeaderValue::from_static("nosniff"),
    );
    Ok(result)
}

// Only references in user-visible messages and unsent drafts may authorize a download.
#[derive(Deserialize)]
struct Message {
    attachments: Option<Vec<ChatAttachment>>,
}
#[derive(Deserialize)]
struct Visible {
    id: Uuid,
    draft_attachments: Option<Vec<ChatAttachment>>,
    turns: Option<Vec<Message>>,
}
impl Visible {
    fn attachments(&self) -> impl Iterator<Item = &ChatAttachment> {
        self.draft_attachments.iter().flatten().chain(
            self.turns
                .iter()
                .flatten()
                .flat_map(|t| t.attachments.iter().flatten()),
        )
    }
}

struct Blobs<'a> {
    inner: &'a crate::Inner,
    files: &'a Files<'a>,
    access: &'a Access,
    authorized: Option<&'a std::collections::HashMap<i64, i64>>,
}

impl Blobs<'_> {
    fn read(&self, item: &ChatAttachment) -> Result<Vec<u8>> {
        let file = item.drive_file_id;
        let bytes = if file > 0 {
            let size = match self.authorized {
                Some(known) => known.get(&file).copied(),
                None => self
                    .access
                    .drive(BTreeSet::from([file]))?
                    .get(&file)
                    .copied(),
            };
            if size != Some(item.size) {
                return Err(Error::Missing);
            }
            self.inner.read_drive(file, item.size)?
        } else {
            self.files.legacy(&item.id)?
        };
        let digest = media::hash(&bytes);
        if bytes.len() as i64 != item.size
            || (digest != item.id && media::reference_id(file, &item.mime, &digest) != item.id)
        {
            return Err(Error::Missing);
        }
        Ok(bytes)
    }

    fn choose<'a>(
        &self,
        items: impl Iterator<Item = &'a ChatAttachment>,
        hash: &str,
    ) -> Result<(&'a ChatAttachment, Vec<u8>)> {
        let mut failure = Error::Missing;
        let mut seen = BTreeSet::new();
        for item in items.filter(|a| a.id == hash && seen.insert(a.drive_file_id)) {
            match self.read(item) {
                Ok(bytes) => return Ok((item, bytes)),
                Err(Error::Missing) => (),
                Err(Error::Forbidden) => return Err(Error::Forbidden),
                Err(e) => failure = e,
            }
        }
        Err(failure)
    }
}

async fn download(
    State(api): State<Api>,
    Extension((owner, principal)): Actor,
    path: FilePath,
    headers: HeaderMap,
) -> Response {
    let Some((id, hash)) = path_ids(path) else {
        return api.invalid();
    };
    let access = api.access(principal);
    api.directory
        .job(&api.directory.0.readers, move |inner, cancel| {
            let files = inner.files(owner)?;
            let (stamp, raw) = files.load_record(id)?;
            let visible: Visible = serde_json::from_slice(&raw)?;
            drop(raw);
            if visible.id != id {
                return Err(Error::InvalidRecord);
            }
            let auth = Blobs {
                inner,
                files: &files,
                access: &access,
                authorized: None,
            };
            cancel.check()?;
            let (item, bytes) = auth.choose(visible.attachments(), &hash)?;
            // A transfer can outlive a session or a restored drive membership.
            if inner.drive.is_some() && item.drive_file_id > 0 {
                let key = item.drive_file_id;
                if access.drive(BTreeSet::from([key]))?.get(&key) != Some(&item.size) {
                    return Err(Error::Missing);
                }
            }
            if files.stamp(id)? != stamp {
                return Err(Error::Changed);
            }
            cancel.check()?;
            let validator = media::is_image(&item.mime).then_some((item.id.as_str(), &headers));
            response(&item.name, &item.mime, bytes, validator)
        })
        .await
        .unwrap_or_else(|e| api.error(e))
}

enum Draft {
    Remove(String),
    Existing(i64),
    Bytes(String, Bytes),
}

struct Change {
    user: Owner,
    id: Uuid,
    access: Access,
    draft: Draft,
    original: Option<(i64, i64)>,
}

enum Update {
    Applied,
    RetrySnapshot,
}

async fn apply(api: Api, Extension((user, principal)): Actor, id: Uuid, draft: Draft) -> Response {
    let task = Change {
        user,
        id,
        access: api.access(principal),
        draft,
        original: None,
    };
    match api
        .directory
        .job(&api.directory.0.writers, move |inner, cancel| {
            task.run(inner, cancel)
        })
        .await
    {
        Ok(None) => StatusCode::NO_CONTENT.into_response(),
        Ok(Some(file)) => api.created("ChatAttachment", file),
        Err(e) => api.error(e),
    }
}

async fn remove(State(api): State<Api>, actor: Actor, path: FilePath) -> Response {
    let Some((id, hash)) = path_ids(path) else {
        return api.invalid();
    };
    apply(api, actor, id, Draft::Remove(hash)).await
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct DriveInput {
    file_id: i64,
}

async fn from_drive(
    State(api): State<Api>,
    actor: Actor,
    path: ChatPath,
    body: Body<DriveInput>,
) -> Response {
    let (Some(id), Ok(NamedJson(input))) = (id_of(path), body) else {
        return api.invalid();
    };
    if input.file_id < 1 {
        return api.invalid();
    }
    apply(api, actor, id, Draft::Existing(input.file_id)).await
}

async fn parse(mut form: Multipart) -> std::result::Result<Draft, StatusCode> {
    let mut input = None;
    while let Some(mut file) = form.next_field().await.map_err(|e| e.status())? {
        if file.name() != Some("file") || input.is_some() {
            return Err(StatusCode::BAD_REQUEST);
        }
        let name = file
            .file_name()
            .and_then(media::clean)
            .ok_or(StatusCode::UNPROCESSABLE_ENTITY)?;
        let mut bytes = Vec::new();
        while let Some(chunk) = file.chunk().await.map_err(|e| e.status())? {
            if bytes.len() + chunk.len() > MAX_BYTES {
                return Err(StatusCode::PAYLOAD_TOO_LARGE);
            }
            bytes.extend_from_slice(&chunk);
        }
        if bytes.len() > camera::MAX_CAMERA_BYTES
            && (camera::is_heic(&bytes)
                || media::content_type(&bytes[..8192]).starts_with("image/"))
        {
            return Err(StatusCode::PAYLOAD_TOO_LARGE);
        }
        input = Some(Draft::Bytes(name, Bytes::from(bytes)));
    }
    input.ok_or(StatusCode::BAD_REQUEST)
}

async fn upload(
    State(api): State<Api>,
    actor: Actor,
    path: ChatPath,
    form: std::result::Result<Multipart, MultipartRejection>,
) -> Response {
    let Some(id) = id_of(path) else {
        return api.invalid();
    };
    let Ok(form) = form else {
        return api.failure(StatusCode::BAD_REQUEST, "multipart file required");
    };
    let Ok(_slot) = api.directory.0.uploads.try_now() else {
        return api.error(Error::Busy);
    };
    let input = match tokio::time::timeout(Duration::from_secs(120), parse(form)).await {
        Ok(Ok(input)) => input,
        Ok(Err(status)) => return api.failure(status, "invalid attachment"),
        Err(_) => return api.failure(StatusCode::REQUEST_TIMEOUT, "upload timed out"),
    };
    apply(api, actor, id, input).await
}

impl Change {
    fn candidate(&mut self, inner: &crate::Inner) -> Result<Option<ChatAttachment>> {
        let (name, data, drive) = match &self.draft {
            Draft::Remove(_) => return Ok(None),
            Draft::Bytes(name, data) => (name.clone(), data.clone(), 0),
            Draft::Existing(file) => {
                let (name, size) = self.access.existing_file(*file)?;
                let name = media::clean(&name).unwrap_or_else(|| "attachment".into());
                (name, Bytes::from(inner.read_drive(*file, size)?), *file)
            }
        };
        if camera::is_heic(&data) {
            let (item, jpeg) = media::camera_copy(&name, &data)?;
            self.original = (drive > 0).then_some((drive, data.len() as i64));
            self.draft = Draft::Bytes(item.name.clone(), Bytes::from(jpeg));
            return Ok(Some(item));
        }
        media::inspect(&name, &data, drive).map(Some)
    }

    fn run(
        mut self,
        inner: &crate::Inner,
        cancel: &crate::Cancellation,
    ) -> Result<Option<ChatAttachment>> {
        let files = inner.files(self.user)?;
        files.stamp(self.id)?;
        cancel.check()?;
        let mut new = self.candidate(inner)?;
        let mut pending = None;
        // A common case is two attachments chosen together. Merge on top of
        // the latest draft without issuing a second PUT or replaying a commit.
        for _ in 0..3 {
            if inner.live.get(self.user, self.id).is_some() {
                return Err(Error::Changed);
            }
            cancel.check()?;
            if let Update::Applied =
                self.update_snapshot(inner, cancel, &files, &mut new, &mut pending)?
            {
                return Ok(new);
            }
        }
        Err(Error::Changed)
    }

    fn update_snapshot(
        &self,
        inner: &crate::Inner,
        cancel: &crate::Cancellation,
        files: &Files<'_>,
        new: &mut Option<ChatAttachment>,
        pending: &mut Option<PendingUpload>,
    ) -> Result<Update> {
        let (user, id, access, draft) = (self.user, self.id, &self.access, &self.draft);
        let (stamp, raw) = files.load_record(id)?;
        let mut fields: BTreeMap<&str, &RawValue> = serde_json::from_slice(&raw)?;
        let mut drafts: Vec<&RawValue> = match fields.get("draft_attachments") {
            Some(value) => {
                serde_json::from_str::<Option<Vec<&RawValue>>>(value.get())?.unwrap_or_default()
            }
            None => Vec::new(),
        };
        let mut removed = None;
        for (i, saved) in drafts.iter().enumerate() {
            let current: ChatAttachment = serde_json::from_str(saved.get())?;
            match draft {
                Draft::Remove(hash) if *hash != current.id => continue,
                Draft::Remove(_) => (),
                _ => {
                    let item = new.as_ref().ok_or(Error::InvalidAttachment)?;
                    let same = match draft {
                        Draft::Existing(_) => {
                            // For ordinary files, the selected Drive original
                            // takes precedence over a duplicate byte sequence.
                            item.drive_file_id == current.drive_file_id
                                || (media::is_image(&item.mime) && item.id == current.id)
                        }
                        Draft::Bytes(_, data) => {
                            let hash = if pending.is_some() {
                                media::hash(data)
                            } else {
                                item.id.clone()
                            };
                            (media::is_image(&item.mime) || item.name == current.name)
                                && (hash == current.id
                                    || media::reference_id(
                                        current.drive_file_id,
                                        &item.mime,
                                        &hash,
                                    ) == current.id)
                        }
                        Draft::Remove(_) => false,
                    };
                    if !same {
                        continue;
                    }
                    match (Blobs {
                        inner,
                        files,
                        access,
                        authorized: None,
                    })
                    .read(&current)
                    {
                        Ok(_) => {
                            cancel.check()?;
                            let _grant = access.guard()?;
                            if inner.files(user)?.stamp(id)? != stamp {
                                return Ok(Update::RetrySnapshot);
                            }
                            *new = Some(current);
                            return Ok(Update::Applied);
                        }
                        Err(Error::Missing) => (),
                        Err(e) => return Err(e),
                    }
                }
            }
            removed = Some((i, current));
            break;
        }
        if new.is_none() && removed.is_none() {
            return Err(Error::Missing);
        }
        if removed.is_none() && drafts.len() >= MAX_CHAT_ATTACHMENTS {
            return Err(Error::InvalidAttachment);
        }
        let saved_item;
        let now = to_raw_value(&go_time(&Utc::now().fixed_offset()))?;
        if let Some(item) = new.as_mut() {
            if pending.is_none()
                && let Draft::Bytes(_, data) = draft
            {
                cancel.check()?;
                item.drive_file_id = access.allocate_file()?;
                item.id = media::reference_id(item.drive_file_id, &item.mime, &item.id);
                *pending = Some(inner.stage_drive(item.drive_file_id, data)?);
            }
            saved_item = to_raw_value(item)?;
            if let Some((i, _)) = removed.as_ref() {
                drafts[*i] = &saved_item;
            } else {
                drafts.push(&saved_item);
            }
            fields.insert("updated", &now);
        } else if let Some((i, _)) = removed.as_ref() {
            drafts.remove(*i);
        }
        let saved = to_raw_value(&drafts)?;
        if drafts.is_empty() {
            fields.remove("draft_attachments");
        } else {
            fields.insert("draft_attachments", &saved);
        }
        let plain = serde_json::to_vec(&fields)?;
        drop(raw);
        let record = Record::from_bytes(&plain, id)?;
        let refs = if removed.is_some() {
            Some(References::from_bytes(&plain)?)
        } else {
            None
        };
        // No object-store I/O while holding the account-wide membership
        // mutex. Under the existing lock order, accept only the exact record
        // we inspected. A retry is legal only before any metadata publication.
        cancel.check()?;
        let account = inner.account(user);
        let _shared = account.lifecycle.read();
        let _membership = account.membership.lock();
        let slot = account.writer(id);
        let _write = slot.lock();
        if inner.live.get(user, id).is_some() {
            return Err(Error::Changed);
        }
        if inner.files(user)?.stamp(id)? != stamp {
            return Ok(Update::RetrySnapshot);
        }
        account.replace(files, stamp, &record, plain, cancel, || {
            if let Some(file) = new.as_ref() {
                access.attach(id, file, pending.as_mut(), self.original)?;
            }
            access.guard()
        })?;
        if let (Some((_, old)), Some(remaining)) = (removed, refs) {
            if old.drive_file_id > 0 {
                if !remaining.drive.contains(&old.drive_file_id) {
                    let _ = access.release_draft(id, old.drive_file_id);
                }
            } else {
                super::cleanup_legacy(files, &BTreeSet::from([old.id]));
            }
        }
        Ok(Update::Applied)
    }
}

pub(in crate::http) fn sent_file(
    inner: &crate::Inner,
    files: &Files<'_>,
    access: &Access,
    chat: crate::detail::wire::Conversation,
    hash: &str,
) -> Result<(ChatAttachment, Vec<u8>)> {
    let auth = Blobs {
        inner,
        files,
        access,
        authorized: None,
    };
    let sent = chat.turns.iter().rev().flat_map(|t| t.attachments.iter());
    let (selected, bytes) = auth.choose(sent, hash)?;
    Ok((selected.clone(), bytes))
}
pub(in crate::http) fn fingerprint(bytes: &[u8]) -> String {
    media::hash(bytes)
}

impl crate::ChatImage {
    pub(in crate::http) fn from_picture(
        actor: i64,
        file: i64,
        data: Vec<u8>,
        mut source: crate::http::tools::ImageOrigin,
    ) -> Result<Self> {
        use image::{codecs::jpeg::JpegEncoder, imageops::FilterType};
        let mime = media::content_type(&data);
        if !media::is_image(mime)
            || !(1..=camera::MAX_CAMERA_BYTES).contains(&data.len())
            || file < 0
        {
            return Err(Error::InvalidAttachment);
        }
        source.name = media::clean(&source.name).ok_or(Error::InvalidAttachment)?;
        let format = image::guess_format(&data).map_err(|_| Error::InvalidAttachment)?;
        let animation = crate::animated_image::read(std::io::Cursor::new(&data), format)
            .map_err(|_| Error::InvalidAttachment)?
            .map(|animation| animation.thumbnail_with_limit(192, 144, 48 * 1024 - 3))
            .transpose()
            .map_err(|_| Error::InvalidAttachment)?
            .flatten();
        let picture = media::decode(&data)?;
        let tile = picture
            .resize_exact(32, 32, FilterType::Nearest)
            .to_rgba8()
            .into_raw();
        let mut thumbnail = Vec::new();
        JpegEncoder::new_with_quality(&mut thumbnail, 75)
            .encode_image(&picture.thumbnail(192, 144).into_rgb8())
            .map_err(|_| Error::InvalidAttachment)?;
        let size = (picture.width(), picture.height());
        Ok(Self {
            actor,
            file,
            hash: media::hash(&data),
            size: data.len() as i64,
            mime: mime.into(),
            wellness: None,
            backdrop: Some(crate::http::tools::Backdrop {
                source,
                size,
                tile,
                thumbnail,
                animation,
                import: (file == 0).then_some(data),
            }),
        })
    }
}
