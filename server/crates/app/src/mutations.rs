use crate::access::TaskEvent;
use crate::object::NamedJson;
use crate::{
    Application, Problem, Result,
    access::{BucketId, ProjectId, SharedActor, Subject, TaskId, Tx, ViewId},
    board::{self, LaneView},
    filters, tasks,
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
mod creation;
mod insertion;
mod task_input;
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
    // The .81 last-updated listener locks tasks before projects. Never wait
    // for such a task while holding the project. Each attempt rechecks the
    // original scope, actor and grants, before any business write is made.
    retry_task_lock(|| async {
        let mut tx = app.write(actor, p).await?;
        let actual = sqlx::query_scalar::<_, ProjectId>(
            "SELECT project_id FROM tasks WHERE id=$1 AND deleted_at IS NULL FOR UPDATE SKIP LOCKED",
        )
        .bind(id)
        .fetch_optional(&mut *tx)
        .await?;
        if actual == Some(p) {
            return Ok(Some((tx, p)));
        }
        // A non-locking read distinguishes a busy row from deletion or a
        // move. Only a busy row in the same project qualifies for retry.
        let visible = match actual {
            Some(project) => Ok(project),
            None => tasks::project_id(&mut tx, id).await,
        };
        tx.rollback().await?;
        if visible? != p {
            return Err(Problem::conflict());
        }
        Ok(None)
    })
    .await
}

async fn retry_task_lock<T, F: Future<Output = Result<Option<T>>>>(
    mut attempt: impl FnMut() -> F,
) -> Result<T> {
    use tokio::time::{Duration, sleep, timeout};
    if let Some(value) = attempt().await? {
        return Ok(value);
    }
    timeout(Duration::from_secs(2), async {
        for millis in [5, 10, 20, 40, 80, 160, 320, 640] {
            sleep(Duration::from_millis(millis)).await;
            if let Some(value) = attempt().await? {
                return Ok(value);
            }
        }
        Err(Problem::conflict())
    })
    .await
    .map_err(|_| Problem::conflict())?
}

/// The caller holds the project and task locks. A change to a related row
/// must invalidate incremental task reads and the CalDAV collection clock.
/// Emit one task.updated through the existing outbox trigger. A project
/// clock bump by itself does not represent a second project edit.
/// Application::prepare sets capture_hooks on every pooled connection. Use
/// the single-argument form here and below so 9.5 can execute these writes.
pub(crate) async fn sync_task_links(db: &mut PgConnection, id: TaskId) -> Result<()> {
    let (project, capture) = sqlx::query_as::<_, (ProjectId, bool)>(
        "UPDATE tasks SET updated=clock_timestamp() WHERE id=$1 AND deleted_at IS NULL
         RETURNING project_id, pg_catalog.current_setting('astering.capture_hooks')='on'",
    )
    .bind(id)
    .fetch_optional(&mut *db)
    .await?
    .ok_or_else(Problem::no_task)?;
    if capture {
        sqlx::query("SET LOCAL astering.capture_hooks='off'")
            .execute(&mut *db)
            .await?;
    }
    sync_project_clock(db, project, capture).await
}

/// Comments and attachments have their own events. Do not turn maintenance
/// writes into additional task, project or comment edits. Preserve a caller
/// that has already disabled capture, and never change session defaults.
pub(crate) async fn pause_clock_hooks(db: &mut PgConnection) -> Result<bool> {
    Ok(sqlx::query(
        "SELECT pg_catalog.set_config('astering.capture_hooks','off',true)
         WHERE pg_catalog.current_setting('astering.capture_hooks')='on'",
    )
    .fetch_optional(db)
    .await?
    .is_some())
}

pub(crate) async fn sync_task_activity(db: &mut PgConnection, id: TaskId) -> Result<()> {
    let capture = pause_clock_hooks(db).await?;
    let project = sqlx::query_scalar(
        "UPDATE tasks SET updated=clock_timestamp() WHERE id=$1 AND deleted_at IS NULL
         RETURNING project_id",
    )
    .bind(id)
    .fetch_optional(&mut *db)
    .await?
    .ok_or_else(Problem::no_task)?;
    sync_project_clock(db, project, capture).await
}

