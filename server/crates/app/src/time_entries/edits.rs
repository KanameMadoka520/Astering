use super::*;
use crate::object::NamedJson;

const CONTAINER: Problem = Problem::Request(
    StatusCode::BAD_REQUEST,
    18002,
    "A time entry must be attached to exactly one of a task or a project.",
);
const NO_TIMER: Problem = Problem::Request(
    StatusCode::NOT_FOUND,
    18005,
    "You do not have a running timer.",
);
const ENDED: Problem = Problem::Request(
    StatusCode::BAD_REQUEST,
    18006,
    "A time entry that has already ended cannot be reopened into a running timer. Start a new timer instead.",
);
const NEGATIVE: Problem = Problem::Request(
    StatusCode::BAD_REQUEST,
    18007,
    "A time entry's end time cannot be before its start time.",
);
const FUTURE: Problem = Problem::Request(
    StatusCode::BAD_REQUEST,
    18008,
    "A running timer cannot start in the future.",
);

// URL owns the entry id. Actor identity always comes from a verified request,
// even when replaying the complete result of GET as a replacement.
#[derive(Deserialize, Default)]
#[serde(default, deny_unknown_fields)]
pub(super) struct Input {
    task_id: i64,
    project_id: i64,
    start_time: Option<DateTime<Utc>>,
    end_time: Option<DateTime<Utc>>,
    comment: String,
    #[serde(rename = "$schema")]
    _schema: Option<serde::de::IgnoredAny>,
    #[serde(rename = "id")]
    _id: Option<i64>,
    #[serde(rename = "user_id")]
    _user_id: Option<i64>,
    #[serde(rename = "created")]
    _created: Option<DateTime<Utc>>,
    #[serde(rename = "updated")]
    _updated: Option<DateTime<Utc>>,
    #[serde(rename = "max_permission")]
    _level: Option<i64>,
}
impl Input {
    fn prepare(&mut self, previous: Option<&Entry>) -> Result<DateTime<Utc>> {
        if let Some(old) = previous {
            if self.task_id == 0 && self.project_id == 0 {
                self.task_id = old.task_id;
                self.project_id = old.project_id
            }
            if old.end_time.is_some() && self.end_time.is_none() {
                return Err(ENDED);
            }
        }
        if self.project_id < 0 || self.task_id < 0 || (self.task_id == 0) == (self.project_id == 0)
        {
            return Err(CONTAINER);
        }
        let start = self
            .start_time
            .or_else(|| previous.map(|old| old.start_time))
            .unwrap_or_else(Utc::now);
        if self.end_time.is_some_and(|end| end < start) {
            return Err(NEGATIVE);
        }
        if self.end_time.is_none() && start > Utc::now() {
            return Err(FUTURE);
        }
        if self.comment.contains('\0') {
            return Err(Problem::invalid());
        }
        Ok(start)
    }
}

fn patched(old: &Entry, body: Value) -> Result<Input> {
    let mut doc = old.value()?;
    if let Some(ops) = body.as_array() {
        if ops.is_empty() || ops.len() > 64 {
            return Err(Problem::invalid());
        }
        for op in ops {
            let path = op["path"].as_str().ok_or_else(Problem::invalid)?;
            let verb = op["op"].as_str().ok_or_else(Problem::invalid)?;
            if !matches!(verb, "test" | "add" | "remove" | "replace")
                || !(matches!(
                    path,
                    "/start_time" | "/end_time" | "/comment" | "/task_id" | "/project_id"
                ) || verb == "test"
                    && matches!(path, "/user_id" | "/id" | "/updated" | "/created"))
            {
                return Err(Problem::invalid());
            }
        }
        let changes = json_patch::Patch::deserialize(body).map_err(|_| Problem::invalid())?;
        json_patch::patch(&mut doc, &changes).map_err(|err| match err.kind {
            json_patch::PatchErrorKind::TestFailed => Problem::conflict(),
            _ => Problem::invalid(),
        })?;
    } else if let Some(fields) = body.as_object() {
        if fields.keys().any(|key| {
            !matches!(
                key.as_str(),
                "task_id" | "project_id" | "start_time" | "end_time" | "comment"
            )
        }) {
            return Err(Problem::invalid());
        }
        json_patch::merge(&mut doc, &body);
    } else {
        return Err(Problem::invalid());
    }
    serde_json::from_value(doc).map_err(|_| Problem::invalid())
}

