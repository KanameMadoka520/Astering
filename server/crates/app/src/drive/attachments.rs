//! Access granted by a task never grants Drive access, including when both
//! paths point to the same numeric original.
use super::*;
use crate::access::SharedActor;
use crate::access::TaskEvent;
use crate::object::NamedJson;
use crate::{mutations::begin_task, tasks};
use axum::{
    extract::{FromRequestParts, RawQuery},
    http::request::Parts,
};
use sqlx::Row;

const MISSING_ATTACHMENT: Problem = Problem::Request(
    StatusCode::NOT_FOUND,
    4011,
    "This attachment does not exist.",
);

// v2 handles malformed IDs as validation errors, including multipart uploads.
pub(super) struct AttachmentPath<T>(pub(super) T);

impl<S: Send + Sync, T: serde::de::DeserializeOwned + Send> FromRequestParts<S>
    for AttachmentPath<T>
{
    type Rejection = Problem;

    async fn from_request_parts(parts: &mut Parts, state: &S) -> Result<Self> {
        let Path(value) = Path::<T>::from_request_parts(parts, state)
            .await
            .map_err(|_| Problem::invalid())?;
        Ok(Self(value))
    }
}

const SELECT:&str="SELECT a.id AS attachment_id,a.task_id,a.created AS attached,
    COALESCE(u.id,-s.id) AS user_id,COALESCE(u.username,'link-share-'||s.id) username,
    CASE WHEN s.id IS NULL THEN COALESCE(u.name,'') WHEN COALESCE(s.name,'')='' THEN 'Link Share' ELSE s.name||' (Link Share)' END AS full_name,
    COALESCE(u.created,s.created) AS user_created,COALESCE(u.updated,s.updated) AS user_updated,
    f.id,f.name,COALESCE(f.mime,'') AS mime,f.size,f.created
    FROM task_attachments a JOIN files f ON f.id=a.file_id LEFT JOIN users u ON u.id=a.created_by_id
    LEFT JOIN link_shares s ON a.created_by_id<0 AND s.id=-a.created_by_id
        AND s.project_id=(SELECT t.project_id FROM tasks t WHERE t.id=$1)
    WHERE a.task_id=$1";

#[derive(sqlx::FromRow)]
struct Attachment {
    attachment_id: i64,
    task_id: i64,
    attached: Option<NaiveDateTime>,
    user_id: Option<i64>,
    username: Option<String>,
    full_name: String,
    user_created: Option<NaiveDateTime>,
    user_updated: Option<NaiveDateTime>,
    #[sqlx(flatten)]
    file: File,
}

impl Attachment {
    fn json(self) -> Value {
        let user = self.user_id.map(|id| {
            json!({"id":id,"username":self.username,"name":self.full_name,
            "created":stamp(self.user_created),"updated":stamp(self.user_updated)})
        });
        json!({"id":self.attachment_id,"task_id":self.task_id,"created":stamp(self.attached),"file":self.file.json(),"created_by":user})
    }
}

pub(super) async fn insert(
    db: &mut PgConnection,
    uid: i64,
    task: TaskId,
    id: i64,
) -> Result<Value> {
    let (row, inserted) = link(db, uid, task, id).await?;
    // Uploads and replicas reserve new file IDs, never a pre-existing link.
    if !inserted {
        return Err(Problem::conflict());
    }
    Ok(row)
}

