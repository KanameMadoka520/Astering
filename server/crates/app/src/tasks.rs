use crate::{
    Actor, Application, Problem, Result,
    access::{Access, ProjectId, SharedActor, Subject, TaskId, ViewId},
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

pub(crate) mod assignees;
pub(crate) use assignees::assign;
mod calendar;
pub(crate) mod civil;
pub(crate) mod lifecycle;
pub(crate) use calendar::read as read_calendar;
pub(crate) use labels::list as list_labels;
pub(crate) mod discussion;
mod duplicate;
pub(crate) mod filter;
pub(crate) mod labels;
mod reactions;
pub(crate) mod relations;
pub(crate) mod routine;
mod subtasks;
use axum::response::{IntoResponse, Redirect, Response};

pub fn routes() -> Router<Application> {
    Router::new()
        .merge(relations::routes())
        .merge(routine::routes())
        .merge(assignees::routes())
        .merge(discussion::routes())
        .merge(reactions::routes())
        .route(
            "/tasks/{task}/repeat-buckets/{view}",
            get(mutations::read_policy::<SharedActor>)
                .put(mutations::update_policy)
                .patch(mutations::patch_policy),
        )
        .merge(labels::routes())
        .route("/tasks", get(all))
        .route(
            "/tasks/{task}/duplicate",
            axum::routing::post(duplicate::copy),
        )
        .route("/tasks/bulk", put(mutations::update_batch))
        .route(
            "/projects/{project}/tasks/bulk",
            axum::routing::post(mutations::create_batch),
        )
        .route(
            "/projects/{project}/tasks/bulk/with-receipt",
            astering_identity::confirmed_post(mutations::create_batch),
        )
        .route(
            "/projects/{project}/tasks/with-receipt",
            astering_identity::confirmed_post(mutations::create),
        )
        .route("/tasks/calendar", get(calendar::http))
        .route("/projects/{project}/tasks/by-index/{index}", get(by_index))
        .route(
            "/projects/{project}/tasks",
            get(project).post(mutations::create),
        )
        .route("/projects/{project}/views/{view}/tasks", get(view))
        .route(
            "/tasks/{task}",
            get(read)
                .patch(mutations::patch)
                .put(mutations::replace)
                .delete(lifecycle::remove),
        )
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
    actor: &dyn Subject,
    ids: &[i64],
    view: Option<ViewId>,
    page: &Page,
) -> Result<BTreeMap<i64, Value>> {
    if ids.is_empty() {
        return Ok(BTreeMap::new());
    }
    let projects = scope.ids();
    let rows=sqlx::query("SELECT t.*,p.identifier AS project_code,coalesce(pos.position,0) AS position,
     COALESCE(u.id,-s.id) AS author_id,COALESCE(u.username,'link-share-'||s.id) username,
     CASE WHEN s.id IS NULL THEN u.name WHEN COALESCE(s.name,'')='' THEN 'Link Share' ELSE s.name||' (Link Share)' END AS name,
     COALESCE(u.created,s.created) AS author_created,COALESCE(u.updated,s.updated) AS author_updated,
     EXISTS(SELECT 1 FROM favorites WHERE user_id=$1 AND entity_id=t.id AND kind=1) AS favorite,
     EXISTS(SELECT 1 FROM task_unread_statuses WHERE user_id=$1 AND task_id=t.id) AS unread,
     CASE WHEN $5 THEN (SELECT count(*) FROM task_comments WHERE task_id=t.id) ELSE NULL END AS comments
     FROM tasks t JOIN projects p ON t.project_id=p.id LEFT JOIN users u ON u.id=t.created_by_id
     LEFT JOIN link_shares s ON t.created_by_id<0 AND s.id=-t.created_by_id AND s.project_id=t.project_id
     LEFT JOIN task_positions pos ON pos.task_id=t.id AND pos.project_view_id=$4
     WHERE t.id=ANY($2) AND t.project_id=ANY($3) AND t.deleted_at IS NULL")
      .bind(actor.id()).bind(ids).bind(&projects).bind(view).bind(crate::features::comments() && page.has("expand","comment_count"))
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
    discussion::expand(conn, &mut tasks, page, actor).await?;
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
          .bind(ids).fetch_all(&mut *conn).await?{
        if let Some(task)=tasks.get_mut(&r.try_get::<i64,_>("task_id")?){
            append(task,"reminders",json!({"reminder":stamp(r.try_get("reminder")?),
            "relative_period":r.try_get::<Option<i64>,_>("relative_period")?.unwrap_or_default(),
            "relative_to":r.try_get::<Option<String>,_>("relative_to")?.unwrap_or_default()}));
        }
    }
    routine::expand(conn, &mut tasks).await?;
    Ok(tasks)
}

pub async fn project_id(conn: &mut PgConnection, id: TaskId) -> Result<ProjectId> {
    sqlx::query_scalar("SELECT project_id FROM tasks WHERE id=$1 AND deleted_at IS NULL")
        .bind(id)
        .fetch_optional(conn)
        .await?
        .ok_or_else(Problem::no_task)
}

pub async fn one(conn: &mut PgConnection, actor: &dyn Subject, id: TaskId) -> Result<Value> {
    let scope = Access::load(conn, actor).await?;
    let page = Page::parse(Some("expand=buckets"), 1)?;
    hydrate(conn, &scope, actor, &[id.0], None, &page)
        .await?
        .remove(&id.0)
        .ok_or_else(Problem::no_task)
}

async fn read(
    State(app): State<Application>,
    actor: SharedActor,
    Path(id): Path<TaskId>,
    RawQuery(q): RawQuery,
    headers: axum::http::HeaderMap,
) -> Result<Response> {
    let (mut tx, scope) = app.snapshot(&actor).await?;
    let item = details(&app, &actor, &mut tx, &scope, id, q).await?;
    tx.commit().await?;
    crate::query::conditional(&headers, item)
}

async fn by_index(
    State(app): State<Application>,
    actor: SharedActor,
    Path((key, index)): Path<(String, i64)>,
    RawQuery(q): RawQuery,
    headers: axum::http::HeaderMap,
) -> Result<Response> {
    let (mut tx, scope) = app.snapshot(&actor).await?;
    let p = match key.parse::<i64>() {
        Ok(id) => ProjectId(id),
        Err(_) => sqlx::query_scalar::<_, ProjectId>(
            "SELECT id FROM projects WHERE upper(identifier)=upper($1) AND identifier<>''",
        )
        .bind(key)
        .fetch_optional(&mut *tx)
        .await?
        .ok_or(Problem::Request(
            axum::http::StatusCode::NOT_FOUND,
            3001,
            "This project does not exist.",
        ))?,
    };
    scope.read_one(p)?;
    let current = sqlx::query_scalar::<_, TaskId>(
        "SELECT id FROM tasks WHERE project_id=$1 AND index=$2 AND deleted_at IS NULL",
    )
    .bind(p)
    .bind(index)
    .fetch_optional(&mut *tx)
    .await?;
    let response =
        if let Some(id) = current {
            let item = details(&app, &actor, &mut tx, &scope, id, q).await?;
            crate::query::conditional(&headers, item)?
        } else {
            let (target,number)=sqlx::query_as::<_,(ProjectId,i64)>(
            "SELECT t.project_id,t.index FROM task_index_aliases a JOIN tasks t ON t.id=a.task_id
             WHERE a.project_id=$1 AND a.index=$2 AND t.deleted_at IS NULL")
          .bind(p).bind(index).fetch_optional(&mut *tx).await?.ok_or_else(Problem::no_task)?;
            scope.read_one(target)?;
            let mut dest = format!("/api/v2/projects/{}/tasks/by-index/{}", target.0, number);
            if let Some(q) = q {
                dest.push('?');
                dest.push_str(&q);
            }
            Redirect::temporary(&dest).into_response()
        };
    tx.commit().await?;
    Ok(response)
}

fn task_page(raw: Option<&str>, max: u32) -> Result<Page> {
    let page = Page::parse(raw, max)?;
    if page
        .params
        .get("expand")
        .into_iter()
        .flatten()
        .flat_map(|value| value.split(','))
        .any(|field| {
            !matches!(
                field,
                "" | "subtasks"
                    | "buckets"
                    | "reactions"
                    | "comments"
                    | "comment_count"
                    | "time_entries_count"
                    | "is_unread"
            )
        })
    {
        return Err(Problem::invalid());
    }
    Ok(page)
}

async fn details(
    app: &Application,
    actor: &dyn Subject,
    tx: &mut PgConnection,
    scope: &Access,
    id: TaskId,
    q: Option<String>,
) -> Result<Json<Value>> {
    let p = project_id(tx, id).await?;
    let access = scope.read_one(p)?;
    let page = task_page(q.as_deref(), app.0.page_max)?;
    let mut values = hydrate(tx, scope, actor, &[id.0], None, &page).await?;
    crate::time_entries::expand(app, tx, actor, &page, &mut values).await?;
    let mut item = values.remove(&id.0).ok_or_else(Problem::no_task)?;
    item["max_permission"] = access.into();
    if let Some(sub) = crate::notifications::subscriptions::task(tx, actor.id(), p, id).await? {
        item["subscription"] = sub;
    }
    Ok(app.envelope("TaskReadOneBody", item))
}

async fn all(
    State(app): State<Application>,
    actor: SharedActor,
    RawQuery(q): RawQuery,
) -> Result<Json<Value>> {
    listing(&app, &actor, None, None, q).await
}
async fn project(
    State(app): State<Application>,
    actor: SharedActor,
    Path(p): Path<ProjectId>,
    RawQuery(q): RawQuery,
) -> Result<Json<Value>> {
    listing(&app, &actor, Some(p), None, q).await
}
async fn view(
    legacy: Option<axum::Extension<crate::legacy::ViewCollection>>,
    State(app): State<Application>,
    actor: SharedActor,
    Path((p, v)): Path<(ProjectId, ViewId)>,
    RawQuery(q): RawQuery,
) -> Result<Json<Value>> {
    if legacy.is_some() && p.0 != -1 {
        let page = task_page(q.as_deref(), app.0.page_max)?;
        if !page.get("filter").contains("bucket_id") {
            match crate::board::legacy_groups(&app, &actor, p, v, page).await {
                Err(Problem::Request(_, 3014, _)) => {} // Other view kinds use a flat collection.
                result => return result,
            }
        }
    }
    listing(&app, &actor, Some(p), Some(v), q).await
}

pub(crate) async fn listing(
    app: &Application,
    actor: &dyn Subject,
    p: Option<ProjectId>,
    v: Option<ViewId>,
    q: Option<String>,
) -> Result<Json<Value>> {
    let mut page = task_page(q.as_deref(), app.0.page_max)?;
    let (mut tx, scope) = app.snapshot(actor).await?;
    let (total, keys) = listing_keys(app, actor, &scope, &mut tx, (p, v), &mut page, true).await?;
    let mut rows = Vec::with_capacity(keys.len());
    // An expanded root may have far more descendants than the page size.
    // Keep hydration batches bounded without truncating the response.
    for batch in keys.chunks(512) {
        let mut items = hydrate(&mut tx, &scope, actor, batch, v, &page).await?;
        crate::time_entries::expand(app, &mut tx, actor, &page, &mut items).await?;
        rows.extend(batch.iter().filter_map(|id| items.remove(id)));
    }
    tx.commit().await?;
    Ok(page.response(app, "PaginatedTask", rows, total))
}

// A guarded manual reorder must check exactly the rows the reader saw.
// Reuse the list query inside the write transaction, without hydrating
// descriptions, files or comments or running a redundant total count.
pub(crate) async fn listing_keys(
    app: &Application,
    actor: &dyn Subject,
    scope: &Access,
    db: &mut PgConnection,
    (p, v): (Option<ProjectId>, Option<ViewId>),
    page: &mut Page,
    with_count: bool,
) -> Result<(i64, Vec<i64>)> {
    let mut saved = None;
    let mut favorite = None;
    let ids = match p {
        Some(p) if p.0 < -1 => {
            let rule = crate::filters::rule(db, actor, p).await?;
            rule.defaults(page);
            saved = Some(rule);
            scope.ids()
        }
        Some(ProjectId(-1)) => {
            favorite = Some(actor.human().ok_or_else(Problem::denied)?.id());
            scope.ids()
        }
        Some(p) => {
            scope.read_tasks(p)?;
            vec![p.0]
        }
        None => scope.ids(),
    };
    let request = page.get("filter");
    let saved_filter = saved.as_ref().map_or("", |s| s.filter.as_str());
    let (view_filter, config) = if let (Some(_), Some(v)) = (favorite, v) {
        (crate::projects::favorites::view(v)?["filter"].take(), None)
    } else if let Some(v) = v {
        // Keep ordinary list queries light even for boards with many rules.
        let (preset, config) = sqlx::query_as::<_, (Option<Value>, Option<Value>)>(
            "SELECT filter, CASE WHEN bucket_configuration_mode=2
                AND ($3 OR position('bucket_id' in (filter->>'filter')) > 0)
                THEN bucket_configuration END FROM project_views WHERE id=$1 AND project_id=$2",
        )
        .bind(v)
        .bind(p)
        .bind(request.contains("bucket_id") || saved_filter.contains("bucket_id"))
        .fetch_optional(&mut *db)
        .await?
        .ok_or_else(Problem::no_view)?;
        (preset.unwrap_or_default(), config)
    } else {
        (Value::Null, None)
    };
    let columns = config.as_ref().and_then(Value::as_array).map(Vec::as_slice);
    let order = filter::sort(page, v.is_some())?;
    let preset = view_filter["filter"].as_str().unwrap_or_default();
    let nulls = crate::filters::Nulls::resolve(page, Some(&view_filter), saved.as_mut())?;
    let zone = if columns.is_some()
        || [
            preset,
            request,
            saved.as_ref().map_or("", |s| s.filter.as_str()),
        ]
        .iter()
        .any(|q| {
            q.contains("_date")
                || q.contains("done_at")
                || q.contains("reminders")
                || q.contains("created")
                || q.contains("updated")
        }) {
        let zone = timezone(db, app, actor, page.get("filter_timezone")).await?;
        zone.parse::<chrono_tz::Tz>()
            .map_err(|_| Problem::invalid())?;
        zone
    } else {
        "UTC".into()
    };
    let build = |select: &'static str| -> Result<sqlx::QueryBuilder<sqlx::Postgres>> {
        let mut q = sqlx::QueryBuilder::new(select);
        q.push(" FROM tasks t LEFT JOIN task_positions pos ON pos.task_id=t.id AND pos.project_view_id=")
        .push_bind(v).push(" WHERE t.deleted_at IS NULL AND t.project_id=ANY(").push_bind(ids.clone()).push(")");
        filter::search(
            &mut q,
            view_filter["s"]
                .as_str()
                .filter(|v| !v.is_empty())
                .unwrap_or_else(|| page.get("q")),
        );
        if let Some(rule) = &saved {
            rule.apply_in_view(&mut q, v, &zone, columns)?;
        }
        if let Some(uid) = favorite {
            crate::projects::favorites::restrict(&mut q, uid);
        }
        filter::add_in_view(&mut q, preset, nulls.view, v.map(|id| id.0), &zone, columns)?;
        filter::add_in_view(
            &mut q,
            request,
            nulls.request,
            v.map(|id| id.0),
            &zone,
            columns,
        )?;
        Ok(q)
    };
    let (total, keys) = if page.has("expand", "subtasks") {
        subtasks::collect(
            db,
            build("WITH matching AS (SELECT t.id")?,
            scope,
            v,
            page,
            order,
        )
        .await?
    } else {
        let total = if with_count {
            build("SELECT count(*)")?
                .build_query_scalar::<i64>()
                .fetch_one(&mut *db)
                .await?
        } else {
            0
        };
        let keys = build("SELECT t.id")?
            .push(" ORDER BY ")
            .push(order)
            .push(" LIMIT ")
            .push_bind(page.size)
            .push(" OFFSET ")
            .push_bind(page.offset)
            .build_query_scalar::<i64>()
            .fetch_all(&mut *db)
            .await?;
        (total, keys)
    };
    Ok((total, keys))
}

/// A stored .81 preference can be empty, Go's machine-specific "Local", or
/// an unrecognized import. Inherit the configured site zone for calculations
/// only. Explicit query parameters and shared routine settings remain strict.
pub(crate) fn account_zone(stored: &str, site: chrono_tz::Tz) -> chrono_tz::Tz {
    // Factory is the single zero-offset placeholder advertised in the
    // PostgreSQL 18.7 catalogue which is absent from chrono-tz 0.10.4.
    if stored == "Factory" {
        chrono_tz::UTC
    } else {
        stored.parse().unwrap_or(site)
    }
}

pub(crate) async fn timezone(
    db: &mut PgConnection,
    app: &Application,
    actor: &dyn Subject,
    requested: &str,
) -> Result<String> {
    if !requested.is_empty() {
        return Ok(if requested == "Factory" {
            "UTC"
        } else {
            requested
        }
        .to_string());
    }
    if matches!(actor.subject(), crate::access::SubjectRef::Link(_)) {
        return Ok(app.0.timezone.clone());
    }
    let stored: String = sqlx::query_scalar("SELECT coalesce(timezone,'') FROM users WHERE id=$1")
        .bind(actor.id())
        .fetch_one(db)
        .await?;
    let site = app.0.timezone.parse().map_err(|_| Problem::invalid())?;
    Ok(account_zone(&stored, site).name().to_owned())
}
