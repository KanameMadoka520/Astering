//! Stream the form once. Only complete, durable originals enter the transaction.
//! No DB connection or project lock is held while a client sends multipart data.
use super::attachments::AttachmentPath;
use super::*;
use crate::access::TaskEvent;
use crate::access::{SharedActor, Subject};
use crate::mutations::begin_task;
use axum::extract::{
    Multipart,
    multipart::{Field, MultipartError},
};

fn multipart(e: MultipartError) -> Problem {
    if e.status() == StatusCode::PAYLOAD_TOO_LARGE {
        LARGE
    } else {
        Problem::invalid()
    }
}

pub(super) struct Staged {
    pub(super) file: File,
    pub(super) pending: blob::Pending,
}

// Set at original creation, in the same transaction. Mounting the same bytes
// in another task, a conversation, or a space must never rewrite this value.
pub(super) enum Origin {
    Drive,
    Temporary,
    Task(TaskId),
    Project(ProjectId),
    Avatar,
    Compass,
    Chat,
    Wellness,
    Import,
    Copy,
}

impl Origin {
    fn fields(self) -> (&'static str, Option<i64>) {
        match self {
            Self::Drive => ("drive", None),
            Self::Temporary => ("temporary", None),
            Self::Task(task) => ("task", Some(task.0)),
            Self::Project(project) => ("project", Some(project.0)),
            Self::Avatar => ("avatar", None),
            Self::Compass => ("compass", None),
            Self::Chat => ("chat", None),
            Self::Wellness => ("wellness", None),
            Self::Import => ("import", None),
            Self::Copy => ("copy", None),
        }
    }
}

impl Staged {
    pub(super) async fn save(&self, db: &mut PgConnection, uid: i64, origin: Origin) -> Result<()> {
        store_metadata(db, uid, &self.file, origin).await
    }
}
pub(super) async fn store_metadata(
    db: &mut PgConnection,
    uid: i64,
    file: &File,
    origin: Origin,
) -> Result<()> {
    let (kind, target) = origin.fields();
    // .81 gives a guest upload a negative creator ID and a task reference,
    // never a personal Drive row belonging to a similarly numbered person.
    sqlx::query("WITH original AS (
            INSERT INTO files(id,name,mime,size,created,created_by_id) VALUES($1,$2,$3,$4,$5,$6) RETURNING id)
            INSERT INTO drive_files(file_id,owner_id,category,pinned,revision,purging,origin_kind,origin_target,temporary)
            SELECT id,$6,'',false,1,false,$7,$8,$7='temporary' FROM original WHERE $6>0")
            .bind(file.id).bind(&file.name).bind(&file.mime).bind(file.size)
            .bind(file.created).bind(uid).bind(kind).bind(target).execute(db).await?;
    Ok(())
}

async fn stage(app: &Application, mut field: Field<'_>) -> Result<Staged> {
    let name = field.file_name().unwrap_or("").trim().to_string();
    if !blob::valid_name(&name) {
        return Err(Problem::invalid());
    }
    let id = sqlx::query_scalar("SELECT nextval(pg_get_serial_sequence('files','id'))")
        .fetch_one(&app.0.pool)
        .await?;
    let mut pending = blob::Pending::create(&app.0.drive, id).await?;
    let mut size = 0usize;
    let mut limit = app.0.drive.limit;
    let mut header = Vec::with_capacity(blob::MIME_PREFIX);
    while let Some(chunk) = field.chunk().await.map_err(multipart)? {
        size = size.checked_add(chunk.len()).ok_or(LARGE)?;
        if header.len() < blob::MIME_PREFIX {
            header.extend_from_slice(&chunk[..(blob::MIME_PREFIX - header.len()).min(chunk.len())]);
            if header.len() == blob::MIME_PREFIX {
                limit = app.0.drive.file_upload_limit(blob::mime(&header));
            }
        }
        if size > limit {
            continue;
        }
        pending.write(&chunk).await?;
    }
    let mime = blob::mime(&header);
    if size > app.0.drive.file_upload_limit(mime) {
        return Err(LARGE);
    }
    pending.sync().await?;
    let file = File {
        id,
        name,
        mime: mime.into(),
        size: size as i64,
        created: Some(Utc::now().naive_utc()),
    };
    Ok(Staged { file, pending })
}

async fn single(app: &Application, mut form: Multipart, name: &str) -> Result<Staged> {
    let field = form
        .next_field()
        .await
        .map_err(multipart)?
        .ok_or_else(Problem::invalid)?;
    if field.name() != Some(name) {
        return Err(Problem::invalid());
    }
    let item = stage(app, field).await?;
    if form.next_field().await.map_err(multipart)?.is_some() {
        return Err(Problem::invalid());
    }
    Ok(item)
}

pub(super) async fn personal(
    State(app): State<Application>,
    actor: AccountActor,
    headers: HeaderMap,
    form: Multipart,
) -> Result<Json<Value>> {
    // Both destinations are private. This optional client hint can neither
    // name a task nor confer visibility in a particular space.
    let origin = match headers
        .get("x-astering-drive-destination")
        .map(HeaderValue::as_bytes)
    {
        Some(b"temporary") => Origin::Temporary,
        Some(b"compass") => Origin::Compass,
        Some(b"drive") | None => Origin::Drive,
        _ => return Err(Problem::invalid()),
    };
    let _slot = app.0.drive.upload_slots.try_acquire().map_err(|_| BUSY)?;
    let mut item = single(&app, form, "file").await?;
    item.pending.publish(&app.0.drive).await?;
    let mut tx = actor.begin(&app).await?;
    item.save(&mut tx, actor.id(), origin).await?;
    let result = owned(&mut tx, actor.id(), item.file.id, false).await?;
    actor.revalidate(&mut tx).await?;
    blob::commit_files(tx, || item.pending.commit()).await?;
    Ok(app.envelope("DriveFile", result.json()))
}

