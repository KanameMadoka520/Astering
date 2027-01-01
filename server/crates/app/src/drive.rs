//! Personal originals and project attachments have independent lifetimes.
//! Database locks cover authorization and references, never network streaming.
use crate::object::NamedJson;
mod attachments;
pub(crate) use attachments::validate_cover;
mod avatar;
mod background;
mod background_revision;
mod blob;
pub(crate) use blob::{check_files, mime as detect_mime, original};
pub(crate) mod chat_images;
mod directory_avatar;
mod export;
mod gravatar;
pub(crate) mod history;
mod images;
pub(crate) mod import;
mod library;
pub(crate) mod meals;
pub(crate) mod mounts;
mod object;
pub(crate) use object::maintenance;
mod orphan;
pub(crate) use orphan::{reap_attachments, reap_bot};
mod personal_storage;
mod project_files;
mod purge;
use purge::Purge;
mod references;
mod replica;
mod richtext;
pub(crate) use replica::{Replicas, project as project_copy};
pub(crate) use richtext::{current_images, safe_image_source};
mod unsplash;
mod upload;

use crate::{
    Actor, Application, Problem, Result,
    access::{AccountActor, ProjectId, Subject, TaskId},
    query::{Page, stamp},
};
use axum::{
    Json, Router,
    extract::{DefaultBodyLimit, Path, Query, State},
    http::{HeaderMap, HeaderValue, StatusCode},
    response::{IntoResponse, Response},
    routing::{get, patch, post},
};
use chrono::{NaiveDateTime, Utc};
use serde::Deserialize;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use sqlx::PgConnection;
use std::{path::PathBuf, sync::Arc};
use tokio::sync::Semaphore;

const MIB: usize = 1024 * 1024;
const MISSING: Problem = Problem::Request(StatusCode::NOT_FOUND, 0, "drive_missing");
const CHANGED: Problem = Problem::Request(StatusCode::CONFLICT, 0, "drive_changed");
const TRASHED: Problem = Problem::Request(StatusCode::CONFLICT, 0, "drive_trashed");
const IN_USE: Problem = Problem::Request(StatusCode::CONFLICT, 0, "drive_in_use");
const CONFIRM: Problem = Problem::Request(StatusCode::CONFLICT, 0, "drive_confirm");
const PURGE_FAILED: Problem =
    Problem::Request(StatusCode::INTERNAL_SERVER_ERROR, 0, "drive_purge_retry");
const STORAGE: Problem =
    Problem::Request(StatusCode::INTERNAL_SERVER_ERROR, 0, "drive_storage_error");
const LARGE: Problem = Problem::Request(
    StatusCode::PAYLOAD_TOO_LARGE,
    4035,
    "The uploaded file exceeds the maximum configured file size",
);
const BUSY: Problem = Problem::Request(
    StatusCode::SERVICE_UNAVAILABLE,
    4037,
    "The image preview service is busy.",
);
const NO_PREVIEW: Problem = Problem::Request(
    StatusCode::UNPROCESSABLE_ENTITY,
    4038,
    "This attachment has no preview.",
);

pub(crate) async fn diagnose(
    root: PathBuf,
    probe: bool,
) -> std::result::Result<&'static str, &'static str> {
    let (_, remote) = object::Bucket::configure(root)?;
    let Some(remote) = remote else {
        return Ok("local");
    };
    if !probe {
        return Ok("S3 configured, network not probed");
    }
    tokio::time::timeout(std::time::Duration::from_secs(8), remote.stat(1))
        .await
        .map_err(|_| "S3 probe timed out")?
        .map_err(|_| "S3 HEAD failed. Check service and bucket access")?;
    Ok("S3 HEAD completed. No write performed")
}

pub(crate) async fn diagnose_storage_write(
    root: PathBuf,
) -> std::result::Result<&'static str, String> {
    let (_, remote) = object::Bucket::configure(root)?;
    let Some(remote) = remote else {
        return Ok("local");
    };
    remote.probe_write().await?;
    Ok("S3 exclusive write, readback and cleanup completed")
}