pub(crate) async fn sync_project_clock(
    db: &mut PgConnection,
    project: ProjectId,
    capture: bool,
) -> Result<()> {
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
    #[serde(skip)]
    assignees: Vec<i64>,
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
    headers: axum::http::HeaderMap,
    crate::markup::Payload(data): crate::markup::Payload<Value>,
) -> Result<(StatusCode, Json<Value>)> {
    let mut tx = app.write(&actor, p).await?;
    let ticket = match creation::admit(
        &mut tx,
        &actor,
        p,
        &headers,
        std::slice::from_ref(&data),
        false,
    )
    .await?
    {
        creation::Admission::Create(ticket) => ticket,
        creation::Admission::Replay(mut tasks) => {
            let item = tasks.pop().ok_or_else(Problem::conflict)?;
            tx.commit().await?;
            return Ok((StatusCode::CREATED, app.envelope("Task", item)));
        }
    };
    let task = task_input::draft(data, p)?;
    let item = create_in(&mut tx, &actor, p, task, uuid::Uuid::new_v4()).await?;
    let id = item["id"].as_i64().ok_or_else(Problem::conflict)?;
    filters::sync_tasks(&mut tx, &app, &[id], &[p.0]).await?;
    if let Some(ticket) = ticket {
        ticket.confirm(&mut tx, std::slice::from_ref(&item)).await?;
    }
    tx.commit().await?;
    task_input::audit(&app, &actor, &item);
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
    let (mut tx, saved_filters) = begin_move(&app, &actor, id, p).await?;

    let result = move_in(&app, &actor, &mut tx, (p, v, b), req, &saved_filters).await?;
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
) -> Result<(Tx, Vec<i64>)> {
    let owner = (p.0 < -1).then(|| board::saved::owner(actor)).transpose()?;
    let (mut tx, actual) = begin_task(app, actor, id, (p.0 >= -1).then_some(p)).await?;
    let saved_filters = if let Some(owner) = owner {
        // A move originating on a private filter must acquire the full set
        // in order before it takes its source lock. Other real projects may
        // be moving a task through another private view at the same time.
        let locked =
            filters::lock_for_projects(&mut tx, &[actual.0], Some((p, owner)), &[]).await?;
        board::saved::lock(&mut tx, actor, p).await?;
        locked
    } else {
        Vec::new()
    };
    Ok((tx, saved_filters))
}
/// Caller holds project/ancestor and task locks via begin_move.
pub(crate) async fn move_in(
    app: &Application,
    actor: &dyn Subject,
    db: &mut PgConnection,
    (p, v, b): (ProjectId, ViewId, BucketId),
    req: Move,
    saved_filters: &[i64],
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
    let mut updated_completion = false;
    if from != Some(b) {
        if lane.done_id.0 > 0 && b == lane.done_id && !done {
            returned = mark(app, actor, db, id, actual, true, Some(v)).await?;
            updated_completion = true;
            // Recurring completion updates the task's real boards. The
            // optional source board is private and has a distinct policy.
            if saved.is_some() {
                returned =
                    repeat::saved_destination(db, id, &lane, from.ok_or_else(Problem::no_bucket)?)
                        .await?;
            }
        } else if from == Some(lane.done_id) && done {
            mark(app, actor, db, id, actual, false, Some(v)).await?;
            updated_completion = true;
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
    if updated_completion {
        if saved.is_some() {
            filters::sync_tasks_locked(db, app, &[id.0], &[actual.0], saved_filters, Some(v))
                .await?;
        } else {
            filters::sync_tasks(db, app, &[id.0], &[actual.0]).await?;
        }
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
    let updated = ops.iter().any(|op| op.op != "test");
    let mut changes = HttpChanges::default();
    let item = apply_edits(&app, &mut tx, &actor, id, p, ops, Some(&mut changes)).await?;
    if updated {
        filters::sync_tasks(&mut tx, &app, &[id.0], &[p.0]).await?;
    }
    tx.commit().await?;
    for event in changes.assignments {
        app.audit(&actor, event);
    }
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
    let item = apply_batch_patch(app, tx, actor, id, p, ops).await?;
    filters::sync_tasks(tx, app, &[id.0], &[p.0]).await?;
    Ok(item)
}

/// A batch synchronizes saved placements once after all its field edits.
pub(crate) async fn apply_batch_patch(
    app: &Application,
    tx: &mut PgConnection,
    actor: &dyn Subject,
    id: TaskId,
    p: ProjectId,
    ops: Vec<Op>,
) -> Result<Value> {
    apply_edits(app, tx, actor, id, p, ops, None).await
}

#[derive(Default)]
struct HttpChanges {
    moved: bool,
    assignments: Vec<TaskEvent>,
}

async fn apply_edits(
    app: &Application,
    tx: &mut PgConnection,
    actor: &dyn Subject,
    id: TaskId,
    p: ProjectId,
    ops: Vec<Op>,
    http: Option<&mut HttpChanges>,
) -> Result<Value> {
    if ops.len() > 64 || ops.is_empty() && http.is_none() {
        return Err(Problem::invalid());
    }
    let mut task = tasks::one(tx, actor, id).await?;
    let original = http
        .as_ref()
        .is_some_and(|update| !update.moved)
        .then(|| task.clone());
    let mut members = false;
    let old_done = task["done"].as_bool().ok_or_else(Problem::invalid)?;
    let initial_fav = task["is_favorite"].as_bool().ok_or_else(Problem::invalid)?;
    let mut content_change = false;
    let mut new_cover = None;
    let mut reschedule = false;
    let mut description = None;
    for mut op in ops {
        let key = op.path.strip_prefix('/').ok_or_else(Problem::invalid)?;
        if http.is_some() && (key == "assignees" || key.starts_with("assignees/")) {
            task_input::edit_assignees(&mut task, &op)?;
            members |= op.op != "test";
            content_change |= members;
            continue;
        }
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
        if http.is_some()
            && (op.op == "remove"
                || matches!(op.op.as_str(), "replace" | "add") && op.value.is_null())
        {
            op.value = replace::fallback(key);
        } else if !matches!(op.op.as_str(), "add" | "replace") {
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
            "priority" if op.value.is_i64() => {}
            "percent_done" => {
                op.value = json!(op.value.as_f64().ok_or_else(Problem::invalid)?);
            }
            "hex_color" => {
                op.value = json!(task_input::color(
                    op.value.as_str().ok_or_else(Problem::invalid)?
                )?);
            }
            _ => return Err(Problem::invalid()),
        }
        task[key] = op.value;
    }
    // Only the standalone PATCH route returns 304. A no-op field in a
    // batch, transfer or assistant transaction must not abort other edits.
    if original.as_ref() == Some(&task) {
        return Err(Problem::unchanged());
    }
    if members && let Some(changes) = http {
        let people = task_input::assignees(&task["assignees"])?;
        changes.assignments =
            tasks::assignees::assign_during_edit(tx, p, id, actor, &people, true).await?;
        if !changes.moved {
            task_input::validate_destination(tx, p, &[id.0]).await?;
        }
    }
    if let Some(cover) = new_cover.filter(|id| *id != 0) {
        crate::drive::validate_cover(app, tx, id, cover).await?;
    }
    if let Some(text) = description {
        description = Some(crate::drive::current_images(app, tx, id, text).await?);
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

#[cfg(test)]
mod task_lock_tests {
    use super::*;
    #[tokio::test]
    async fn only_retry_a_busy_row_and_never_repeat_an_error() {
        let mut calls = 0;
        let result = retry_task_lock(|| {
            calls += 1;
            std::future::ready(match calls {
                1 => Ok(None),
                2 => Err(Problem::conflict()),
                _ => Ok(Some(())),
            })
        })
        .await;
        assert!(matches!(
            result,
            Err(Problem::Request(StatusCode::CONFLICT, ..))
        ));
        assert_eq!(calls, 2);
    }
}
