use crate::{
    Actor, Application, Problem, Result,
    access::{Access, ProjectId, TaskId, ViewId},
    mutations,
    query::{Page, stamp},
};
use axum::{
    Json, Router,
    extract::{Path, RawQuery, State},
    routing::{get, put},
};
use serde_json::{Value, json};
use sqlx::{PgConnection, Row};
use std::collections::BTreeMap;

pub fn routes() -> Router<Application> {
    Router::new()
        .route("/tasks", get(all))
        .route(
            "/projects/{project}/tasks",
            get(project).post(mutations::create),
        )
        .route("/projects/{project}/views/{view}/tasks", get(view))
        .route("/tasks/{task}", get(read).patch(mutations::patch))
        .route("/tasks/{task}/position", put(mutations::position))
}

#[derive(sqlx::FromRow)]
struct Record {
    id: TaskId,
    title: String,
    description: Option<String>,
    project_id: ProjectId,
    done: Option<bool>,
    done_at: Option<chrono::NaiveDateTime>,
    due_date: Option<chrono::NaiveDateTime>,
    repeat_after: Option<i64>,
    repeat_mode: i32,
    priority: Option<i64>,
    start_date: Option<chrono::NaiveDateTime>,
    end_date: Option<chrono::NaiveDateTime>,
    all_day: bool,
    all_day_start: String,
    all_day_end: String,
    hex_color: Option<String>,
    percent_done: Option<f64>,
    index: i64,
    cover_image_attachment_id: Option<i64>,
    created: chrono::NaiveDateTime,
    updated: chrono::NaiveDateTime,
}
impl Record {
    fn payload(self) -> Value {
        json!({
            "id":self.id,"title":self.title,"description":self.description.unwrap_or_default(),"project_id":self.project_id,
            "done":self.done.unwrap_or_default(),"done_at":stamp(self.done_at),"due_date":stamp(self.due_date),
            "reminders":null,"repeat_after":self.repeat_after.unwrap_or_default(),"repeat_mode":self.repeat_mode,
            "priority":self.priority.unwrap_or_default(),"start_date":stamp(self.start_date),"end_date":stamp(self.end_date),
            "all_day":self.all_day,"all_day_start":self.all_day_start,"all_day_end":self.all_day_end,
            "assignees":null,"labels":null,"hex_color":self.hex_color.unwrap_or_default(),
            "percent_done":self.percent_done.unwrap_or_default(),"identifier":"","index":self.index,
            "related_tasks":null,"attachments":null,"cover_image_attachment_id":self.cover_image_attachment_id.unwrap_or_default(),
            "is_favorite":false,"created":stamp(Some(self.created)),"updated":stamp(Some(self.updated)),
            "bucket_id":0,"position":0,"reactions":null,"created_by":null
        })
    }
}

pub fn user(r: &sqlx::postgres::PgRow) -> Result<Value> {
    Ok(
        json!({"id":r.try_get::<i64,_>("author_id")?,"username":r.try_get::<String,_>("username")?,
        "name":r.try_get::<Option<String>,_>("name")?.unwrap_or_default(),
        "created":stamp(r.try_get("author_created")?),"updated":stamp(r.try_get("author_updated")?)}),
    )
}

pub fn append(dest: &mut Value, key: &str, v: Value) {
    match &mut dest[key] {
        Value::Array(values) => values.push(v),
        other => *other = Value::Array(vec![v]),
    }
}