pub(crate) struct Store {
    remote: Option<Arc<object::Bucket>>,
    private_root: PathBuf,
    root: PathBuf,
    limit: usize,
    pub(crate) attachments: bool,
    backgrounds: bool,
    background_revision: background_revision::Revision,
    pub(crate) background_upload: bool,
    unsplash: Option<unsplash::Provider>,
    avatar_size: u32,
    gravatar: Option<gravatar::Provider>,
    image_slots: Arc<Semaphore>,
    image_waiters: Semaphore,
    upload_slots: Arc<Semaphore>,
    export_slots: Arc<Semaphore>,
    previews: images::Cache,
    roots: richtext::Roots,
    storage: personal_storage::Storage,
}

use crate::config::read as setting;

fn upload_limit(value: &str) -> Option<usize> {
    let s = value.trim().to_ascii_uppercase();
    let split = s.find(|c: char| !c.is_ascii_digit()).unwrap_or(s.len());
    let bytes = s[..split]
        .parse::<usize>()
        .ok()?
        .checked_mul(match s[split..].trim() {
            "" | "B" => 1,
            "K" | "KB" | "KIB" => 1024,
            "M" | "MB" | "MIB" => MIB,
            "G" | "GB" | "GIB" => 1024 * MIB,
            _ => return None,
        })?;
    Some(if bytes == 0 {
        30 * MIB
    } else if bytes < MIB {
        bytes
    } else {
        bytes / MIB * MIB
    })
}

impl Store {
    pub(crate) fn new(
        root: PathBuf,
        public: &str,
        secret: &str,
        providers: crate::Providers,
    ) -> std::result::Result<Self, &'static str> {
        let limit = upload_limit(&setting("FILES_MAXSIZE").unwrap_or_else(|| "30MB".into()))
            .ok_or("Invalid files.maxsize")?;
        let attachments = setting("SERVICE_ENABLETASKATTACHMENTS")
            .unwrap_or_else(|| "true".into())
            .parse()
            .map_err(|_| "Invalid service.enabletaskattachments")?;
        let backgrounds = setting("BACKGROUNDS_ENABLED")
            .unwrap_or_else(|| "true".into())
            .parse()
            .map_err(|_| "Invalid backgrounds.enabled")?;
        let background_upload = backgrounds
            && setting("BACKGROUNDS_PROVIDERS_UPLOAD_ENABLED")
                .unwrap_or_else(|| "true".into())
                .parse()
                .map_err(|_| "Invalid backgrounds.providers.upload.enabled")?;
        let avatar_size = setting("SERVICE_MAXAVATARSIZE")
            .unwrap_or_else(|| "1024".into())
            .parse::<u32>()
            .ok()
            .filter(|x| *x > 0)
            .ok_or("Invalid service.maxavatarsize")?
            .min(1024);
        let roots = richtext::Roots::new(public, setting("SERVICE_APIURL").as_deref())?;
        let private_root = root.clone();
        let (root, remote) = object::Bucket::configure(root)?;
        Ok(Self {
            root,
            private_root,
            remote,
            limit,
            attachments,
            backgrounds,
            background_revision: background_revision::Revision::new(secret)?,
            background_upload,
            unsplash: unsplash::Provider::configured(backgrounds, providers)?,
            avatar_size,
            gravatar: gravatar::Provider::configured()?,
            roots,
            storage: personal_storage::Storage::new(secret)?,
            image_slots: Arc::new(Semaphore::new(2)),
            image_waiters: Semaphore::new(8),
            upload_slots: Arc::new(Semaphore::new(8)),
            export_slots: Arc::new(Semaphore::new(2)),
            previews: images::Cache::default(),
        })
    }
    pub(crate) fn backgrounds_enabled(&self) -> bool {
        self.backgrounds
    }
    pub(crate) fn background_providers(&self) -> Vec<&'static str> {
        let mut providers = Vec::new();
        if self.background_upload {
            providers.push("upload")
        }
        if self.unsplash.is_some() {
            providers.push("unsplash")
        }
        providers
    }
    pub(crate) fn upload_bytes(&self) -> usize {
        self.limit
    }
    fn file_upload_limit(&self, mime: &str) -> usize {
        if mime.starts_with("image/") {
            self.limit
                .min(astering_conversations::camera::MAX_CAMERA_BYTES)
        } else {
            self.limit
        }
    }
    pub(crate) fn max_file_size(&self) -> String {
        if self.limit < MIB {
            format!("{}B", self.limit)
        } else {
            format!("{}MB", self.limit / MIB)
        }
    }
    pub(crate) fn routes(&self) -> Router<Application> {
        let single = DefaultBodyLimit::max(self.limit.saturating_add(MIB));
        let batch = DefaultBodyLimit::max(self.limit.saturating_mul(16).saturating_add(MIB));
        let mut routes = Router::new()
            .merge(personal_storage::routes())
            .merge(export::routes())
            .route(
                "/drive/files",
                get(list).post(upload::personal).layer(single),
            )
            .route("/drive/files/{file}", patch(change))
            .route("/drive/legacy-chat", get(references::legacy_chat))
            .route("/drive/files/{file}/usages", get(references::usages))
            .route("/avatar/{username}", get(avatar::get_avatar))
            .route(
                "/user/settings/avatar",
                axum::routing::put(avatar::upload).layer(single),
            )
            .route("/drive/files/{file}/download", get(download))
            .route("/drive/previews", get(images::batch::get_many))
            .route("/drive/files/{file}/preview", get(preview));
        if self.backgrounds {
            routes = routes.route(
                "/projects/{project}/background",
                get(background::download).delete(background::remove),
            );
        }
        if self.background_upload {
            routes = routes
                .route("/drive/files/{file}/cover", post(cover))
                .route(
                    "/projects/{project}/backgrounds/upload",
                    axum::routing::put(background::upload).layer(single),
                );
        }
        if self.unsplash.is_some() {
            routes = routes.merge(unsplash::routes());
        }
        if self.attachments {
            routes = routes
                .route("/drive/project-files", get(project_files::list))
                .route("/drive/project-files/attach", post(project_files::reuse))
                .route("/drive/files/{file}/attach", post(attachments::attach))
                .route(
                    "/tasks/{task}/attachments",
                    get(attachments::list).post(upload::task).layer(batch),
                )
                .route(
                    "/tasks/{task}/attachments/{attachment}",
                    get(attachments::download).delete(attachments::remove),
                )
                .route(
                    "/tasks/{task}/attachments/{attachment}/preview",
                    get(attachments::preview),
                );
        }
        routes
    }
}