async fn begin(app: &Application, actor: &AccountActor) -> Result<Tx> {
    let mut tx = actor.begin(app).await?;
    // .81 has no partial unique index. Serialize even when a user has no
    // running row yet; the second start observes the committed first one.
    sqlx::query("SELECT pg_advisory_xact_lock(0,hashtext('astering-time:'||$1::bigint::text))")
        .bind(actor.id())
        .execute(&mut *tx)
        .await?;
    actor.revalidate(&mut tx).await?;
    enabled(app)?;
    Ok(tx)
}
async fn finish(app: &Application, actor: &AccountActor, mut tx: Tx) -> Result<()> {
    actor.revalidate(&mut tx).await?;
    enabled(app)?;
    tx.commit().await?;
    Ok(())
}

async fn readable(
    db: &mut PgConnection,
    actor: &AccountActor,
    task: i64,
    project: i64,
) -> Result<i64> {
    let p = if task > 0 {
        tasks::project_id(db, TaskId(task)).await?
    } else {
        ProjectId(project)
    };
    Access::load(db, actor).await?.permission(p)?;
    // Recording personal work requires read, not edit, access. Pin project
    // ancestry in order, and reject a task move during the wait.
    let locked: Vec<i64> = sqlx::query_scalar(
        "SELECT id FROM projects WHERE id IN
        (SELECT ancestor_id FROM project_ancestors WHERE project_id=$1) ORDER BY id FOR SHARE",
    )
    .bind(p)
    .fetch_all(&mut *db)
    .await?;
    if !locked.contains(&p.0) || sqlx::query_scalar::<_,bool>("SELECT EXISTS(SELECT FROM project_ancestors WHERE project_id=$1 AND NOT ancestor_id=ANY($2))")
        .bind(p).bind(&locked).fetch_one(&mut *db).await?{
        return Err(Problem::conflict())
    }
    if task > 0
        && sqlx::query_scalar::<_, ProjectId>(
            "SELECT project_id FROM tasks WHERE id=$1 AND deleted_at IS NULL FOR SHARE",
        )
        .bind(task)
        .fetch_optional(&mut *db)
        .await?
            != Some(p)
    {
        return Err(Problem::conflict());
    }
    Access::load(db, actor).await?.permission(p)
}
async fn running(
    db: &mut PgConnection,
    app: &Application,
    actor: &AccountActor,
    headers: &HeaderMap,
    replacing: bool,
) -> Result<Option<Entry>> {
    let user = actor.id();
    let mut active = sqlx::query_as::<_, Entry>(const_str::concat!(
        "SELECT ",
        FIELDS,
        " FROM time_entries WHERE user_id=$1 AND end_time IS NULL ORDER BY id LIMIT 2 FOR UPDATE"
    ))
    .bind(user)
    .fetch_all(&mut *db)
    .await?;
    if active.len() > 1 {
        return Err(Problem::conflict());
    }
    let Some(timer) = active.pop() else {
        return if headers.contains_key(header::IF_MATCH) {
            Err(CHANGED)
        } else {
            Ok(None)
        };
    };
    // Permission may have been withdrawn after starting this timer. A new
    // start can close it atomically, but must never return or broadcast it.
    let visible = match readable(db, actor, timer.task_id, timer.project_id).await {
        Ok(level) => {
            timer.check(app, headers, level)?;
            true
        }
        Err(Problem::Request(StatusCode::FORBIDDEN | StatusCode::NOT_FOUND, _, _)) => {
            if !replacing {
                return Err(NO_TIMER);
            }
            if headers.contains_key(header::IF_MATCH) {
                return Err(CHANGED);
            }
            false
        }
        Err(error) => return Err(error),
    };
    let now = Utc::now();
    if timer.start_time > now {
        return Err(NEGATIVE);
    }
    let stopped = sqlx::query_as(const_str::concat!("UPDATE time_entries SET end_time=$3,updated=$3 WHERE id=$1 AND user_id=$2 AND end_time IS NULL RETURNING ", FIELDS))
        .bind(timer.id).bind(user).bind(now.naive_utc()).fetch_one(db).await?;
    Ok(visible.then_some(stopped))
}

