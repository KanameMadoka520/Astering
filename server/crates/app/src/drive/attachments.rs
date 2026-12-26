//! Access granted by a task never grants Drive access, including when both
//! paths point to the same numeric original.
use super::*;
use crate::access::SharedActor;
use crate::{mutations::begin_task, tasks};
use axum::extract::RawQuery;
use sqlx::Row;

const MISSING_ATTACHMENT: Problem = Problem::Request(
    StatusCode::NOT_FOUND,
    4011,
    "This attachment does not exist.",
);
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
    // Callers hold the task row lock. Reattaching an original is idempotent.
    sqlx::query("INSERT INTO task_attachments(task_id,file_id,created_by_id,created)
        SELECT $1,$2,$3,$4 WHERE NOT EXISTS(SELECT FROM task_attachments WHERE task_id=$1 AND file_id=$2)")
        .bind(task).bind(id).bind(uid).bind(Utc::now().naive_utc()).execute(&mut *db).await?;
    Ok(
        sqlx::query_as::<_, Attachment>(&format!(
            "{SELECT} AND a.file_id=$2 ORDER BY a.id LIMIT 1"
        ))
        .bind(task)
        .bind(id)
        .fetch_one(db)
        .await?
        .json(),
    )
}

#[derive(Deserialize)]
pub(super) struct Attach {
    revision: i64,
    task_id: TaskId,
}

pub(super) async fn attach(
    State(app): State<Application>,
    actor: Actor,
    Path(id): Path<i64>,
    Json(body): Json<Attach>,
) -> Result<Json<Value>> {
    let (mut tx, _) = begin_task(&app, &actor, body.task_id, None).await?;
    let item = bump(&mut tx, actor.id(), id, body.revision).await?;
    item.available()?;
    item.file.check(&app)?;
    let value = insert(&mut tx, actor.id(), body.task_id, id).await?;
    tx.commit().await?;
    Ok(app.envelope("TaskAttachment", value))
}

pub(super) async fn list(
    State(app): State<Application>,
    actor: SharedActor,
    Path(task): Path<TaskId>,
    RawQuery(q): RawQuery,
) -> Result<Json<Value>> {
    let page = Page::parse(q.as_deref(), app.0.page_max)?;
    let (mut tx, scope) = app.snapshot(&actor).await?;
    scope.permission(tasks::project_id(&mut tx, task).await?)?;
    let total = sqlx::query_scalar("SELECT COUNT(*) FROM task_attachments WHERE task_id=$1")
        .bind(task)
        .fetch_one(&mut *tx)
        .await?;
    let rows =
        sqlx::query_as::<_, Attachment>(&format!("{SELECT} ORDER BY a.id LIMIT $2 OFFSET $3"))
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
    Path((task, id)): Path<(TaskId, i64)>,
    headers: HeaderMap,
) -> Result<Response> {
    let file = authorized(&app, &actor, task, id).await?;
    blob::download(&app.0.drive, file, headers).await
}

pub(super) async fn preview(
    State(app): State<Application>,
    actor: SharedActor,
    Path((task, id)): Path<(TaskId, i64)>,
    RawQuery(q): RawQuery,
    headers: HeaderMap,
) -> Result<Response> {
    let size = match Page::parse(q.as_deref(), 1)?.get("size") {
        "sm" => 100,
        "md" => 200,
        "lg" => 400,
        "xl" => 800,
        _ => return Err(Problem::invalid()),
    };
    let file = authorized(&app, &actor, task, id).await?;
    images::preview(&app.0.drive, file, size, headers).await
}

pub(super) async fn remove(
    State(app): State<Application>,
    actor: SharedActor,
    Path((task, id)): Path<(TaskId, i64)>,
) -> Result<StatusCode> {
    let (mut tx, _) = begin_task(&app, &actor, task, None).await?;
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
    sqlx::query(
        "UPDATE tasks SET description=$2,cover_image_attachment_id=
            CASE WHEN cover_image_attachment_id=$3 THEN 0 ELSE cover_image_attachment_id END,
            updated=$4 WHERE id=$1",
    )
    .bind(task)
    .bind(clean)
    .bind(id)
    .bind(Utc::now().naive_utc())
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
                sqlx::query("UPDATE task_comments SET comment=$2 WHERE id=$1 AND task_id=$3")
                    .bind(cursor)
                    .bind(clean)
                    .bind(task)
                    .execute(&mut *tx)
                    .await?;
            }
        }
    }
    // A personal original always survives attachment deletion. Keep a legacy
    // file unless no Drive owner or reference of any kind remains.
    let personal =
        sqlx::query_scalar::<_, i64>("SELECT file_id FROM drive_files WHERE file_id=$1 FOR UPDATE")
            .bind(file)
            .fetch_optional(&mut *tx)
            .await?
            .is_some();
    let mut release = false;
    if !personal {
        sqlx::query("SELECT id FROM files WHERE id=$1 FOR UPDATE")
            .bind(file)
            .execute(&mut *tx)
            .await?;
        if !references::used(&mut tx, file).await? {
            release = sqlx::query("DELETE FROM files WHERE id=$1")
                .bind(file)
                .execute(&mut *tx)
                .await?
                .rows_affected()
                == 1;
        }
    }
    tx.commit().await?;
    if release && blob::purge(&app.0.drive, file).await.is_err() {
        tracing::warn!(
            file_id = file,
            "Legacy orphan retained after metadata removal"
        )
    }
    Ok(StatusCode::NO_CONTENT)
}