#[derive(sqlx::FromRow, Clone, PartialEq)]
struct File {
    id: i64,
    name: String,
    mime: String,
    size: i64,
    created: Option<NaiveDateTime>,
}
impl File {
    fn json(&self) -> Value {
        json!({"id":self.id,"name":self.name,"mime":self.mime,"size":self.size,"created":stamp(self.created)})
    }
    fn check(&self, app: &Application) -> Result<()> {
        if self.size < 0 || self.size as usize > app.0.drive.limit {
            return Err(LARGE);
        }
        Ok(())
    }
}

#[derive(sqlx::FromRow)]
struct Personal {
    #[sqlx(flatten)]
    file: File,
    category: String,
    pinned: bool,
    origin_kind: String,
    temporary: bool,
    trashed_at: Option<NaiveDateTime>,
    purging: bool,
    revision: i64,
}

impl Personal {
    fn json(&self) -> Value {
        json!({"file_id":self.file.id,"category":self.category,"pinned":self.pinned,"trashed_at":stamp(self.trashed_at),
            "temporary":self.temporary,"origin_kind":self.origin_kind,
            "purging":self.purging,"revision":self.revision,"file":self.file.json()})
    }
    fn available(&self) -> Result<()> {
        if self.trashed_at.is_some() || self.purging {
            return Err(TRASHED);
        }
        Ok(())
    }
}

const FILES: &str = "SELECT f.id,f.name,COALESCE(f.mime,'') mime,f.size,f.created,
    COALESCE(d.category,'') category,d.pinned,d.revision,d.purging,d.origin_kind,d.origin_target,d.temporary,
    CASE WHEN d.trashed_at>TIMESTAMP '1971-01-01' THEN d.trashed_at END AS trashed_at
    FROM drive_files d JOIN files f ON f.id=d.file_id WHERE d.owner_id=$1";

async fn owned(db: &mut PgConnection, uid: i64, id: i64, lock: bool) -> Result<Personal> {
    const SELECT_ONE: &str = const_str::concat!(FILES, " AND d.file_id=$2");
    sqlx::query_as(if lock {
        const_str::concat!(SELECT_ONE, " FOR UPDATE OF d,f")
    } else {
        SELECT_ONE
    })
    .bind(uid)
    .bind(id)
    .fetch_optional(db)
    .await?
    .ok_or(MISSING)
}

