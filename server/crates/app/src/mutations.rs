use crate::access::TaskEvent;
use crate::object::NamedJson;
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
mod rich_text;
pub(crate) use rich_text::checklists;
mod insertion;
pub(crate) use insertion::create_batch;
mod ordering;
mod replace;
mod transfer;
pub(crate) use replace::{lock_many, replace, update_batch};
pub(crate) use transfer::move_to as transfer_in;
mod repeat;
pub(crate) mod schedule;
pub(crate) mod targets;
pub use ordering::position;
pub(crate) use repeat::{
    apply_policy, inspect_policy, patch as patch_policy, read as read_policy,
    saved_destination as repeat_destination, update as update_policy,
};

#[derive(Clone, Deserialize)]
pub struct Op {
    pub(crate) op: String,
    pub(crate) path: String,
    #[serde(default)]
    pub(crate) value: Value,
}
// Only single-field HTTP edits use the .81 no-op status. Never abort a
// bulk edit, an agent transaction or a precondition test because one field
// was already current. Callers must acquire the resource write lock first.
pub(crate) fn description_edit(ops: &[Op]) -> Option<&str> {
    if let [op] = ops
        && matches!(op.op.as_str(), "add" | "replace")
        && op.path == "/description"
    {
        return op.value.as_str();
    }
    None
}
async fn occupancy(
    conn: &mut PgConnection,
    v: ViewId,
    b: BucketId,
    p: ProjectId,
    id: TaskId,
) -> Result<(i64, i64)> {
    sqlx::query_as::<_,(i64,i64)>(r#"SELECT coalesce(b."limit",0),
        (SELECT count(*) FROM task_buckets tb JOIN tasks t ON t.id=tb.task_id AND t.deleted_at IS NULL
          WHERE tb.project_view_id=$1 AND tb.bucket_id=$2 AND t.project_id=$3 AND tb.task_id<>$4)
        FROM buckets b JOIN project_views pv ON pv.id=b.project_view_id AND pv.project_id=$3
        WHERE b.project_view_id=$1 AND b.id=$2 FOR UPDATE OF b"#)
        .bind(v).bind(b).bind(p).bind(id).fetch_optional(conn).await?.ok_or_else(Problem::no_bucket)
}
pub(crate) async fn check_capacity(
    conn: &mut PgConnection,
    v: ViewId,
    b: BucketId,
    p: ProjectId,
    id: TaskId,
) -> Result<()> {
    require_capacity(occupancy(conn, v, b, p, id).await?, 1)
}
pub(crate) fn require_capacity((cap, count): (i64, i64), needed: i64) -> Result<()> {
    if cap > 0 && needed > cap - count {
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

/// The caller holds the project and task locks. A change to a related row
/// must invalidate incremental task reads and the CalDAV collection clock.
/// Emit one task.updated through the existing outbox trigger. A project
/// clock bump by itself does not represent a second project edit.
pub(crate) async fn sync_task_links(db: &mut PgConnection, id: TaskId) -> Result<()> {
    let (project, capture) = sqlx::query_as::<_,(ProjectId,bool)>(
        "UPDATE tasks SET updated=clock_timestamp() WHERE id=$1 AND deleted_at IS NULL
         RETURNING project_id, coalesce(current_setting('astering.capture_hooks',true)='on', false)"
    ).bind(id).fetch_optional(&mut *db).await?.ok_or_else(Problem::no_task)?;
    if capture {
        sqlx::query("SET LOCAL astering.capture_hooks='off'")
            .execute(&mut *db)
            .await?;
    }
    sqlx::query("UPDATE projects SET updated=clock_timestamp() WHERE id=$1")
        .bind(project)
        .execute(&mut *db)
        .await?;
    if capture {
        sqlx::query("SET LOCAL astering.capture_hooks='on'")
            .execute(&mut *db)
            .await?;
    }
    Ok(())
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
    is_favorite: bool,
    #[serde(default)]
    cover_image_attachment_id: i64,
    #[serde(default, deserialize_with = "crate::object::array")]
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
    crate::markup::Payload(task): crate::markup::Payload<NewTask>,
) -> Result<(StatusCode, Json<Value>)> {
    let mut tx = app.write(&actor, p).await?;
    let item = create_in(&mut tx, &actor, p, task, uuid::Uuid::new_v4()).await?;
    tx.commit().await?;
    if let Some(id) = item["id"].as_i64() {
        app.audit(&actor, TaskEvent::Created(id));
    }
    Ok((StatusCode::CREATED, app.envelope("Task", item)))
}

pub(crate) async fn create_in(
    tx: &mut PgConnection,
    actor: &dyn Subject,
    p: ProjectId,
    task: NewTask,
    uid: impl ToString,
) -> Result<Value> {
    if task.project_id.is_some_and(|id| id != p && id.0 != 0) {
        return Err(Problem::invalid());
    }
    insertion::insert(tx, actor, p, vec![task], Some(uid.to_string()))
        .await
        .map_err(|e| e.1)?
        .pop()
        .ok_or_else(Problem::conflict)
}

pub(crate) async fn clean(body: String) -> Result<String> {
    if body.is_empty() {
        return Ok(body);
    }
    if body.len() > 1_000_000 || body.contains('\0') {
        return Err(Problem::invalid());
    }
    tokio::task::spawn_blocking(move || {
        checklists()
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
    if done {
        for row in targets::completion(conn, id, p, source).await? {
            set_lane(conn, row.view, row.target, p, id).await?;
        }
    } else if source.is_none() {
        // Reopening via the task editor also resets other Done columns.
        // Reopening from a board only changes that source column.
        for lane in lanes(conn, p).await? {
            if lane.done_id.0 == 0 {
                continue;
            }
            let current = sqlx::query_scalar::<_, BucketId>(
                "SELECT bucket_id FROM task_buckets WHERE task_id=$1 AND project_view_id=$2",
            )
            .bind(id)
            .bind(lane.id)
            .fetch_optional(&mut *conn)
            .await?;
            if current == Some(lane.done_id) {
                set_lane(conn, lane.id, lane.default_id, p, id).await?;
            }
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
    NamedJson(raw): NamedJson<Value>,
) -> Result<Json<Value>> {
    let fields = raw.as_object().ok_or_else(Problem::invalid)?;
    if fields.keys().any(|key| {
        !matches!(
            key.as_str(),
            "$schema"
                | "task_id"
                | "bucket_id"
                | "project_view_id"
                | "repeat_return_mode"
                | "repeat_return_bucket_id"
                | "from_bucket_id"
                | "expected_done_at"
                | "before_task_id"
                | "bucket"
                | "task"
        )
    }) || ["bucket", "task"]
        .iter()
        .any(|k| fields.get(*k).is_some_and(|v| !v.is_null()))
    {
        return Err(Problem::invalid());
    }
    let req: Move = serde_json::from_value(raw).map_err(|_| Problem::invalid())?;
    let id = req.task_id;
    let mut tx = begin_move(&app, &actor, id, p).await?;

    let result = move_in(&app, &actor, &mut tx, (p, v, b), req).await?;
    tx.commit().await?;
    if result["task"].is_object() {
        app.audit(&actor, TaskEvent::Updated(id.0));
    }
    Ok(app.envelope("TaskBucket", result))
}
/// Never use a saved filter's ownership to authorize a task write.
pub(crate) async fn begin_move(
    app: &Application,
    actor: &dyn Subject,
    id: TaskId,
    p: ProjectId,
) -> Result<Tx> {
    if p.0 < -1 {
        board::saved::owner(actor)?;
    }
    let (mut tx, _) = begin_task(app, actor, id, (p.0 >= -1).then_some(p)).await?;
    if p.0 < -1 {
        board::saved::lock(&mut tx, actor, p).await?;
    }
    Ok(tx)
}
/// Caller holds project/ancestor and task locks via begin_move.
pub(crate) async fn move_in(
    app: &Application,
    actor: &dyn Subject,
    db: &mut PgConnection,
    (p, v, b): (ProjectId, ViewId, BucketId),
    req: Move,
) -> Result<Value> {
    let id = req.task_id;
    let lane = board::manual(db, p, v).await?;
    let saved = if p.0 < -1 {
        Some(board::saved::members(app, actor, db, p, v).await?)
    } else {
        None
    };
    let (stored, done, done_at) =
        sqlx::query_as::<_, (Option<BucketId>, bool, Option<chrono::NaiveDateTime>)>(
            "SELECT b.bucket_id,coalesce(t.done,false),t.done_at FROM tasks t
        LEFT JOIN task_buckets b ON b.task_id=t.id AND b.project_view_id=$2 WHERE t.id=$1",
        )
        .bind(id)
        .bind(v)
        .fetch_one(&mut *db)
        .await?;
    let (actual, from) = match saved.as_ref() {
        Some(members) => {
            let (project, source) = members.require(id)?;
            (project, Some(source))
        }
        None => (p, stored),
    };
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
            returned = mark(app, actor, db, id, actual, true, Some(v)).await?;
            // Recurring completion updates the task's real boards. The
            // optional source board is private and has a distinct policy.
            if saved.is_some() {
                returned =
                    repeat::saved_destination(db, id, &lane, from.ok_or_else(Problem::no_bucket)?)
                        .await?;
            }
        } else if from == Some(lane.done_id) && done {
            mark(app, actor, db, id, actual, false, Some(v)).await?;
        }
    }
    if let Some(members) = saved.as_ref() {
        let target = returned.unwrap_or(b);
        if from != Some(target) {
            let limit = board::bucket(db, p, v, target).await?["limit"]
                .as_i64()
                .unwrap_or_default();
            require_capacity((limit, members.count(target)), 1)?;
        }
        if stored != Some(target) {
            set_lane(db, v, target, p, id).await?;
        }
    } else if from != Some(b) && returned.is_none() {
        set_lane(db, v, b, p, id).await?;
    }
    if let Some(before) = req.before_task_id.filter(|_| returned.is_none()) {
        result["position"] = ordering::insert_before(db, p, v, b, id, before, saved.as_ref())
            .await?
            .into();
    }
    if from != Some(b) || req.before_task_id.is_some() {
        result["task"] = tasks::one(db, actor, id).await?;
        let actual = returned.unwrap_or(b);
        result["bucket_id"] = json!(actual);
        result["bucket"] = board::bucket(db, p, v, actual).await?;
        if saved.is_some() {
            board::saved::members(app, actor, db, p, v)
                .await?
                .fill(std::slice::from_mut(&mut result["bucket"]));
        }
    }
    Ok(result)
}

pub async fn patch(
    State(app): State<Application>,
    actor: SharedActor,
    Path(id): Path<TaskId>,
    crate::partial::Edits(ops): crate::partial::Edits,
) -> Result<Json<Value>> {
    if ops.len() > 64 {
        return Err(Problem::invalid());
    }
    if ops
        .iter()
        .any(|op| op.path == "/project_id" && op.op != "test")
    {
        return Ok(app.envelope("Task", transfer::patch(&app, &actor, id, ops).await?));
    }
    let (mut tx, p) = begin_task(&app, &actor, id, None).await?;
    if let Some(text) = description_edit(&ops)
        && sqlx::query_scalar::<_, bool>(
            "SELECT coalesce(description,'')=$2 FROM tasks WHERE id=$1",
        )
        .bind(id)
        .bind(text)
        .fetch_one(&mut *tx)
        .await?
    {
        return Err(Problem::unchanged());
    }
    let updated = ops.iter().any(|op| op.op != "test");
    let item = apply_patch(&app, &mut tx, &actor, id, p, ops).await?;
    tx.commit().await?;
    if updated {
        app.audit(&actor, TaskEvent::Updated(id.0));
    }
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