pub(super) async fn create(
    State(app): State<Application>,
    tracking: Tracking,
    headers: HeaderMap,
    NamedJson(mut input): NamedJson<Input>,
) -> Result<(StatusCode, Json<Value>)> {
    let actor = tracking.account()?;
    let mut tx = begin(&app, &actor).await?;
    let start = input.prepare(None)?;
    readable(&mut tx, &actor, input.task_id, input.project_id).await?;
    let prior = if input.end_time.is_none() {
        running(&mut tx, &app, &actor, &headers, true).await?
    } else {
        None
    };
    let start = if input.start_time.is_none() && input.end_time.is_none() {
        Utc::now()
    } else {
        start
    };
    let entry:Entry=sqlx::query_as(const_str::concat!("INSERT INTO time_entries (user_id,task_id,project_id,start_time,end_time,comment,created,updated)
      VALUES($1,$2,$3,$4,$5,$6,clock_timestamp(),clock_timestamp()) RETURNING ", FIELDS))
      .bind(actor.id()).bind(input.task_id).bind(input.project_id).bind(start.naive_utc()).bind(input.end_time.map(|t|t.naive_utc()))
      .bind(input.comment).fetch_one(&mut *tx).await?;
    let data = entry.value()?;
    let stopped = prior.map(|e| e.value()).transpose()?;
    finish(&app, &actor, tx).await?;
    if let Some(value) = stopped {
        app.timer(actor.id(), "timer.updated", value);
    }
    app.timer(actor.id(), "timer.created", data.clone());
    Ok((StatusCode::CREATED, app.envelope("TimeEntry", data)))
}

pub(super) async fn update(
    State(app): State<Application>,
    tracking: Tracking,
    Path(id): Path<i64>,
    headers: HeaderMap,
    NamedJson(body): NamedJson<Value>,
) -> Result<Json<Value>> {
    save(app, tracking.account()?, id, &headers, body, false).await
}
pub(super) async fn patch(
    State(app): State<Application>,
    tracking: Tracking,
    Path(id): Path<i64>,
    headers: HeaderMap,
    crate::partial::Document(body): crate::partial::Document,
) -> Result<Json<Value>> {
    save(app, tracking.account()?, id, &headers, body, true).await
}
async fn save(
    app: Application,
    actor: AccountActor,
    id: i64,
    headers: &HeaderMap,
    body: Value,
    partial: bool,
) -> Result<Json<Value>> {
    let mut tx = begin(&app, &actor).await?;
    let current = one(&mut tx, id, true).await?;
    if current.user_id != actor.id() {
        return Err(Problem::denied());
    }
    let level = readable(&mut tx, &actor, current.task_id, current.project_id).await?;
    current.check(&app, headers, level)?;
    let mut input = if partial {
        patched(&current, body)?
    } else {
        serde_json::from_value(body).map_err(|_| Problem::invalid())?
    };
    let start = input.prepare(Some(&current))?;
    if (input.task_id, input.project_id) != (current.task_id, current.project_id) {
        readable(&mut tx, &actor, input.task_id, input.project_id).await?;
    }
    let updated: Entry = sqlx::query_as(const_str::concat!(
        "UPDATE time_entries SET task_id=$3,project_id=$4,start_time=$5,end_time=$6,comment=$7,
        updated=clock_timestamp() WHERE id=$1 AND user_id=$2 RETURNING ",
        FIELDS
    ))
    .bind(id)
    .bind(actor.id())
    .bind(input.task_id)
    .bind(input.project_id)
    .bind(start.naive_utc())
    .bind(input.end_time.map(|t| t.naive_utc()))
    .bind(input.comment)
    .fetch_one(&mut *tx)
    .await?;
    let data = updated.value()?;
    finish(&app, &actor, tx).await?;
    app.timer(actor.id(), "timer.updated", data.clone());
    Ok(app.envelope("TimeEntry", data))
}

pub(super) async fn remove(
    State(app): State<Application>,
    tracking: Tracking,
    Path(id): Path<i64>,
    headers: HeaderMap,
) -> Result<StatusCode> {
    let actor = tracking.account()?;
    let mut tx = begin(&app, &actor).await?;
    let entry = one(&mut tx, id, true).await?;
    if entry.user_id != actor.id() {
        return Err(Problem::denied());
    }
    let level = readable(&mut tx, &actor, entry.task_id, entry.project_id).await?;
    entry.check(&app, &headers, level)?;
    sqlx::query("DELETE FROM time_entries WHERE id=$1 AND user_id=$2")
        .bind(id)
        .bind(actor.id())
        .execute(&mut *tx)
        .await?;
    let data = entry.value()?;
    finish(&app, &actor, tx).await?;
    app.timer(actor.id(), "timer.deleted", data);
    Ok(StatusCode::NO_CONTENT)
}

pub(super) async fn stop(
    State(app): State<Application>,
    tracking: Tracking,
    headers: HeaderMap,
) -> Result<Json<Value>> {
    let actor = tracking.account()?;
    let mut tx = begin(&app, &actor).await?;
    let result = running(&mut tx, &app, &actor, &headers, false)
        .await?
        .ok_or(NO_TIMER)?;
    let data = result.value()?;
    finish(&app, &actor, tx).await?;
    app.timer(actor.id(), "timer.updated", data.clone());
    Ok(app.envelope("TimeEntry", data))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    fn previous() -> Entry {
        let now = DateTime::<Utc>::UNIX_EPOCH;
        Entry {
            id: 1,
            user_id: 7,
            task_id: 0,
            project_id: 3,
            start_time: now,
            end_time: Some(now),
            comment: "retained".into(),
            created: now,
            updated: now,
        }
    }
    #[test]
    fn rejects_empty_or_ambiguous_destinations_negative_elapsed_and_reopening() {
        let old = previous();
        assert!(matches!(
            Input::default().prepare(None),
            Err(Problem::Request(_, 18002, _))
        ));
        assert!(matches!(
            Input {
                task_id: 1,
                project_id: 2,
                ..Default::default()
            }
            .prepare(None),
            Err(Problem::Request(_, 18002, _))
        ));
        assert!(matches!(
            Input {
                task_id: 1,
                end_time: Some(old.created),
                ..Default::default()
            }
            .prepare(None),
            Err(Problem::Request(_, 18007, _))
        ));
        assert!(matches!(
            patched(&old, json!({"end_time":null}))
                .unwrap()
                .prepare(Some(&old)),
            Err(Problem::Request(_, 18006, _))
        ));
        let mut same = Input {
            end_time: old.end_time,
            ..Default::default()
        };
        assert_eq!(same.prepare(Some(&old)).unwrap(), old.start_time);
        assert_eq!(same.project_id, old.project_id);
    }
    #[test]
    fn a_future_running_timer_can_be_repaired_but_not_created() {
        let future = Utc::now() + chrono::Duration::days(1);
        let mut draft = Input {
            task_id: 1,
            start_time: Some(future),
            ..Default::default()
        };
        assert!(matches!(
            draft.prepare(None),
            Err(Problem::Request(_, 18008, _))
        ));
        let mut old = previous();
        old.start_time = future;
        old.end_time = None;
        let mut corrected = patched(&old, json!({"start_time":old.created})).unwrap();
        assert_eq!(corrected.prepare(Some(&old)).unwrap(), old.created);
        draft.end_time = Some(future);
        assert_eq!(draft.prepare(None).unwrap(), future);
    }

    #[test]
    fn patch_is_flat_and_cannot_reassign_author() {
        let old = previous();
        for change in [
            json!({"user_id":2}),
            json!({"id":8}),
            json!({"typo":1}),
            json!([{"op":"replace","path":"/user_id","value":2}]),
            json!([{"op":"copy","from":"","path":"/comment"}]),
            json!([{"op":"test","path":"/id","value":7}]),
        ] {
            assert!(patched(&old, change).is_err())
        }
        let mut draft=patched(&old,json!([{"op":"test","path":"/id","value":1},{"op":"replace","path":"/comment","value":"checked"}])).unwrap();
        assert_eq!(draft.comment, "checked");
        assert_eq!(draft.prepare(Some(&old)).unwrap(), old.start_time);
        let moved = patched(&old, json!({"project_id":0,"task_id":17})).unwrap();
        assert_eq!((moved.project_id, moved.task_id), (0, 17));
    }
}