async fn lookup(app: &Application, actor: &AccountActor, id: i64) -> Result<Personal> {
    let mut tx = actor.begin(app).await?;
    let item = owned(&mut tx, actor.id(), id, false).await?;
    tx.commit().await?;
    Ok(item)
}

async fn bump(db: &mut PgConnection, uid: i64, id: i64, revision: i64) -> Result<Personal> {
    if revision < 1 {
        return Err(Problem::invalid());
    }
    let mut item = owned(db, uid, id, true).await?;
    if item.revision != revision {
        return Err(CHANGED);
    }
    item.revision=sqlx::query_scalar("UPDATE drive_files SET revision=revision+1 WHERE file_id=$1 AND owner_id=$2 RETURNING revision")
        .bind(id).bind(uid).fetch_one(db).await?;
    Ok(item)
}

#[derive(Default)]
struct Filters {
    file_id: Option<i64>,
    page: Option<i64>,
    search: String,
    category: String,
    trash: bool,
    pinned: bool,
    images: bool,
    file_type: String,
    origin: String,
    temporary: bool,
    orphan: bool,
    include_legacy: bool,
}

impl Filters {
    fn parse(query: Option<&str>) -> Result<Self> {
        fn number(v: &str) -> Result<Option<i64>> {
            if v.is_empty() {
                return Ok(None);
            }
            v.parse::<i64>()
                .ok()
                .filter(|n| *n > 0)
                .map(Some)
                .ok_or_else(Problem::invalid)
        }
        // The v2 query parser uses Go's ParseBool forms and ignores empty values.
        fn toggle(v: &str) -> Result<bool> {
            match v {
                "true" | "1" | "TRUE" | "True" | "t" | "T" => Ok(true),
                "false" | "0" | "FALSE" | "False" | "f" | "F" | "" => Ok(false),
                _ => Err(Problem::invalid()),
            }
        }
        let mut f = Self::default();
        for (k, v) in url::form_urlencoded::parse(query.unwrap_or_default().as_bytes()) {
            match k.as_ref() {
                "page" => f.page = number(&v)?,
                "file_id" => f.file_id = number(&v)?,
                "pinned" => f.pinned = toggle(&v)?,
                "trash" => f.trash = toggle(&v)?,
                "images" => f.images = toggle(&v)?,
                "file_type" => f.file_type = library::file_type(&v)?,
                "origin" => f.origin = library::origin(&v)?,
                "temporary" => f.temporary = toggle(&v)?,
                "orphan" => f.orphan = toggle(&v)?,
                "include_legacy" => f.include_legacy = toggle(&v)?,
                "search" => f.search = v.into_owned(),
                "category" => f.category = v.into_owned(),
                _ => {}
            }
        }
        if f.search.chars().count() > 255
            || f.category.chars().count() > 120
            || f.search.contains('\0')
            || f.category.contains('\0')
        {
            return Err(Problem::invalid());
        }
        Ok(f)
    }
}

const CATEGORY_INDEX: &str = "x-astering-drive-index";

// Old clients always receive the full list. For a large private index, let
// an opted-in client reuse a single, identical snapshot across pages. Include
// the owner and lengths so neither ambiguous boundaries nor other owners match.
fn index_version(owner: i64, names: &[String]) -> String {
    let mut digest = Sha256::new();
    digest.update(owner.to_be_bytes());
    for name in names {
        digest.update((name.len() as u64).to_be_bytes());
        digest.update(name.as_bytes());
    }
    hex::encode(digest.finalize())
}

