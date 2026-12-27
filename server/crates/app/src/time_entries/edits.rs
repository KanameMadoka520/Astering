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

// URL owns the entry id. Actor identity always comes from a verified request,
// even when replaying the complete result of GET as a replacement.
#[derive(Deserialize, Default)]
#[serde(default)]
pub(super) struct Input {
    task_id: i64,
    project_id: i64,
    start_time: Option<DateTime<Utc>>,
    end_time: Option<DateTime<Utc>>,
    comment: String,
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
    } else if body.is_object() {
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
) -> Result<()> {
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
    Access::load(db, actor).await?.permission(p)?;
    Ok(())
}
async fn running(db: &mut PgConnection, user: i64) -> Result<Option<Entry>> {
    let mut active=sqlx::query_as::<_,Entry>(&format!("SELECT {FIELDS} FROM time_entries WHERE user_id=$1 AND end_time IS NULL ORDER BY id LIMIT 2 FOR UPDATE"))
        .bind(user).fetch_all(&mut *db).await?;
    if active.len() > 1 {
        return Err(Problem::conflict());
    }
    let Some(timer) = active.pop() else {
        return Ok(None);
    };
    let now = Utc::now();
    if timer.start_time > now {
        return Err(NEGATIVE);
    }
    Ok(Some(sqlx::query_as(&format!("UPDATE time_entries SET end_time=$3,updated=$3 WHERE id=$1 AND user_id=$2 AND end_time IS NULL RETURNING {FIELDS}"))
        .bind(timer.id).bind(user).bind(now.naive_utc()).fetch_one(db).await?))
}

pub(super) async fn create(
    State(app): State<Application>,
    tracking: Tracking,
    NamedJson(mut input): NamedJson<Input>,
) -> Result<(StatusCode, Json<Value>)> {
    let actor = tracking.account()?;
    let mut tx = begin(&app, &actor).await?;
    let start = input.prepare(None)?;
    readable(&mut tx, &actor, input.task_id, input.project_id).await?;
    let prior = if input.end_time.is_none() {
        running(&mut tx, actor.id()).await?
    } else {
        None
    };
    let entry:Entry=sqlx::query_as(&format!("INSERT INTO time_entries (user_id,task_id,project_id,start_time,end_time,comment,created,updated)
      VALUES($1,$2,$3,$4,$5,$6,clock_timestamp(),clock_timestamp()) RETURNING {FIELDS}"))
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
    NamedJson(body): NamedJson<Value>,
) -> Result<Json<Value>> {
    save(app, tracking.account()?, id, body, false).await
}
pub(super) async fn patch(
    State(app): State<Application>,
    tracking: Tracking,
    Path(id): Path<i64>,
    crate::partial::Document(body): crate::partial::Document,
) -> Result<Json<Value>> {
    save(app, tracking.account()?, id, body, true).await
}
async fn save(
    app: Application,
    actor: AccountActor,
    id: i64,
    body: Value,
    partial: bool,
) -> Result<Json<Value>> {
    let mut tx = begin(&app, &actor).await?;
    let current = one(&mut tx, id, true).await?;
    if current.user_id != actor.id() {
        return Err(Problem::denied());
    }
    // AutoPatch performs a GET first, requiring access to the prior container.
    if partial {
        let p = if current.task_id > 0 {
            tasks::project_id(&mut tx, TaskId(current.task_id)).await?
        } else {
            ProjectId(current.project_id)
        };
        Access::load(&mut tx, &actor).await?.permission(p)?;
    }
    let mut input = if partial {
        patched(&current, body)?
    } else {
        serde_json::from_value(body).map_err(|_| Problem::invalid())?
    };
    let start = input.prepare(Some(&current))?;
    readable(&mut tx, &actor, input.task_id, input.project_id).await?;
    let updated: Entry = sqlx::query_as(&format!(
        "UPDATE time_entries SET task_id=$3,project_id=$4,start_time=$5,end_time=$6,comment=$7,
        updated=clock_timestamp() WHERE id=$1 AND user_id=$2 RETURNING {FIELDS}"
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
) -> Result<StatusCode> {
    let actor = tracking.account()?;
    let mut tx = begin(&app, &actor).await?;
    let entry = one(&mut tx, id, true).await?;
    if entry.user_id != actor.id() {
        return Err(Problem::denied());
    }
    readable(&mut tx, &actor, entry.task_id, entry.project_id).await?;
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
) -> Result<Json<Value>> {
    let actor = tracking.account()?;
    let mut tx = begin(&app, &actor).await?;
    let result = running(&mut tx, actor.id()).await?.ok_or(NO_TIMER)?;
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
    fn patch_is_flat_and_cannot_reassign_author() {
        let old = previous();
        for change in [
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
