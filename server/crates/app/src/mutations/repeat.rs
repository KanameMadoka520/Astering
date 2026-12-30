// Recurrence is an atomic transition on an existing task. The source lane
// must remain visible to the policy until after its destination is resolved.
use super::*;
use crate::object::NamedJson;
use chrono::Utc;
use lol_html::{Settings, element, rewrite_str};

#[derive(Deserialize)]
pub(crate) struct Policy {
    repeat_return_mode: String,
    #[serde(default)]
    repeat_return_bucket_id: i64,
}

impl Policy {
    fn payload(&self, id: TaskId, v: ViewId) -> Value {
        json!({"task_id":id,"project_view_id":v,"repeat_return_mode":self.repeat_return_mode,"repeat_return_bucket_id":self.repeat_return_bucket_id})
    }
}
async fn current(db: &mut PgConnection, id: TaskId, v: ViewId) -> Result<(BucketId, Policy)> {
    let (b,mode,target)=sqlx::query_as::<_,(BucketId,String,i64)>(
        "SELECT bucket_id,coalesce(nullif(repeat_return_mode,''),'default'),coalesce(repeat_return_bucket_id,0)
         FROM task_buckets WHERE task_id=$1 AND project_view_id=$2")
        .bind(id).bind(v).fetch_optional(db).await?.unwrap_or_else(||(BucketId(0),"default".into(),0));
    Ok((
        b,
        Policy {
            repeat_return_mode: mode,
            repeat_return_bucket_id: target,
        },
    ))
}
pub(crate) async fn inspect_policy(db: &mut PgConnection, id: TaskId, v: ViewId) -> Result<Value> {
    let (b, policy) = current(db, id, v).await?;
    let mut row = policy.payload(id, v);
    row["bucket_id"] = json!(b);
    Ok(row)
}
fn invalid_policy(message: &'static str) -> Problem {
    Problem::Request(StatusCode::UNPROCESSABLE_ENTITY, 2002, message)
}

fn policy_input(raw: Value) -> Result<Policy> {
    let fields = raw.as_object().ok_or_else(Problem::invalid)?;
    if fields.keys().any(|k| {
        !matches!(
            k.as_str(),
            "$schema"
                | "task_id"
                | "project_view_id"
                | "repeat_return_mode"
                | "repeat_return_bucket_id"
        )
    }) {
        return Err(Problem::invalid());
    }
    // A round trip may contain read-only IDs. Only the path chooses the
    // task and view. Assistant plans use their own verified argument schema.
    if !fields.contains_key("repeat_return_mode") {
        return Err(invalid_policy("Use default, keep, or bucket."));
    }
    let input: Policy = serde_json::from_value(raw).map_err(|_| Problem::invalid())?;
    if !matches!(
        input.repeat_return_mode.as_str(),
        "default" | "keep" | "bucket"
    ) || input.repeat_return_bucket_id < 0
    {
        return Err(Problem::invalid());
    }
    Ok(input)
}

async fn policy_project(
    app: &Application,
    actor: &dyn Subject,
    db: &mut PgConnection,
    id: TaskId,
    actual: ProjectId,
    v: ViewId,
    write: bool,
) -> Result<ProjectId> {
    match board::saved::task_view(app, actor, db, id, actual, v, write).await {
        Err(err @ Problem::Request(StatusCode::NOT_FOUND, 3014, _)) => {
            // Distinguish two visible projects from a missing view while
            // keeping an inaccessible project's view indistinguishable from missing.
            let foreign = sqlx::query_scalar::<_, ProjectId>(
                "SELECT project_id FROM project_views WHERE id=$1",
            )
            .bind(v)
            .fetch_optional(&mut *db)
            .await?;
            if let Some(other) = foreign
                && crate::access::Access::load(db, actor)
                    .await?
                    .permission(other)
                    .is_ok()
            {
                return Err(Problem::read_denied());
            }
            Err(err)
        }
        // The real task permission was checked before resolving the view.
        // A project link can never enter a personal saved filter.
        Err(Problem::Request(StatusCode::FORBIDDEN, ..))
            if matches!(actor.subject(), crate::access::SubjectRef::Link(_)) =>
        {
            Err(Problem::Request(
                StatusCode::PRECONDITION_FAILED,
                11002,
                "Saved filters are not available for link shares.",
            ))
        }
        result => result.map_err(Problem::on_read),
    }
}

async fn manual_policy(db: &mut PgConnection, p: ProjectId, v: ViewId) -> Result<LaneView> {
    board::manual(db, p, v).await.map_err(|e| match e {
        Problem::Request(StatusCode::NOT_IMPLEMENTED, ..) => {
            invalid_policy("Repeat return policies require a manual kanban view.")
        }
        other => other,
    })
}

pub(crate) async fn read<S: Subject>(
    State(app): State<Application>,
    actor: S,
    Path((id, v)): Path<(TaskId, ViewId)>,
) -> Result<Json<Value>> {
    if id.0 < 1 || v.0 < 1 {
        return Err(Problem::invalid());
    }
    let (mut tx, scope) = app.snapshot(&actor).await?;
    let p = tasks::project_id(&mut tx, id).await?;
    scope.read_one(p)?;
    let p = policy_project(&app, &actor, &mut tx, id, p, v, false).await?;
    manual_policy(&mut tx, p, v).await?;
    let (_, policy) = current(&mut tx, id, v).await?;
    tx.commit().await?;
    Ok(app.envelope("TaskRepeatBucketPolicy", policy.payload(id, v)))
}
pub(crate) async fn update(
    State(app): State<Application>,
    actor: SharedActor,
    Path((id, v)): Path<(TaskId, ViewId)>,
    NamedJson(raw): NamedJson<Value>,
) -> Result<Json<Value>> {
    change(app, actor, id, v, Change::Set(policy_input(raw)?)).await
}
pub(crate) async fn patch(
    State(app): State<Application>,
    actor: SharedActor,
    Path((id, v)): Path<(TaskId, ViewId)>,
    crate::partial::Document(ops): crate::partial::Document,
) -> Result<Json<Value>> {
    change(app, actor, id, v, Change::Patch(ops)).await
}
enum Change {
    Set(Policy),
    Patch(Value),
}
async fn change(
    app: Application,
    actor: SharedActor,
    id: TaskId,
    v: ViewId,
    input: Change,
) -> Result<Json<Value>> {
    if id.0 < 1 || v.0 < 1 {
        return Err(Problem::invalid());
    }
    let (mut tx, p) = begin_task(&app, &actor, id, None)
        .await
        .map_err(Problem::on_read)?;

    let p = policy_project(&app, &actor, &mut tx, id, p, v, true).await?;
    let item = apply(&mut tx, p, id, v, input).await?;
    tx.commit().await?;
    app.audit(&actor, TaskEvent::Updated(id.0));
    Ok(app.envelope("TaskRepeatBucketPolicy", item))
}
pub(crate) async fn apply_policy(
    db: &mut PgConnection,
    p: ProjectId,
    id: TaskId,
    v: ViewId,
    fields: Value,
) -> Result<Value> {
    let policy = serde_json::from_value(fields).map_err(|_| Problem::invalid())?;
    apply(db, p, id, v, Change::Set(policy)).await
}
async fn apply(
    db: &mut PgConnection,
    p: ProjectId,
    id: TaskId,
    v: ViewId,
    input: Change,
) -> Result<Value> {
    let lane = manual_policy(db, p, v).await?;
    let (b, original) = current(db, id, v).await?;
    let policy = match input {
        Change::Set(full) => full,
        Change::Patch(ops) => {
            let fields = json!({"repeat_return_mode":original.repeat_return_mode,"repeat_return_bucket_id":original.repeat_return_bucket_id});
            serde_json::from_value(crate::partial::scalar(fields, ops)?)
                .map_err(|_| Problem::invalid())?
        }
    };
    let target = BucketId(policy.repeat_return_bucket_id);
    match policy.repeat_return_mode.as_str() {
        "bucket" if target.0 > 0 && target != lane.done_id && exists(db, v, target).await? => {}
        "keep" | "default" if target.0 == 0 => {}
        "bucket" if target.0 >= 0 => {
            return Err(invalid_policy(
                "Use a non-done bucket belonging to this view.",
            ));
        }
        "keep" | "default" if target.0 > 0 => {
            return Err(invalid_policy(
                "A return bucket is only valid in bucket mode.",
            ));
        }
        _ => return Err(Problem::invalid()),
    }
    if b.0 == 0 {
        let default = first(db, v, BucketId(0), lane.default_id).await?;
        set_lane(db, v, default, p, id).await?;
    }
    sqlx::query("UPDATE task_buckets SET repeat_return_mode=$3, repeat_return_bucket_id=$4 WHERE task_id=$1 AND project_view_id=$2")
        .bind(id).bind(v).bind(&policy.repeat_return_mode).bind(target).execute(&mut *db).await?;
    sqlx::query("UPDATE tasks SET updated=clock_timestamp() WHERE id=$1")
        .bind(id)
        .execute(&mut *db)
        .await?;
    Ok(policy.payload(id, v))
}
async fn exists(db: &mut PgConnection, v: ViewId, b: BucketId) -> Result<bool> {
    Ok(sqlx::query_scalar(
        "SELECT EXISTS(SELECT 1 FROM buckets WHERE project_view_id=$1 AND id=$2)",
    )
    .bind(v)
    .bind(b)
    .fetch_one(db)
    .await?)
}
async fn first(
    db: &mut PgConnection,
    v: ViewId,
    done: BucketId,
    preferred: BucketId,
) -> Result<BucketId> {
    sqlx::query_scalar(
        "SELECT id FROM buckets WHERE project_view_id=$1 AND id<>$2
        ORDER BY id=$3 DESC,coalesce(position,0),id LIMIT 1",
    )
    .bind(v)
    .bind(done)
    .bind(preferred)
    .fetch_optional(db)
    .await?
    .ok_or_else(Problem::no_bucket)
}
/// Compute the current board's recurring completion target. Used by the
/// saved-board writer and by the assistant's read-only movement preview.
pub(crate) async fn saved_destination(
    db: &mut PgConnection,
    id: TaskId,
    lane: &LaneView,
    source: BucketId,
) -> Result<Option<BucketId>> {
    let recurring = sqlx::query_scalar::<_, bool>(
        "SELECT coalesce(repeat_after,0)>0 OR coalesce(repeat_mode,0)=1 FROM tasks WHERE id=$1",
    )
    .bind(id)
    .fetch_one(&mut *db)
    .await?;
    if !recurring {
        return Ok(None);
    }
    let (_, policy) = current(db, id, lane.id).await?;
    destination(db, lane, source, policy).await.map(Some)
}
async fn destination(
    db: &mut PgConnection,
    lane: &LaneView,
    b: BucketId,
    policy: Policy,
) -> Result<BucketId> {
    let valid = |id: BucketId| id.0 > 0 && id != lane.done_id;
    if policy.repeat_return_mode == "keep" && valid(b) {
        return Ok(b);
    }
    let wanted = BucketId(policy.repeat_return_bucket_id);
    if policy.repeat_return_mode == "bucket" && valid(wanted) && exists(db, lane.id, wanted).await?
    {
        return Ok(wanted);
    }
    if valid(lane.default_id) && exists(db, lane.id, lane.default_id).await? {
        return Ok(lane.default_id);
    }
    if valid(b) {
        return Ok(b);
    }
    if b.0 == 0 && lane.default_id.0 == 0 && lane.done_id.0 == 0 {
        return Ok(b);
    }
    first(db, lane.id, lane.done_id, BucketId(0)).await
}
fn reset(body: &str) -> Result<String> {
    if !body.contains('<') {
        return Ok(body.to_string());
    }
    rewrite_str(
        body,
        Settings {
            element_content_handlers: vec![
                element!(r#"[data-checked="true"]"#, |el| {
                    el.set_attribute("data-checked", "false")?;
                    Ok(())
                }),
                element!(r#"input[type="checkbox"][checked]"#, |el| {
                    el.remove_attribute("checked");
                    Ok(())
                }),
            ],
            ..Settings::default()
        },
    )
    .map_err(|_| Problem::invalid())
}