// Read expansions for this page only. Related rows are filtered by the same
// viewer ACL and expanded exactly one level to avoid recursive graph walks.
pub async fn hydrate(
    conn: &mut PgConnection,
    scope: &Access,
    actor: &Actor,
    ids: &[i64],
    view: Option<ViewId>,
    page: &Page,
) -> Result<BTreeMap<i64, Value>> {
    if ids.is_empty() {
        return Ok(BTreeMap::new());
    }
    let projects = scope.ids();
    let rows=sqlx::query("SELECT t.*,p.identifier AS project_code,coalesce(pos.position,0) AS position,
     u.id AS author_id,u.username,u.name,u.created AS author_created,u.updated AS author_updated,
     EXISTS(SELECT 1 FROM favorites WHERE user_id=$1 AND entity_id=t.id AND kind=1) AS favorite,
     EXISTS(SELECT 1 FROM task_unread_statuses WHERE user_id=$1 AND task_id=t.id) AS unread,
     CASE WHEN $5 THEN (SELECT count(*) FROM task_comments WHERE task_id=t.id) ELSE NULL END AS comments
     FROM tasks t JOIN projects p ON t.project_id=p.id LEFT JOIN users u ON u.id=t.created_by_id
     LEFT JOIN task_positions pos ON pos.task_id=t.id AND pos.project_view_id=$4
     WHERE t.id=ANY($2) AND t.project_id=ANY($3) AND t.deleted_at IS NULL")
      .bind(actor.id()).bind(ids).bind(&projects).bind(view).bind(page.has("expand","comment_count"))
      .fetch_all(&mut *conn).await?;
    let mut tasks = BTreeMap::new();
    for row in rows {
        use sqlx::FromRow;
        let record = Record::from_row(&row)?;
        let id = record.id.0;
        let index = record.index;
        let mut v = record.payload();
        let code = row
            .try_get::<Option<String>, _>("project_code")?
            .unwrap_or_default();
        v["identifier"] = if code.is_empty() {
            format!("#{index}")
        } else {
            format!("{code}-{index}")
        }
        .into();
        v["is_favorite"] = row.try_get::<bool, _>("favorite")?.into();
        v["position"] = row.try_get::<f64, _>("position")?.into();
        v["related_tasks"] = json!({});
        if row.try_get::<Option<i64>, _>("author_id")?.is_some() {
            v["created_by"] = user(&row)?;
        }
        if let Some(count) = row.try_get::<Option<i64>, _>("comments")? {
            v["comment_count"] = count.into();
        }
        if page.has("expand", "is_unread") && row.try_get::<bool, _>("unread")? {
            v["is_unread"] = true.into();
        }
        tasks.insert(id, v);
    }
    let rows = sqlx::query(
        "SELECT r.task_id AS source,r.relation_kind,t.* FROM task_relations r
       JOIN tasks t ON t.id=r.other_task_id WHERE r.task_id=ANY($1) AND t.project_id=ANY($2)
       AND t.deleted_at IS NULL ORDER BY r.id",
    )
    .bind(ids)
    .bind(&projects)
    .fetch_all(&mut *conn)
    .await?;
    for row in rows {
        use sqlx::FromRow;
        if let Some(task) = tasks.get_mut(&row.try_get::<i64, _>("source")?) {
            append(
                &mut task["related_tasks"],
                row.try_get("relation_kind")?,
                Record::from_row(&row)?.payload(),
            );
        }
    }
    if page.has("expand", "buckets") || view.is_some() {
        for r in sqlx::query(
            "SELECT tb.task_id,tb.bucket_id,tb.project_view_id,b.title FROM task_buckets tb
           JOIN buckets b ON b.id=tb.bucket_id AND b.project_view_id=tb.project_view_id
           JOIN project_views pv ON pv.id=b.project_view_id
           WHERE tb.task_id=ANY($1) AND pv.project_id=ANY($2) ORDER BY tb.project_view_id",
        )
        .bind(ids)
        .bind(&projects)
        .fetch_all(&mut *conn)
        .await?
        {
            let v = r.try_get::<i64, _>("project_view_id")?;
            if let Some(task) = tasks.get_mut(&r.try_get::<i64, _>("task_id")?) {
                let b = r.try_get::<i64, _>("bucket_id")?;
                if view == Some(ViewId(v)) {
                    task["bucket_id"] = b.into();
                }
                if page.has("expand", "buckets") {
                    append(
                        task,
                        "buckets",
                        json!({"id":b, "project_view_id":v, "title":r.try_get::<String,_>("title")?}),
                    );
                }
            }
        }
    }
    for r in sqlx::query("SELECT a.task_id,u.id author_id,u.name,u.username,u.created author_created,u.updated author_updated
          FROM task_assignees a JOIN users u ON u.id=a.user_id WHERE a.task_id=ANY($1) ORDER BY a.id")
          .bind(ids).fetch_all(&mut *conn).await?{
        if let Some(task)=tasks.get_mut(&r.try_get::<i64,_>("task_id")?){append(task,"assignees",user(&r)?);}
    }
    for r in sqlx::query("SELECT a.task_id,l.id,l.title,l.hex_color,l.description,l.created,l.updated
          FROM label_tasks a JOIN labels l ON l.id=a.label_id WHERE a.task_id=ANY($1) ORDER BY a.id")
          .bind(ids).fetch_all(&mut *conn).await?{
        if let Some(task)=tasks.get_mut(&r.try_get::<i64,_>("task_id")?){
            append(task,"labels",json!({"id":r.try_get::<i64,_>("id")?,"title":r.try_get::<String,_>("title")?,
             "hex_color":r.try_get::<Option<String>,_>("hex_color")?.unwrap_or_default(),
             "description":r.try_get::<Option<String>,_>("description")?.unwrap_or_default(),
             "created":stamp(r.try_get("created")?),"updated":stamp(r.try_get("updated")?)}));
        }
    }
    for r in sqlx::query("SELECT a.task_id,a.id,a.created,f.id AS file_id,f.name,f.mime,f.size,f.created AS file_created
          FROM task_attachments a JOIN files f ON f.id=a.file_id WHERE a.task_id=ANY($1) ORDER BY a.id")
          .bind(ids).fetch_all(&mut *conn).await?{
        if let Some(task)=tasks.get_mut(&r.try_get::<i64,_>("task_id")?){
            append(task,"attachments",json!({"id":r.try_get::<i64,_>("id")?,"task_id":r.try_get::<i64,_>("task_id")?,
            "created":stamp(r.try_get("created")?),"file":{"id":r.try_get::<i64,_>("file_id")?,
            "name":r.try_get::<String,_>("name")?,"mime":r.try_get::<Option<String>,_>("mime")?,
            "size":r.try_get::<i64,_>("size")?,"created":stamp(r.try_get("file_created")?)}}));
        }
    }
    for r in sqlx::query("SELECT task_id,reminder,relative_period,relative_to FROM task_reminders WHERE task_id=ANY($1) ORDER BY reminder")
          .bind(ids).fetch_all(conn).await?{
        if let Some(task)=tasks.get_mut(&r.try_get::<i64,_>("task_id")?){
            append(task,"reminders",json!({"reminder":stamp(r.try_get("reminder")?),
            "relative_period":r.try_get::<Option<i64>,_>("relative_period")?.unwrap_or_default(),
            "relative_to":r.try_get::<Option<String>,_>("relative_to")?.unwrap_or_default()}));
        }
    }
    Ok(tasks)
}

pub async fn project_id(conn: &mut PgConnection, id: TaskId) -> Result<ProjectId> {
    sqlx::query_scalar("SELECT project_id FROM tasks WHERE id=$1 AND deleted_at IS NULL")
        .bind(id)
        .fetch_optional(conn)
        .await?
        .ok_or_else(Problem::no_task)
}

pub async fn one(conn: &mut PgConnection, actor: &Actor, id: TaskId) -> Result<Value> {
    let scope = Access::load(conn, actor).await?;
    let page = Page::parse(Some("expand=buckets"), 1)?;
    hydrate(conn, &scope, actor, &[id.0], None, &page)
        .await?
        .remove(&id.0)
        .ok_or_else(Problem::no_task)
}

async fn read(
    State(app): State<Application>,
    actor: Actor,
    Path(id): Path<TaskId>,
    RawQuery(q): RawQuery,
) -> Result<Json<Value>> {
    let (mut tx, scope) = app.snapshot(&actor).await?;
    let p = project_id(&mut tx, id).await?;
    let access = scope.permission(p)?;
    let page = Page::parse(q.as_deref(), app.0.page_max)?;
    let mut item = hydrate(&mut tx, &scope, &actor, &[id.0], None, &page)
        .await?
        .remove(&id.0)
        .ok_or_else(Problem::no_task)?;
    item["max_permission"] = access.into();
    if let Some((sid, created)) = sqlx::query_as::<_, (i64, chrono::NaiveDateTime)>(
        "SELECT id,created FROM subscriptions
        WHERE user_id=$1 AND entity_type=3 AND entity_id=$2 AND NOT muted",
    )
    .bind(actor.id())
    .bind(id)
    .fetch_optional(&mut *tx)
    .await?
    {
        item["subscription"] =
            json!({"id":sid,"created":stamp(Some(created)),"entity_id":id,"entity":"task"});
    }
    tx.commit().await?;
    Ok(app.envelope("TaskReadOneBody", item))
}

async fn all(
    State(app): State<Application>,
    actor: Actor,
    RawQuery(q): RawQuery,
) -> Result<Json<Value>> {
    listing(&app, &actor, None, None, q).await
}
async fn project(
    State(app): State<Application>,
    actor: Actor,
    Path(p): Path<ProjectId>,
    RawQuery(q): RawQuery,
) -> Result<Json<Value>> {
    listing(&app, &actor, Some(p), None, q).await
}
async fn view(
    State(app): State<Application>,
    actor: Actor,
    Path((p, v)): Path<(ProjectId, ViewId)>,
    RawQuery(q): RawQuery,
) -> Result<Json<Value>> {
    listing(&app, &actor, Some(p), Some(v), q).await
}

async fn listing(
    app: &Application,
    actor: &Actor,
    p: Option<ProjectId>,
    v: Option<ViewId>,
    q: Option<String>,
) -> Result<Json<Value>> {
    let page = Page::parse(q.as_deref(), app.0.page_max)?;
    let (mut tx, scope) = app.snapshot(actor).await?;
    let ids = if let Some(p) = p {
        scope.permission(p)?;
        vec![p.0]
    } else {
        scope.ids()
    };
    let mut done = None;
    if let Some(v) = v {
        let filter = sqlx::query_scalar::<_, Option<String>>(
            "SELECT filter->>'filter' FROM project_views WHERE id=$1 AND project_id=$2",
        )
        .bind(v)
        .bind(p)
        .fetch_optional(&mut *tx)
        .await?
        .ok_or_else(Problem::no_view)?;
        match filter.as_deref().unwrap_or("").trim() {
            "" => {}
            "done = false" => done = Some(false),
            "done = true" => done = Some(true),
            _ => return Err(Problem::unsupported()),
        }
    }
    let mut bucket = None;
    match page.get("filter").trim() {
        "" => {}
        "done = false" if done != Some(true) => done = Some(false),
        "done = true" if done != Some(false) => done = Some(true),
        s if s.starts_with("bucket_id") && v.is_some() => {
            bucket = Some(
                s.trim_start_matches("bucket_id")
                    .trim()
                    .strip_prefix('=')
                    .ok_or_else(Problem::invalid)?
                    .trim()
                    .parse::<i64>()
                    .map_err(|_| Problem::invalid())?,
            );
        }
        _ => return Err(Problem::unsupported()),
    }
    let search = page.get("q");
    let order = match (page.get("sort_by"), page.get("order_by")) {
        ("due_date", "asc" | "") => "t.due_date ASC NULLS LAST,t.id",
        ("due_date", "desc") => "t.due_date DESC NULLS LAST,t.id",
        ("updated", "desc") => "t.updated DESC,t.id",
        ("id", "desc") => "t.id DESC",
        ("position" | "", "asc" | "") if v.is_some() => "pos.position,t.id",
        ("id" | "", "asc" | "") => "t.id",
        _ => return Err(Problem::unsupported()),
    };
    let filter="FROM tasks t LEFT JOIN task_positions pos ON pos.task_id=t.id AND pos.project_view_id=$1
            WHERE t.project_id=ANY($2) AND t.deleted_at IS NULL AND ($3::boolean IS NULL OR t.done=$3)
            AND ($4='' OR position(lower($4) in lower(t.title))>0)
            AND ($5::bigint IS NULL OR EXISTS (SELECT 1 FROM task_buckets b WHERE b.task_id=t.id AND b.project_view_id=$1 AND b.bucket_id=$5))";
    let total = sqlx::query_scalar::<_, i64>(&format!("SELECT count(*) {filter}"))
        .bind(v)
        .bind(&ids)
        .bind(done)
        .bind(search)
        .bind(bucket)
        .fetch_one(&mut *tx)
        .await?;
    let keys = sqlx::query_scalar::<_, i64>(&format!(
        "SELECT t.id {filter} ORDER BY {order} LIMIT $6 OFFSET $7"
    ))
    .bind(v)
    .bind(&ids)
    .bind(done)
    .bind(search)
    .bind(bucket)
    .bind(page.size)
    .bind(page.offset)
    .fetch_all(&mut *tx)
    .await?;
    let mut items = hydrate(&mut tx, &scope, actor, &keys, v, &page).await?;
    tx.commit().await?;
    Ok(page.response(
        app,
        "PaginatedTask",
        keys.iter().filter_map(|id| items.remove(id)).collect(),
        total,
    ))
}