async fn list(
    State(app): State<Application>,
    actor: AccountActor,
    axum::extract::RawQuery(query): axum::extract::RawQuery,
    headers: HeaderMap,
) -> Result<Response> {
    let filter = Filters::parse(query.as_deref())?;
    let offset = (filter.page.unwrap_or(1) - 1)
        .checked_mul(60)
        .ok_or_else(Problem::invalid)?;
    // Slow legacy scans never hold database locks. Ordinary list, picker and
    // preview requests do not open the encrypted conversation directory.
    let recovered = if filter.orphan {
        let AccountActor::Human(human) = &actor else {
            return Err(Problem::denied());
        };
        let links = references::linked_chats(&app, human).await?;
        actor.begin(&app).await?.commit().await?;
        links
    } else {
        Vec::new()
    };
    let mut tx = app.0.pool.begin().await?;
    sqlx::query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY")
        .execute(&mut *tx)
        .await?;
    if let AccountActor::Key(key) = &actor {
        key.revalidate(&mut tx, false).await?;
    }
    // .81 clients pass LIKE patterns, including escaped '%' and '_' characters.
    // Always bind the pattern as data inside this owner's filtered result.
    // Image pickers depend on the stored media type. Only the broader
    // file_type browsing filter may infer a category from a filename.
    // Every page needs the owner's full byte total and category directory.
    // Compute visibility in that join. A second join with many optional filters
    // invites a generic plan that probes files once per library entry.
    let (keys, total, categories, bytes) = sqlx::query_as::<_, (Vec<i64>, i64, Vec<String>, i64)>(
        const_str::concat!("WITH inventory AS (
            SELECT d.file_id,d.pinned,d.category,f.size,
                ($2::bigint IS NULL OR d.file_id=$2)
                AND CASE WHEN $3 THEN d.trashed_at>TIMESTAMP '1971-01-01'
                         ELSE d.trashed_at IS NULL OR d.trashed_at<TIMESTAMP '1971-01-01' END
                AND ($4='' OR lower(f.name) LIKE ('%' || $4 || '%'))
                AND ($5='' OR d.category=$5) AND (NOT $6 OR d.pinned)
                AND (NOT $7 OR f.mime LIKE 'image/%')
                AND ($9='' OR astering_drive_kind(f.mime,f.name)=$9)
                AND ($13='' OR d.origin_kind=$13)
                AND (NOT $10 OR d.temporary)
                AND (NOT $11 OR (NOT d.purging AND NOT EXISTS(SELECT FROM (",
                    references::HOLDERS, ") h WHERE h.file_id=d.file_id)
                    AND d.file_id NOT IN (SELECT id FROM unnest($12::bigint[]) AS recovered(id)
                                            WHERE id IS NOT NULL))) AS visible
            FROM drive_files d JOIN files f ON f.id=d.file_id WHERE d.owner_id=$1),
         grouped AS (
            SELECT category,count(*) FILTER (WHERE visible) AS hits,SUM(size) AS bytes
              FROM inventory GROUP BY category),
         totals AS (
            SELECT COALESCE(SUM(hits),0)::bigint AS hits,
                   COALESCE(array_agg(category ORDER BY category) FILTER (WHERE category<>''),'{}') AS names,
                   COALESCE(SUM(bytes),0)::bigint AS bytes FROM grouped)
         SELECT CASE WHEN hits <= $8 THEN '{}'::bigint[]
                     WHEN hits - $8 < $8 THEN ARRAY(
                         SELECT file_id FROM (
                             SELECT file_id,pinned FROM inventory WHERE visible
                             ORDER BY pinned,file_id LIMIT (hits - $8)
                         ) AS tail ORDER BY pinned DESC,file_id DESC LIMIT 60)
                     ELSE ARRAY(SELECT file_id FROM inventory WHERE visible
                                ORDER BY pinned DESC,file_id DESC LIMIT 60 OFFSET $8)
                END, hits, names, bytes FROM totals"),
    )
    .bind(actor.id())
    .bind(filter.file_id)
    .bind(filter.trash)
    .bind(filter.search.to_lowercase())
    .bind(filter.category)
    .bind(filter.pinned)
    .bind(filter.images)
    .bind(offset)
    .bind(filter.file_type)
    .bind(filter.temporary)
    .bind(filter.orphan)
    .bind(recovered)
    .bind(filter.origin)
    .fetch_one(&mut *tx)
    .await?;
    let items = library::page(&mut tx, &actor, keys).await?;
    tx.commit().await?;
    let mut names = categories.as_slice();
    let mut index = None;
    if names.len() > 96
        && let Some(known) = headers.get(CATEGORY_INDEX)
    {
        let version = index_version(actor.id(), names);
        if known.as_bytes() == version.as_bytes() {
            names = &[];
            index = Some(HeaderValue::from_static("unchanged"));
        } else {
            index = HeaderValue::from_str(&version).ok();
        }
    }
    let mut body = json!({"files":items,"total":total,"bytes":bytes,"categories":names});
    // Keep an unreadable private archive from blocking normal Drive access.
    // Service keys and project shares do not learn whether an archive exists.
    if filter.include_legacy
        && let AccountActor::Human(human) = &actor
    {
        let owner =
            astering_conversations::Owner::new(human.id()).map_err(|_| Problem::denied())?;
        if let Ok(count) = app.0.conversations.legacy_chat_count(owner).await {
            body["legacy_chat_count"] = json!(count);
        }
    }
    let mut result = app.envelope("DriveListBodyBody", body).into_response();
    if let Some(version) = index {
        result.headers_mut().insert(CATEGORY_INDEX, version);
    }
    result.headers_mut().insert(
        images::batch::ADVERTISEMENT,
        HeaderValue::from(images::batch::BATCH),
    );
    Ok(result)
}

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
enum Action {
    Edit,
    Trash,
    Restore,
    Purge,
}

use crate::object::empty_if_null;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Change {
    #[serde(rename = "$schema")]
    _schema: Option<serde::de::IgnoredAny>,
    revision: i64,
    action: Action,
    #[serde(default, deserialize_with = "empty_if_null")]
    name: String,
    #[serde(default, deserialize_with = "empty_if_null")]
    category: String,
    #[serde(default, deserialize_with = "empty_if_null")]
    pinned: bool,
    temporary: Option<bool>,
    #[serde(default, deserialize_with = "empty_if_null")]
    confirm: bool,
    #[serde(default, deserialize_with = "empty_if_null")]
    confirm_name: String,
}

async fn change(
    State(app): State<Application>,
    actor: Actor,
    Path(id): Path<i64>,
    NamedJson(form): NamedJson<Change>,
) -> Result<Json<Value>> {
    if form.revision < 1 || form.name.chars().count() > 255 || form.category.chars().count() > 120 {
        return Err(Problem::invalid());
    }
    let (item, _) = apply_change(&app, &actor, id, form, false).await?;
    Ok(app.envelope("DriveFile", item.json()))
}

// Both UI entry points require an unused file. An old client's explicit
// confirmation cannot override a live reference.
async fn apply_change(
    app: &Application,
    actor: &Actor,
    id: i64,
    form: Change,
    cleanup: bool,
) -> Result<(Personal, Option<blob::Removal>)> {
    if matches!(form.action, Action::Trash) {
        let item = lookup(app, &AccountActor::from(actor), id).await?;
        if item.revision != form.revision || item.trashed_at.is_some() {
            return Err(CHANGED);
        }
        if references::linked_chats(app, actor)
            .await?
            .binary_search(&id)
            .is_ok()
        {
            // Repair any missing pin so that details can show where to go.
            if references::check_chats(app, actor, id).await? {
                return Err(IN_USE);
            }
        }
    }
    let purge = if matches!(form.action, Action::Purge) {
        let item = lookup(app, &AccountActor::from(actor), id).await?;
        if item.revision != form.revision {
            return Err(CHANGED);
        }
        if !form.confirm || item.trashed_at.is_none() || item.file.name != form.confirm_name {
            return Err(CONFIRM);
        }
        Some(Purge::check(app, actor, id).await?)
    } else {
        None
    };
    let mut tx = app.0.auth.begin_authorized(&actor.0).await?;
    let mut item = bump(&mut tx, actor.id(), id, form.revision).await?;
    let retry = item.purging;
    if item.purging && !matches!(form.action, Action::Purge) {
        return Err(TRASHED);
    }
    match form.action {
        Action::Edit => {
            item.available()?;
            let name = form.name.trim();
            if !blob::valid_name(name)
                || form.category.chars().count() > 120
                || form.category.contains('\0')
            {
                return Err(CONFIRM);
            }
            item.category = form.category.trim().into();
            item.pinned = form.pinned;
            item.temporary = form.temporary.unwrap_or(item.temporary);
            item.file.name = name.into();
            sqlx::query("UPDATE files SET name=$2 WHERE id=$1")
                .bind(id)
                .bind(name)
                .execute(&mut *tx)
                .await?;
        }
        Action::Trash => {
            if cleanup
                && (item.file.name != form.confirm_name
                    || item.trashed_at.is_some()
                    || form.confirm)
            {
                return Err(CHANGED);
            }
            if references::used(&mut tx, id).await? {
                return Err(IN_USE);
            }
            item.trashed_at = Some(Utc::now().naive_utc())
        }
        Action::Restore => item.trashed_at = None,
        Action::Purge => {
            if item.trashed_at.is_none() || !form.confirm || form.confirm_name != item.file.name {
                return Err(CONFIRM);
            }
            if references::used(&mut tx, id).await? {
                return Err(IN_USE);
            }
            item.purging = true;
        }
    }
    sqlx::query(
        "UPDATE drive_files SET category=$2,pinned=$3,trashed_at=$4,purging=$5,temporary=$6 WHERE file_id=$1",
    )
    .bind(id)
    .bind(&item.category)
    .bind(item.pinned)
    .bind(item.trashed_at)
    .bind(item.purging)
    .bind(item.temporary)
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    let freed = if let Some(purge) = purge {
        Some(purge.finish(retry).await.map_err(|_| PURGE_FAILED)?)
    } else {
        None
    };
    Ok((item, freed))
}

async fn download(
    State(app): State<Application>,
    actor: AccountActor,
    Path(id): Path<i64>,
    headers: HeaderMap,
) -> Result<Response> {
    let item = lookup(&app, &actor, id).await?;
    if item.purging {
        return Err(TRASHED);
    }
    blob::download(&app.0.drive, item.file, headers).await
}

#[derive(Deserialize)]
struct Preview {
    size: Option<String>,
}

async fn preview(
    State(app): State<Application>,
    actor: AccountActor,
    Path(id): Path<i64>,
    headers: HeaderMap,
    Query(q): Query<Preview>,
) -> Result<Response> {
    let width = match q.size.as_deref().unwrap_or("sm") {
        "sm" => 100,
        "md" => 200,
        "lg" => 400,
        "xl" => 800,
        _ => return Err(Problem::invalid()),
    };
    let item = lookup(&app, &actor, id).await?;
    if item.purging {
        return Err(TRASHED);
    }
    images::preview(&app.0.drive, item.file, width, headers).await
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Cover {
    #[serde(rename = "$schema")]
    _schema: Option<serde::de::IgnoredAny>,
    revision: i64,
    project_id: ProjectId,
}

async fn cover(
    State(app): State<Application>,
    actor: AccountActor,
    Path(id): Path<i64>,
    headers: HeaderMap,
    NamedJson(body): NamedJson<Cover>,
) -> Result<Response> {
    let p = body.project_id;
    if body.revision < 1 || p.0 < 1 {
        return Err(Problem::invalid());
    }
    let item = lookup(&app, &actor, id).await?;
    if item.revision != body.revision {
        return Err(CHANGED);
    }
    item.available()?;
    item.file.check(&app)?;
    images::validate(&app.0.drive, &item.file).await?;
    let mut tx = app.write(&actor, p).await?;
    app.0.drive.check_background(&mut tx, p, &headers).await?;
    let item = bump(&mut tx, actor.id(), id, body.revision).await?;
    item.available()?;
    let released = background::set(&mut tx, p, id, "").await?;
    actor.revalidate(&mut tx).await?;
    tx.commit().await?;
    reap_attachments(&app, &released).await;
    crate::projects::background_response(&app, &actor, p).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn image_uploads_observe_the_instance_limit_and_thirty_mib_ceiling() {
        let root = tempfile::tempdir().unwrap();
        let mut store = Store::new(
            root.path().to_owned(),
            "https://test.example/",
            "synthetic-64-character-application-secret-which-has-no-external-purpose",
            Default::default(),
        )
        .unwrap();
        store.limit = upload_limit("40MB").unwrap();
        assert_eq!(store.file_upload_limit("image/heic"), 30 * MIB);
        assert_eq!(store.file_upload_limit("image/jpeg"), 30 * MIB);
        assert_eq!(store.file_upload_limit("application/zip"), 40 * MIB);
        store.limit = upload_limit("512KB").unwrap();
        assert_eq!(store.file_upload_limit("image/heic"), 512 * 1024);
        assert_eq!(store.file_upload_limit("application/zip"), 512 * 1024);
        assert_eq!(store.max_file_size(), "524288B");
    }
}