pub(super) async fn task(
    State(app): State<Application>,
    actor: SharedActor,
    AttachmentPath(id): AttachmentPath<TaskId>,
    legacy: Option<axum::Extension<crate::legacy::TaskAttachment>>,
    form: std::result::Result<Multipart, axum::extract::multipart::MultipartRejection>,
) -> Result<(StatusCode, Json<Value>)> {
    let legacy = legacy.is_some();
    let mut form = form.map_err(|_| {
        if legacy {
            Problem::Request(StatusCode::BAD_REQUEST, 0, "No multipart form provided")
        } else {
            Problem::invalid()
        }
    })?;
    let _slot = app.0.drive.upload_slots.try_acquire().map_err(|_| BUSY)?;
    let (tx, destination) = begin_task(&app, &actor, id, None).await?;
    tx.commit().await?;
    let mut staged = Vec::new();
    let mut errors = Vec::new();
    let mut fields = 0;
    while let Some(field) = form.next_field().await.map_err(multipart)? {
        fields += 1;
        if fields > 256 {
            return Err(Problem::invalid());
        }
        // Go's multipart form only places named file parts in File["files"].
        // Still count every field, including ignored ones, against the limit.
        if field.name() != Some("files") || field.file_name().is_none_or(str::is_empty) {
            continue;
        }
        match stage(&app,field).await{
            Ok(item)=>staged.push(item),
            Err(Problem::Request(StatusCode::PAYLOAD_TOO_LARGE,..))=>errors.push(
                json!({"code":4012,"message":"The task attachment exceeds the configured file size."})),
            Err(Problem::Request(StatusCode::UNPROCESSABLE_ENTITY,..))=>
                errors.push(json!({"message":"Invalid upload."})),
            Err(failure)=>return Err(failure)
        }
    }
    if !legacy && staged.is_empty() && errors.is_empty() {
        return Err(Problem::invalid());
    }
    for item in &mut staged {
        item.pending.publish(&app.0.drive).await?;
    }
    // A task can move while we stream the multipart body. Write access to
    // both projects does not authorize publishing to a different audience.
    let (mut tx, _) = begin_task(&app, &actor, id, Some(destination)).await?;
    let mut results = Vec::new();
    for item in &staged {
        item.save(&mut tx, actor.id(), Origin::Task(id)).await?;
        results.push(attachments::insert(&mut tx, actor.id(), id, item.file.id).await?);
    }
    if staged.is_empty() {
        tx.commit().await?;
    } else {
        crate::mutations::sync_task_activity(&mut tx, id).await?;
        blob::commit_files(tx, || {
            for item in &mut staged {
                item.pending.commit();
            }
        })
        .await?;
    }
    for attachment in results.iter().filter_map(|item| item["id"].as_i64()) {
        app.audit(
            &actor,
            TaskEvent::Attached {
                task: id.0,
                attachment,
            },
        );
    }
    let errors = (!errors.is_empty()).then_some(errors);
    Ok((
        if legacy {
            StatusCode::OK
        } else {
            StatusCode::CREATED
        },
        app.envelope(
            "AttachmentUploadResult",
            json!({"success":results,"errors":errors}),
        ),
    ))
}

pub(super) async fn picture(
    app: &Application,
    form: Multipart,
    headers: &HeaderMap,
    usage: images::Use,
) -> Result<(Staged, String)> {
    let _slot = app.0.drive.upload_slots.try_acquire().map_err(|_| BUSY)?;
    let preserve = match headers.get("x-vikunja-image-mode").map(|v| v.as_bytes()) {
        None | Some(b"") => false,
        Some(b"webp" | b"original") => true,
        _ => return Err(Problem::invalid()),
    };
    let mut item = single(
        app,
        form,
        match usage {
            images::Use::Avatar => "avatar",
            images::Use::Background => "background",
        },
    )
    .await?;
    let (replacement, hash) = images::prepare(&app.0.drive, &item.file, preserve, usage).await?;
    if let Some(data) = replacement {
        let mime = blob::mime(&data);
        if data.len() > app.0.drive.file_upload_limit(mime) {
            return Err(LARGE);
        }
        item.pending.replace(&data).await?;
        item.file.size = data.len() as i64;
        item.file.mime = mime.into();
    }
    if matches!(usage, images::Use::Avatar) {
        item.file.name = avatar_filename(&item.file.mime)?;
    }
    item.pending.publish(&app.0.drive).await?;
    Ok((item, hash))
}

pub(super) fn avatar_filename(mime: &str) -> Result<String> {
    let ext = match mime {
        "image/heic" | "image/heif" => "heic",
        "image/jpeg" => "jpg",
        "image/png" => "png",
        "image/webp" => "webp",
        "image/bmp" => "bmp",
        "image/tiff" => "tiff",
        "image/gif" => "gif",
        _ => return Err(Problem::invalid()),
    };
    Ok(format!("avatar.{ext}"))
}