pub(crate) async fn complete(
    app: &Application,
    db: &mut PgConnection,
    actor: &dyn Subject,
    id: TaskId,
    p: ProjectId,
    source: Option<ViewId>,
) -> Result<Option<BucketId>> {
    let task = tasks::one(db, actor, id).await?;
    let seconds = task["repeat_after"].as_i64().ok_or_else(Problem::invalid)?;
    let mode = task["repeat_mode"].as_i64().ok_or_else(Problem::invalid)?;
    let description = reset(task["description"].as_str().ok_or_else(Problem::invalid)?)?;
    let mut schedule: schedule::Schedule =
        serde_json::from_value(task).map_err(|_| Problem::invalid())?;
    let site = app.0.timezone.parse().map_err(|_| Problem::invalid())?;
    // Only all-day catch-up and completion-relative dates need the actor's
    // current day. Timed tasks and monthly labels do not need a user query.
    let tz = if schedule.all_day && mode != 1 {
        tasks::timezone(db, app, actor, "")
            .await?
            .parse::<chrono_tz::Tz>()
            .map_err(|_| Problem::invalid())?
    } else {
        site
    };
    let now = Utc::now();
    schedule.advance(
        now,
        now.with_timezone(&tz).date_naive(),
        site,
        seconds,
        mode,
    )?;
    schedule.save(db, id, seconds, mode).await?;
    sqlx::query("UPDATE tasks SET done=false,done_at=$2,description=$3,updated=clock_timestamp() WHERE id=$1")
        .bind(id).bind(now.naive_utc()).bind(description).execute(&mut *db).await?;
    let mut result = None;
    for row in targets(db, id, p).await? {
        if row.original != row.target {
            set_lane(db, row.view, row.target, p, id).await?;
            sqlx::query(
                "INSERT INTO task_positions(task_id,project_view_id,position)
                SELECT id,$2,index::double precision*65536 FROM tasks WHERE id=$1
                ON CONFLICT (task_id,project_view_id) DO UPDATE SET position=excluded.position",
            )
            .bind(id)
            .bind(row.view)
            .execute(&mut *db)
            .await?;
        }
        if source == Some(row.view) {
            result = Some(row.target)
        }
    }
    Ok(result)
}
// Keep unchanged rows here, including the source. Completion uses the
// resolved source destination even when the policy says to stay put.
pub(super) async fn targets(
    db: &mut PgConnection,
    id: TaskId,
    p: ProjectId,
) -> Result<Vec<targets::Target>> {
    let views=sqlx::query_as::<_,LaneView>("SELECT id,coalesce(default_bucket_id,0) default_id,coalesce(done_bucket_id,0) done_id
        FROM project_views WHERE project_id=$1 AND view_kind=3 AND bucket_configuration_mode=1 ORDER BY id")
        .bind(p).fetch_all(&mut *db).await?;
    let mut list = Vec::with_capacity(views.len());
    for lane in views {
        let (original, policy) = current(db, id, lane.id).await?;
        let target = destination(db, &lane, original, policy).await?;
        list.push(targets::Target {
            view: lane.id,
            original,
            target,
        });
    }
    Ok(list)
}
#[cfg(test)]
mod tests {
    #[test]
    fn repeat_replacement_accepts_only_policy_and_response_metadata() {
        use super::{json, policy_input};

        let echo = json!({"task_id": 3, "project_view_id": 4,
                          "repeat_return_mode": "bucket", "repeat_return_bucket_id": 5});
        let policy = policy_input(echo).unwrap();
        assert_eq!(policy.repeat_return_bucket_id, 5);
        for bad in [
            json!(["keep", 0]),
            json!({"repeat_return_mode": "keep", "owner_id": 3}),
            json!({"repeat_return_mode": "unknown"}),
            json!({"repeat_return_mode": "bucket", "repeat_return_bucket_id": -1}),
        ] {
            assert!(policy_input(bad).is_err());
        }
    }

    #[test]
    fn only_reset_checklist_items() {
        let text =
            r#"<li data-checked="true">checked<input type="checkbox" checked></li><p>checked</p>"#;
        assert_eq!(
            super::reset(text).unwrap(),
            r#"<li data-checked="false">checked<input type="checkbox"></li><p>checked</p>"#
        );
    }
}
