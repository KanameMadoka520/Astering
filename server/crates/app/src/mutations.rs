use crate::{
    Application, Problem, Result,
    access::{BucketId, ProjectId, SharedActor, Subject, TaskId, Tx, ViewId},
    board::{self, LaneView},
    tasks,
};
use axum::{
    Json,
    extract::{Path, State},
    http::StatusCode,
};
use serde::Deserialize;
use serde_json::{Value, json};
use sqlx::PgConnection;
mod ordering;
mod repeat;
mod schedule;
pub use ordering::position;
pub(crate) use repeat::{patch as patch_policy, read as read_policy, update as update_policy};

#[derive(Deserialize)]
pub struct Op {
    pub(crate) op: String,
    pub(crate) path: String,
    #[serde(default)]
    pub(crate) value: Value,
}
async fn check_capacity(
    conn: &mut PgConnection,
    v: ViewId,
    b: BucketId,
    p: ProjectId,
    id: TaskId,
) -> Result<()> {
    let (cap,count)=sqlx::query_as::<_,(i64,i64)>(r#"SELECT coalesce("limit",0),
        (SELECT count(*) FROM task_buckets tb JOIN tasks t ON t.id=tb.task_id AND t.deleted_at IS NULL
          WHERE tb.project_view_id=$1 AND tb.bucket_id=$2 AND t.project_id=$3 AND tb.task_id<>$4)
        FROM buckets WHERE project_view_id=$1 AND id=$2 FOR UPDATE"#)
        .bind(v).bind(b).bind(p).bind(id).fetch_optional(conn).await?.ok_or_else(Problem::no_bucket)?;
    if cap > 0 && count >= cap {
        return Err(Problem::Request(
            StatusCode::PRECONDITION_FAILED,
            10004,
            "You cannot add the task to this bucket as it already exceeded the limit of tasks it can hold.",
        ));
    }
    Ok(())
}

async fn lanes(db: &mut PgConnection, p: ProjectId) -> Result<Vec<LaneView>> {
    Ok(sqlx::query_as::<_,LaneView>("SELECT v.id,coalesce(nullif(v.default_bucket_id,0),
         (SELECT b.id FROM buckets b WHERE b.project_view_id=v.id ORDER BY coalesce(b.position,0),b.id LIMIT 1),0) default_id,
         coalesce(v.done_bucket_id,0) done_id FROM project_views v WHERE v.project_id=$1 AND v.view_kind=3
         AND v.bucket_configuration_mode=1 ORDER BY v.id")
        .bind(p).fetch_all(db).await?)
}

async fn set_lane(
    conn: &mut PgConnection,
    v: ViewId,
    b: BucketId,
    p: ProjectId,
    id: TaskId,
) -> Result<()> {
    check_capacity(conn, v, b, p, id).await?;
    sqlx::query(
        "INSERT INTO task_buckets (task_id,project_view_id,bucket_id) VALUES ($1,$2,$3)
        ON CONFLICT (task_id,project_view_id) DO UPDATE SET bucket_id=excluded.bucket_id",
    )
    .bind(id)
    .bind(v)
    .bind(b)
    .execute(conn)
    .await?;
    Ok(())
}

pub(crate) async fn begin_task(
    app: &Application,
    actor: &dyn Subject,
    id: TaskId,
    expected: Option<ProjectId>,
) -> Result<(Tx, ProjectId)> {
    let p = tasks::project_id(&mut *app.0.pool.acquire().await?, id).await?;
    if expected.is_some_and(|want| want != p) {
        return Err(Problem::denied());
    }
    let mut tx = app.write(actor, p).await?;
    let actual = sqlx::query_scalar::<_, ProjectId>(
        "SELECT project_id FROM tasks WHERE id=$1 AND deleted_at IS NULL FOR UPDATE",
    )
    .bind(id)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or_else(Problem::no_task)?;
    if actual != p {
        return Err(Problem::conflict());
    }
    Ok((tx, p))
}

#[derive(Deserialize)]
struct Destination {
    id: BucketId,
    project_view_id: ViewId,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct NewTask {
    title: String,
    #[serde(default)]
    description: String,
    #[serde(default)]
    done: bool,
    #[serde(default)]
    priority: i64,
    #[serde(default)]
    percent_done: f64,
    #[serde(default)]
    hex_color: String,
    #[serde(default)]
    buckets: Vec<Destination>,
    #[serde(default)]
    bucket_id: i64,
    #[serde(default)]
    project_id: Option<ProjectId>,
    #[serde(default)]
    repeat_after: i64,
    #[serde(default)]
    repeat_mode: i64,
    #[serde(flatten)]
    schedule: schedule::Schedule,
}
fn title_valid(title: &str) -> Result<()> {
    if title.trim().is_empty() {
        return Err(Problem::Request(
            StatusCode::BAD_REQUEST,
            4001,
            "You must provide at least a task title.",
        ));
    }
    if title.len() > 65536 || title.contains('\0') {
        return Err(Problem::invalid());
    }
    Ok(())
}
pub(crate) fn color_valid(hex: &str) -> bool {
    hex.is_empty() || (hex.len() == 6 && hex.bytes().all(|c| c.is_ascii_hexdigit()))
}
pub async fn create(
    State(app): State<Application>,
    actor: SharedActor,
    Path(p): Path<ProjectId>,
    Json(task): Json<NewTask>,
) -> Result<(StatusCode, Json<Value>)> {
    let mut tx = app.write(&actor, p).await?;
    let item = create_in(&mut tx, &actor, p, task, uuid::Uuid::new_v4()).await?;
    tx.commit().await?;
    Ok((StatusCode::CREATED, app.envelope("Task", item)))
}

pub(crate) async fn create_in(
    tx: &mut PgConnection,
    actor: &dyn Subject,
    p: ProjectId,
    task: NewTask,
    uid: uuid::Uuid,
) -> Result<Value> {
    title_valid(&task.title)?;
    if task.buckets.len() > 1
        || task.project_id.is_some_and(|id| id != p && id.0 != 0)
        || !color_valid(&task.hex_color)
        || !(0..=5).contains(&task.priority)
        || !(0.0..=1.0).contains(&task.percent_done)
    {
        return Err(Problem::invalid());
    }
    let description = clean(task.description).await?;
    let views = lanes(&mut *tx, p).await?;
    let mut selected = task
        .buckets
        .first()
        .map(|dest| (dest.project_view_id, dest.id));
    if task.bucket_id != 0 {
        let b = BucketId(task.bucket_id);
        let v = sqlx::query_scalar::<_, ViewId>("SELECT project_view_id FROM buckets WHERE id=$1")
            .bind(b)
            .fetch_optional(&mut *tx)
            .await?
            .ok_or_else(Problem::no_bucket)?;
        if selected.is_some_and(|given| given != (v, b)) {
            return Err(Problem::invalid());
        }
        selected = Some((v, b));
    }
    if let Some((v, b)) = selected {
        if !views.iter().any(|lane| lane.id == v) {
            return Err(Problem::no_view());
        }
        check_capacity(&mut *tx, v, b, p, TaskId(0)).await?;
    }
    let done = task.done
        || views
            .iter()
            .any(|lane| lane.done_id.0 > 0 && Some((lane.id, lane.done_id)) == selected);
    let index=sqlx::query_scalar::<_,i64>("INSERT INTO project_task_counters(project_id,last_index)
        SELECT $1,1+greatest(coalesce((SELECT max(index) FROM tasks WHERE project_id=$1),0),
                            coalesce((SELECT max(index) FROM task_index_aliases WHERE project_id=$1),0))
        ON CONFLICT(project_id) DO UPDATE SET last_index=project_task_counters.last_index+1 RETURNING last_index")
        .bind(p).fetch_one(&mut *tx).await?;
    let id:TaskId=sqlx::query_scalar("INSERT INTO tasks(title,description,project_id,done,done_at,repeat_after,
            priority,hex_color,percent_done,index,uid,created,updated,created_by_id)
        VALUES ($1,$2,$3,$4,CASE WHEN $4 THEN now() END,0,$5,$6,$7,$8,$9,now(),now(),$10) RETURNING id")
        .bind(task.title).bind(&description).bind(p).bind(done)
        .bind(task.priority).bind(task.hex_color).bind(task.percent_done).bind(index)
        .bind(uid.to_string()).bind(actor.id()).fetch_one(&mut *tx).await?;
    task.schedule
        .save(&mut *tx, id, task.repeat_after, task.repeat_mode)
        .await?;
    let mut assigned = Vec::new();
    for lane in views {
        let target = if done && lane.done_id.0 > 0 {
            lane.done_id
        } else {
            selected
                .filter(|(v, _)| *v == lane.id)
                .map(|(_, b)| b)
                .unwrap_or(lane.default_id)
        };
        set_lane(&mut *tx, lane.id, target, p, id).await?;
        assigned.push(json!({"id":target,"project_view_id":lane.id}));
    }
    let positions = ordering::prepend(&mut *tx, p, id).await?;
    if actor.id() > 0 {
        crate::notifications::subscriptions::implicit(&mut *tx, id, p, &[actor.id()]).await?;
    }
    crate::notifications::events::described(tx, actor, p, id, &description, true).await?;
    let mut item = tasks::one(&mut *tx, actor, id).await?;
    item["positions"] = positions.into();
    item["assignees"] = json!([]);
    item["related_tasks"] = Value::Null;
    if !assigned.is_empty() {
        item["buckets"] = assigned.into();
    }
    Ok(item)
}

pub(crate) async fn clean(body: String) -> Result<String> {
    if body.is_empty() {
        return Ok(body);
    }
    if body.len() > 1_000_000 {
        return Err(Problem::invalid());
    }
    tokio::task::spawn_blocking(move || {
        ammonia::Builder::new()
            .add_tags(["mention-user"])
            .add_tag_attributes("mention-user", ["data-id", "data-label"])
            .add_tag_attributes("blockquote", ["data-comment-id"])
            .clean(&body)
            .to_string()
    })
    .await
    .map_err(|_| Problem::invalid())
}

async fn mark(
    app: &Application,
    actor: &dyn Subject,
    conn: &mut PgConnection,
    id: TaskId,
    p: ProjectId,
    done: bool,
    source: Option<ViewId>,
) -> Result<Option<BucketId>> {
    let (recurring, routine) = sqlx::query_as::<_, (bool, bool)>(
        "SELECT coalesce(repeat_after,0)>0 OR repeat_mode=1,
        EXISTS(SELECT 1 FROM task_routines WHERE task_id=$1 AND enabled) FROM tasks WHERE id=$1",
    )
    .bind(id)
    .fetch_one(&mut *conn)
    .await?;
    if routine {
        return Err(tasks::routine::incompatible());
    }
    if done && recurring {
        return repeat::complete(app, conn, actor, id, p, source).await;
    }
    for lane in lanes(conn, p).await? {
        if Some(lane.id) == source || lane.done_id.0 == 0 || (!done && source.is_some()) {
            continue;
        }
        let current = sqlx::query_scalar::<_, BucketId>(
            "SELECT bucket_id FROM task_buckets WHERE task_id=$1 AND project_view_id=$2",
        )
        .bind(id)
        .bind(lane.id)
        .fetch_optional(&mut *conn)
        .await?;
        if done && current != Some(lane.done_id) {
            set_lane(conn, lane.id, lane.done_id, p, id).await?;
        }
        if !done && current == Some(lane.done_id) {
            set_lane(conn, lane.id, lane.default_id, p, id).await?;
        }
    }
    sqlx::query("UPDATE tasks SET done=$2,done_at=CASE WHEN $2 THEN now() END,updated=clock_timestamp() WHERE id=$1")
      .bind(id).bind(done).execute(conn).await?;
    Ok(None)
}

#[derive(Deserialize)]
pub struct Move {
    task_id: TaskId,
    from_bucket_id: Option<BucketId>,
    expected_done_at: Option<String>,
    before_task_id: Option<TaskId>,
}
pub async fn move_card(
    State(app): State<Application>,
    actor: SharedActor,
    Path((p, v, b)): Path<(ProjectId, ViewId, BucketId)>,
    Json(req): Json<Move>,
) -> Result<Json<Value>> {
    let id = req.task_id;
    let (mut tx, _) = begin_task(&app, &actor, id, Some(p)).await?;
    let lane = board::manual(&mut tx, p, v).await?;
    let (from, done, done_at) =
        sqlx::query_as::<_, (Option<BucketId>, bool, Option<chrono::NaiveDateTime>)>(
            "SELECT b.bucket_id,coalesce(t.done,false),t.done_at FROM tasks t
        LEFT JOIN task_buckets b ON b.task_id=t.id AND b.project_view_id=$2 WHERE t.id=$1",
        )
        .bind(id)
        .bind(v)
        .fetch_one(&mut *tx)
        .await?;
    let mut result = json!({"bucket_id":b,"project_view_id":v,"task_id":id,"repeat_return_mode":"","repeat_return_bucket_id":0,"task":null,"bucket":null});
    if req.from_bucket_id.is_some() && req.from_bucket_id != from {
        return Err(Problem::conflict());
    }
    if req
        .expected_done_at
        .is_some_and(|expected| expected != crate::query::stamp(done_at))
    {
        return Err(Problem::conflict());
    }
    let mut returned = None;
    if from != Some(b) {
        if lane.done_id.0 > 0 && b == lane.done_id && !done {
            returned = mark(&app, &actor, &mut tx, id, p, true, Some(v)).await?;
        } else if from == Some(lane.done_id) && done {
            mark(&app, &actor, &mut tx, id, p, false, Some(v)).await?;
        }
        if returned.is_none() {
            set_lane(&mut tx, v, b, p, id).await?;
        }
    }
    if let Some(before) = req.before_task_id.filter(|_| returned.is_none()) {
        result["position"] = ordering::insert_before(&mut tx, p, v, b, id, before)
            .await?
            .into();
    }
    if from != Some(b) || req.before_task_id.is_some() {
        result["task"] = tasks::one(&mut tx, &actor, id).await?;
        let actual = returned.unwrap_or(b);
        result["bucket_id"] = json!(actual);
        result["bucket"] = board::bucket(&mut tx, p, v, actual).await?;
    }
    tx.commit().await?;
    Ok(app.envelope("TaskBucket", result))
}

pub async fn patch(
    State(app): State<Application>,
    actor: SharedActor,
    Path(id): Path<TaskId>,
    Json(ops): Json<Vec<Op>>,
) -> Result<Json<Value>> {
    let (mut tx, p) = begin_task(&app, &actor, id, None).await?;
    let item = apply_patch(&app, &mut tx, &actor, id, p, ops).await?;
    tx.commit().await?;
    Ok(app.envelope("Task", item))
}

pub(crate) async fn apply_patch(
    app: &Application,
    tx: &mut PgConnection,
    actor: &dyn Subject,
    id: TaskId,
    p: ProjectId,
    ops: Vec<Op>,
) -> Result<Value> {
    if ops.is_empty() || ops.len() > 64 {
        return Err(Problem::invalid());
    }
    let mut task = tasks::one(tx, actor, id).await?;
    let old_done = task["done"].as_bool().ok_or_else(Problem::invalid)?;
    let initial_fav = task["is_favorite"].as_bool().ok_or_else(Problem::invalid)?;
    let mut content_change = false;
    let mut new_cover = None;
    let mut reschedule = false;
    let mut description = None;
    for op in ops {
        let key = op.path.strip_prefix('/').ok_or_else(Problem::invalid)?;
        if op.op == "test" {
            // JSON has a single numeric type. JS encodes progress 0.0 as 0.
            let equal_progress = key == "percent_done"
                && op.value.as_f64().is_some()
                && task[key].as_f64() == op.value.as_f64();
            if !equal_progress && task.get(key) != Some(&op.value) {
                return Err(Problem::conflict());
            }
            continue;
        }
        if !matches!(op.op.as_str(), "add" | "replace") {
            return Err(Problem::unsupported());
        }
        content_change |= key != "is_favorite";
        match key {
            "is_favorite" if op.value.is_boolean() => {}
            "cover_image_attachment_id" => {
                new_cover = Some(
                    op.value
                        .as_i64()
                        .filter(|v| *v >= 0)
                        .ok_or_else(Problem::invalid)?,
                );
            }
            "title" => title_valid(op.value.as_str().ok_or_else(Problem::invalid)?)?,
            "description" => {
                description =
                    Some(clean(op.value.as_str().ok_or_else(Problem::invalid)?.to_string()).await?)
            }
            "repeat_after" | "repeat_mode" if !op.value.is_i64() => return Err(Problem::invalid()),
            key if schedule::field(key) => {
                reschedule = true;
            }
            "done" if op.value.is_boolean() => {}
            "priority" if op.value.as_i64().is_some_and(|n| (0..=5).contains(&n)) => {}
            "percent_done" if op.value.as_f64().is_some_and(|n| (0.0..=1.0).contains(&n)) => {}
            "hex_color" if op.value.as_str().is_some_and(color_valid) => {}
            _ => return Err(Problem::unsupported()),
        }
        task[key] = op.value;
    }
    if let Some(cover) = new_cover.filter(|id| *id != 0) {
        crate::drive::validate_cover(app, tx, id, cover).await?;
    }
    let favorite = task["is_favorite"].as_bool().ok_or_else(Problem::invalid)?;
    if favorite != initial_fav {
        if actor.human().is_none() {
            return Err(Problem::denied());
        }
        let statement = if favorite {
            "INSERT INTO favorites(entity_id,user_id,kind) VALUES($1,$2,1) ON CONFLICT DO NOTHING"
        } else {
            "DELETE FROM favorites WHERE entity_id=$1 AND user_id=$2 AND kind=1"
        };
        sqlx::query(statement)
            .bind(id)
            .bind(actor.id())
            .execute(&mut *tx)
            .await?;
    }
    if !content_change {
        return Ok(task);
    }
    let done = task["done"].as_bool().ok_or_else(Problem::invalid)?;
    if reschedule {
        let dates: schedule::Schedule =
            serde_json::from_value(task.clone()).map_err(|_| Problem::invalid())?;
        dates
            .save(
                tx,
                id,
                task["repeat_after"].as_i64().unwrap_or(0),
                task["repeat_mode"].as_i64().unwrap_or(0),
            )
            .await?;
    }
    sqlx::query("UPDATE tasks SET title=$2,priority=$3,percent_done=$4,hex_color=$5,description=coalesce($6,description),cover_image_attachment_id=coalesce($7,cover_image_attachment_id),updated=clock_timestamp() WHERE id=$1")
      .bind(id).bind(task["title"].as_str()).bind(task["priority"].as_i64()).bind(task["percent_done"].as_f64())
      .bind(task["hex_color"].as_str()).bind(&description).bind(new_cover).execute(&mut *tx).await?;
    if let Some(text) = description.as_deref() {
        crate::notifications::events::described(tx, actor, p, id, text, false).await?;
    }
    if done != old_done {
        mark(app, actor, tx, id, p, done, None).await?;
    }
    tasks::one(tx, actor, id).await
}

/// Top-level scalar JSON Patch for resources with no editable nested fields.
/// Read-only fields and unknown operations are rejected before applying edits.
pub(crate) fn scalar_patch(mut fields: Value, ops: Vec<Op>) -> Result<Value> {
    if ops.is_empty() || ops.len() > 64 {
        return Err(Problem::invalid());
    }
    for op in ops {
        let name = op.path.strip_prefix('/').ok_or_else(Problem::invalid)?;
        let slot = fields.get_mut(name).ok_or_else(Problem::invalid)?;
        match op.op.as_str() {
            "test" if *slot != op.value => return Err(Problem::conflict()),
            "test" => {}
            "add" | "replace" if !op.value.is_array() && !op.value.is_object() => *slot = op.value,
            _ => return Err(Problem::invalid()),
        }
    }
    Ok(fields)
}