pub(super) async fn link(
    db: &mut PgConnection,
    uid: i64,
    task: TaskId,
    id: i64,
) -> Result<(Value, bool)> {
    // Callers hold the task row lock. Reattaching an original is idempotent.
    let inserted=sqlx::query("INSERT INTO task_attachments(task_id,file_id,created_by_id,created)
        SELECT $1,$2,$3,$4 WHERE NOT EXISTS(SELECT FROM task_attachments WHERE task_id=$1 AND file_id=$2)")
        .bind(task).bind(id).bind(uid).bind(Utc::now().naive_utc()).execute(&mut *db).await?;
    Ok((
        sqlx::query_as::<_, Attachment>(const_str::concat!(
            SELECT,
            " AND a.file_id=$2 ORDER BY a.id LIMIT 1"
        ))
        .bind(task)
        .bind(id)
        .fetch_one(db)
        .await?
        .json(),
        inserted.rows_affected() == 1,
    ))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Attach {
    #[serde(rename = "$schema")]
    _schema: Option<serde::de::IgnoredAny>,
    revision: i64,
    task_id: TaskId,
}

pub(super) async fn attach(
    State(app): State<Application>,
    actor: AccountActor,
    Path(id): Path<i64>,
    NamedJson(body): NamedJson<Attach>,
) -> Result<Json<Value>> {
    if body.revision < 1 || body.task_id.0 < 1 {
        return Err(Problem::invalid());
    }
    let (mut tx, _) = begin_task(&app, &actor, body.task_id, None).await?;
    let item = bump(&mut tx, actor.id(), id, body.revision).await?;
    item.available()?;
    item.file.check(&app)?;
    let (value, inserted) = link(&mut tx, actor.id(), body.task_id, id).await?;
    if inserted {
        crate::mutations::sync_task_activity(&mut tx, body.task_id).await?;
    }
    actor.revalidate(&mut tx).await?;
    tx.commit().await?;
    if inserted && let Some(attachment) = value["id"].as_i64() {
        app.audit(
            &actor,
            TaskEvent::Attached {
                task: body.task_id.0,
                attachment,
            },
        );
    }
    Ok(app.envelope("TaskAttachment", value))
}

pub(super) async fn list(
    State(app): State<Application>,
    actor: SharedActor,
    AttachmentPath(task): AttachmentPath<TaskId>,
    RawQuery(q): RawQuery,
) -> Result<Json<Value>> {
    let page = Page::parse(q.as_deref(), app.0.page_max)?;
    let (mut tx, scope) = app.snapshot(&actor).await?;
    scope.permission(tasks::project_id(&mut tx, task).await?)?;
    let total = sqlx::query_scalar("SELECT COUNT(*) FROM task_attachments WHERE task_id=$1")
        .bind(task)
        .fetch_one(&mut *tx)
        .await?;
    let rows = sqlx::query_as::<_, Attachment>(const_str::concat!(
        SELECT,
        " ORDER BY a.id LIMIT $2 OFFSET $3"
    ))
    .bind(task)
    .bind(page.size)
    .bind(page.offset)
    .fetch_all(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(page.response(
        &app,
        "PaginatedTaskAttachment",
        rows.into_iter().map(Attachment::json).collect(),
        total,
    ))
}

async fn attached(db: &mut PgConnection, task: TaskId, id: i64) -> Result<File> {
    let file=sqlx::query_as::<_,File>("SELECT f.id,f.name,COALESCE(f.mime,'') AS mime,f.size,f.created
        FROM task_attachments a JOIN files f ON f.id=a.file_id LEFT JOIN drive_files d ON d.file_id=f.id
        WHERE a.task_id=$1 AND a.id=$2 AND NOT COALESCE(d.purging,false)")
        .bind(task).bind(id).fetch_optional(db).await?.ok_or(MISSING_ATTACHMENT)?;
    Ok(file)
}

// Called only after begin_task has locked the destination task. A drive ID or
// an attachment in another project cannot be used as an image for this task.
pub(crate) async fn validate_cover(
    app: &Application,
    db: &mut PgConnection,
    task: TaskId,
    id: i64,
) -> Result<()> {
    let source = attached(db, task, id).await?;
    images::validate(&app.0.drive, &source).await
}

async fn authorized(app: &Application, actor: &SharedActor, task: TaskId, id: i64) -> Result<File> {
    let (mut tx, scope) = app.snapshot(actor).await?;
    scope.permission(tasks::project_id(&mut tx, task).await?)?;
    let file = attached(&mut tx, task, id).await?;
    tx.commit().await?;
    Ok(file)
}

pub(super) async fn download(
    State(app): State<Application>,
    actor: SharedActor,
    AttachmentPath((task, id)): AttachmentPath<(TaskId, i64)>,
    legacy: Option<axum::Extension<crate::legacy::TaskAttachment>>,
    RawQuery(q): RawQuery,
    headers: HeaderMap,
) -> Result<Response> {
    // v1 authorizes previews under the download grant. Never treat a bad
    // preview_size as a request for the original, even when it is empty.
    if legacy.is_some()
        && let Some(width) = preview_width(q.as_deref(), "preview_size")?
    {
        let file = authorized(&app, &actor, task, id).await?;
        return images::preview(&app.0.drive, file, width, headers).await;
    }
    let file = authorized(&app, &actor, task, id).await?;
    blob::download(&app.0.drive, file, headers).await
}

pub(super) async fn preview(
    State(app): State<Application>,
    actor: SharedActor,
    AttachmentPath((task, id)): AttachmentPath<(TaskId, i64)>,
    RawQuery(q): RawQuery,
    headers: HeaderMap,
) -> Result<Response> {
    let size = preview_width(q.as_deref(), "size")?.ok_or_else(Problem::invalid)?;
    let file = authorized(&app, &actor, task, id).await?;
    images::preview(&app.0.drive, file, size, headers).await
}

fn preview_width(query: Option<&str>, key: &str) -> Result<Option<u32>> {
    let Some((_, value)) =
        url::form_urlencoded::parse(query.unwrap_or_default().as_bytes()).find(|(k, _)| k == key)
    else {
        return Ok(None);
    };
    Ok(Some(match value.as_ref() {
        "sm" => 100,
        "md" => 200,
        "lg" => 400,
        "xl" => 800,
        _ if key == "preview_size" => {
            return Err(Problem::Request(
                StatusCode::UNPROCESSABLE_ENTITY,
                4039,
                "The preview size must be one of sm, md, lg or xl.",
            ));
        }
        _ => return Err(Problem::invalid()),
    }))
}

pub(super) async fn remove(
    State(app): State<Application>,
    actor: SharedActor,
    AttachmentPath((task, id)): AttachmentPath<(TaskId, i64)>,
) -> Result<StatusCode> {
    let (mut tx, project) = begin_task(&app, &actor, task, None).await?;
    let file: i64 = sqlx::query_scalar(
        "DELETE FROM task_attachments WHERE task_id=$1 AND id=$2 RETURNING file_id",
    )
    .bind(task)
    .bind(id)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or(MISSING_ATTACHMENT)?;
    let current: String =
        sqlx::query_scalar("SELECT COALESCE(description,'') FROM tasks WHERE id=$1")
            .bind(task)
            .fetch_one(&mut *tx)
            .await?;
    let roots = &app.0.drive.roots;
    let clean = roots.detach(&current, task.0, id)?;
    let capture = crate::mutations::pause_clock_hooks(&mut tx).await?;
    sqlx::query(
        "UPDATE tasks SET description=$2,cover_image_attachment_id=
            CASE WHEN cover_image_attachment_id=$3 THEN 0 ELSE cover_image_attachment_id END,
            updated=clock_timestamp() WHERE id=$1",
    )
    .bind(task)
    .bind(clean)
    .bind(id)
    .execute(&mut *tx)
    .await?;
    let mut cursor = 0;
    loop {
        let comments = sqlx::query(
            "SELECT id,comment FROM task_comments
            WHERE task_id=$1 AND id>$2 AND comment ILIKE '%<img%' ORDER BY id LIMIT 128 FOR UPDATE",
        )
        .bind(task)
        .bind(cursor)
        .fetch_all(&mut *tx)
        .await?;
        if comments.is_empty() {
            break;
        }
        for comment in comments {
            cursor = comment.try_get::<i64, _>("id")?;
            let old = comment.try_get::<&str, _>("comment")?;
            let clean = roots.detach(old, task.0, id)?;
            if old != clean {
                sqlx::query("UPDATE task_comments SET comment=$2,updated=clock_timestamp() WHERE id=$1 AND task_id=$3")
                    .bind(cursor)
                    .bind(clean)
                    .bind(task)
                    .execute(&mut *tx)
                    .await?;
            }
        }
    }
    crate::mutations::sync_project_clock(&mut tx, project, capture).await?;
    tx.commit().await?;
    app.audit(
        &actor,
        TaskEvent::Detached {
            task: task.0,
            attachment: id,
        },
    );
    reap_attachments(&app, &[file]).await;
    Ok(StatusCode::NO_CONTENT)
}
