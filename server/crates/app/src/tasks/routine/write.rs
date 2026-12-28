use super::*;
use crate::access::TaskEvent;
use crate::object::NamedJson;
use mutations::begin_task;

fn stale() -> Problem {
    Problem::Request(
        StatusCode::CONFLICT,
        20002,
        "Routine settings changed. Reload before saving.",
    )
}
enum Update {
    Put(Settings),
    Patch(Value),
}
// .81 permits a GET result to be sent back as a full replacement, but
// derives all identity, time and progress fields from the path and storage.
fn settings(mut raw: Value) -> Result<Settings> {
    let fields = raw.as_object_mut().ok_or_else(Problem::invalid)?;
    for key in [
        "$schema",
        "task_id",
        "date",
        "created",
        "updated",
        "period_start_at",
        "next_reset_at",
        "schedule_key",
        "current_amount",
        "completed_period",
        "completed_today",
        "completed_at",
        "completed_by_id",
    ] {
        fields.remove(key);
    }
    serde_json::from_value(raw).map_err(|_| Problem::invalid())
}

fn command<T: serde::de::DeserializeOwned>(mut raw: Value, field: &str) -> Result<T> {
    let fields = raw.as_object_mut().ok_or_else(Problem::invalid)?;
    fields.remove("$schema");
    if fields
        .keys()
        .any(|k| k != field && k != "date" && k != "revision")
    {
        return Err(Problem::invalid());
    }
    serde_json::from_value(raw).map_err(|_| Problem::invalid())
}

pub(super) async fn replace(
    State(app): State<Application>,
    actor: SharedActor,
    Path(id): Path<TaskId>,
    NamedJson(raw): NamedJson<Value>,
) -> Result<Json<Value>> {
    save(app, actor, id, Update::Put(settings(raw)?)).await
}
pub(super) async fn patch(
    State(app): State<Application>,
    actor: SharedActor,
    Path(id): Path<TaskId>,
    crate::partial::Document(ops): crate::partial::Document,
) -> Result<Json<Value>> {
    save(app, actor, id, Update::Patch(ops)).await
}
async fn save(
    app: Application,
    actor: SharedActor,
    id: TaskId,
    update: Update,
) -> Result<Json<Value>> {
    if id.0 < 1 {
        return Err(Problem::invalid());
    }
    let (mut tx, p) = begin_task(&app, &actor, id, None)
        .await
        .map_err(Problem::on_read)?;

    save_in(
        Target {
            app: &app,
            db: &mut tx,
            actor: &actor,
            id,
            p,
        },
        update,
    )
    .await?;
    receipt(&app, &actor, tx, id).await
}
struct Target<'db> {
    app: &'db Application,
    db: &'db mut PgConnection,
    actor: &'db dyn Subject,
    id: TaskId,
    p: ProjectId,
}
async fn save_in(target: Target<'_>, update: Update) -> Result<()> {
    let Target {
        app,
        db,
        actor,
        id,
        p,
    } = target;
    let now = Utc::now();
    // Load the saved fields and revision without evaluating an old window.
    // This permits an explicit repair of an invalid imported schedule. Only
    // the proposed settings are used to compute periods and validate offsets.
    let mut old =
        match sqlx::query_as::<_, Settings>("SELECT * FROM task_routines WHERE task_id=$1")
            .bind(id)
            .fetch_optional(&mut *db)
            .await?
        {
            Some(settings) => settings,
            None => Settings {
                timezone: timezone(db, app, actor, "").await?,
                ..Default::default()
            },
        };
    old.fill_defaults();
    let mut cfg = match update {
        Update::Put(cfg) => cfg,
        Update::Patch(ops) => serde_json::from_value(crate::partial::scalar(json!(old), ops)?)
            .map_err(|_| Problem::invalid())?,
    };
    if cfg.timezone.is_empty() {
        cfg.timezone = timezone(db, app, actor, "").await?
    }
    let tz = cfg.normalize()?;
    if cfg.enabled&&sqlx::query_scalar::<_,bool>("SELECT coalesce(done,false) OR coalesce(repeat_after,0)<>0 OR coalesce(repeat_mode,0)<>0 FROM tasks WHERE id=$1")
    .bind(id).fetch_one(&mut *db).await?{
    return Err(Problem::Request(StatusCode::BAD_REQUEST,20003,"Reopen the task and remove ordinary repeat settings before enabling periodic check-ins."))
 }
    if old.revision != cfg.revision {
        return Err(stale());
    }
    let offsets=sqlx::query_scalar::<_,i64>("SELECT relative_period FROM task_reminders WHERE task_id=$1 AND relative_to='routine_period_end'")
   .bind(id).fetch_all(&mut *db).await?;
    validate(cfg.clone(), tz, offsets, now).await?;
    let revision = cfg.revision.checked_add(1).ok_or_else(Problem::invalid)?;
    let changed=sqlx::query("INSERT INTO task_routines(task_id,enabled,paused,timezone,period,reset_hour,reset_minute,
       week_start,month_day,target,unit,revision,created,updated)
       VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,clock_timestamp(),clock_timestamp())
       ON CONFLICT(task_id) DO UPDATE SET enabled=EXCLUDED.enabled,paused=EXCLUDED.paused,
       timezone=EXCLUDED.timezone,period=EXCLUDED.period,reset_hour=EXCLUDED.reset_hour,
       reset_minute=EXCLUDED.reset_minute,week_start=EXCLUDED.week_start,month_day=EXCLUDED.month_day,
       target=EXCLUDED.target,unit=EXCLUDED.unit,revision=EXCLUDED.revision,updated=EXCLUDED.updated
       WHERE task_routines.revision=$13")
    .bind(id).bind(cfg.enabled).bind(cfg.paused).bind(cfg.timezone).bind(cfg.period).bind(cfg.reset_hour)
    .bind(cfg.reset_minute).bind(cfg.week_start).bind(cfg.month_day).bind(cfg.target).bind(cfg.unit)
    .bind(revision).bind(cfg.revision).execute(&mut *db).await?;
    if changed.rows_affected() != 1 {
        return Err(stale());
    }

    touch(db, p, id).await
}
async fn touch(db: &mut PgConnection, p: ProjectId, id: TaskId) -> Result<()> {
    sqlx::query("UPDATE tasks SET updated=clock_timestamp() WHERE id=$1")
        .bind(id)
        .execute(&mut *db)
        .await?;
    sqlx::query("UPDATE projects SET updated=clock_timestamp() WHERE id=$1")
        .bind(p)
        .execute(&mut *db)
        .await?;

    Ok(())
}
async fn receipt(
    app: &Application,
    actor: &dyn Subject,
    mut tx: crate::access::Tx,
    id: TaskId,
) -> Result<Json<Value>> {
    let scope = Access::load(&mut tx, actor).await?;
    let mut task = details(app, actor, &mut tx, &scope, id, None).await?;
    if let Some(fields) = task.0.as_object_mut() {
        fields.remove("max_permission");
    }
    tx.commit().await?;
    app.audit(actor, TaskEvent::Updated(id.0));
    Ok(app.envelope("Task", task.0))
}

#[derive(Deserialize)]
pub(super) struct Check {
    date: String,
    revision: Option<i64>,
    completed: bool,
}
#[derive(Deserialize)]
pub(super) struct Progress {
    date: String,
    revision: i64,
    amount: i64,
}
enum Fact {
    Check(bool, Option<Observed>),
    Amount(i64, Option<Observed>),
}

// Period progress can change without advancing the configuration revision.
// Check the observed state under the same lock as the write.
#[derive(Debug, PartialEq)]
struct Observed {
    amount: i64,
    at: String,
}

fn condition(raw: &mut Value) -> Result<Option<Observed>> {
    let fields = raw.as_object_mut().ok_or_else(Problem::invalid)?;
    let amount = fields.remove("expected_current_amount");
    let completed = fields.remove("expected_completed_at");
    match (amount, completed) {
        (None, None) => Ok(None),
        (Some(amount), Some(Value::String(at))) => {
            let amount = amount
                .as_i64()
                .filter(|n| (0..=period::MAX).contains(n))
                .ok_or_else(Problem::invalid)?;
            if at.len() > 35 || !at.ends_with('Z') || DateTime::parse_from_rfc3339(&at).is_err() {
                return Err(Problem::invalid());
            }
            Ok(Some(Observed { amount, at }))
        }
        _ => Err(Problem::invalid()),
    }
}

pub(super) async fn check(
    State(app): State<Application>,
    actor: SharedActor,
    Path(id): Path<TaskId>,
    NamedJson(raw): NamedJson<Value>,
) -> Result<Json<Value>> {
    let mut raw = raw;
    let expected = condition(&mut raw)?;
    let body: Check = command(raw, "completed")?;
    if expected.is_some() && body.revision.is_none() {
        return Err(Problem::invalid());
    }
    apply(
        app,
        actor,
        id,
        body.date,
        body.revision,
        Fact::Check(body.completed, expected),
    )
    .await
}
pub(super) async fn progress(
    State(app): State<Application>,
    actor: SharedActor,
    Path(id): Path<TaskId>,
    NamedJson(raw): NamedJson<Value>,
) -> Result<Json<Value>> {
    let mut raw = raw;
    let expected = condition(&mut raw)?;
    let body: Progress = command(raw, "amount")?;
    apply(
        app,
        actor,
        id,
        body.date,
        Some(body.revision),
        Fact::Amount(body.amount, expected),
    )
    .await
}
async fn apply(
    app: Application,
    actor: SharedActor,
    id: TaskId,
    date: String,
    revision: Option<i64>,
    fact: Fact,
) -> Result<Json<Value>> {
    if id.0 < 1 {
        return Err(Problem::invalid());
    }
    let (mut tx, p) = begin_task(&app, &actor, id, None).await?;
    apply_in(
        Target {
            app: &app,
            db: &mut tx,
            actor: &actor,
            id,
            p,
        },
        date,
        revision,
        fact,
    )
    .await?;
    receipt(&app, &actor, tx, id).await
}
async fn apply_in(
    target: Target<'_>,
    date: String,
    revision: Option<i64>,
    fact: Fact,
) -> Result<()> {
    let Target {
        app,
        db,
        actor,
        id,
        p,
    } = target;
    // The public contract checks the wire shape first. Any well-shaped
    // value different from the active period is a recoverable conflict.
    if date.len() != 10
        || !date.bytes().enumerate().all(|(i, b)| {
            if i == 4 || i == 7 {
                b == b'-'
            } else {
                b.is_ascii_digit()
            }
        })
        || revision.is_some_and(|r| r < 0)
    {
        return Err(Problem::invalid());
    }

    let now = Utc::now();
    let period = current(app, db, actor, id, now).await?;
    let cfg = &period.row.settings;
    if !cfg.enabled || cfg.paused {
        return Err(Problem::Request(
            StatusCode::BAD_REQUEST,
            20003,
            "This routine is disabled or paused.",
        ));
    }
    if date != period.window.date().to_string()
        || revision.map_or(!cfg.legacy(), |r| r != cfg.revision)
    {
        return Err(stale());
    }
    let expected = match &fact {
        Fact::Check(_, expected) | Fact::Amount(_, expected) => expected,
    };
    if let Some(observed) = expected
        && (observed.amount != period.amount || observed.at != stamp(period.at))
    {
        return Err(Problem::Request(
            StatusCode::CONFLICT,
            20002,
            "The routine progress changed. Reload the current period before saving.",
        ));
    }
    let amount = match fact {
        Fact::Check(true, _) => cfg.target.max(period.amount),
        Fact::Check(false, _) => 0,
        Fact::Amount(n, _) => n,
    };
    if !(0..=period::MAX).contains(&amount) {
        return Err(Problem::invalid());
    }
    let legacy = matches!(fact, Fact::Check(..))
        && cfg.legacy()
        && !period.quantitative
        && period
            .legacy_zone
            .as_ref()
            .is_none_or(|tz| tz == &cfg.timezone);
    if period.amount == amount && (legacy || period.quantitative) {
        return Ok(());
    }
    let local = period.window.date();
    if legacy && amount > 0 {
        sqlx::query("INSERT INTO task_routine_checkins(task_id,local_date,timezone,completed_at,completed_by_id)
    VALUES($1,$2,$3,$4,$5)").bind(id).bind(local).bind(&cfg.timezone).bind(now.naive_utc()).bind(actor.id()).execute(&mut *db).await?;
    }
    if !legacy {
        let completed = (amount >= cfg.target).then(|| period.at.unwrap_or(now.naive_utc()));
        let who = if completed.is_none() {
            0
        } else if period.at.is_some() {
            period.author
        } else {
            actor.id()
        };
        sqlx::query("INSERT INTO task_routine_progress(task_id,schedule_key,local_date,period,timezone,
     period_start_at,period_end_at,amount,target,unit,completed_at,completed_by_id,updated_by_id,created,updated)
     VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$14)
     ON CONFLICT (task_id,schedule_key,local_date) DO UPDATE SET amount=EXCLUDED.amount,
     completed_at=EXCLUDED.completed_at,completed_by_id=EXCLUDED.completed_by_id,
     updated_by_id=EXCLUDED.updated_by_id,updated=EXCLUDED.updated")
     .bind(id).bind(&period.key).bind(local).bind(&cfg.period).bind(&cfg.timezone)
     .bind(period.window.start.naive_utc()).bind(period.window.end.naive_utc()).bind(amount).bind(cfg.target)
     .bind(&cfg.unit).bind(completed).bind(who).bind(actor.id()).bind(now.naive_utc()).execute(&mut *db).await?;
    }
    if cfg.legacy() && (!legacy || amount == 0) {
        sqlx::query(
            "DELETE FROM task_routine_checkins WHERE task_id=$1 AND local_date=$2 AND timezone=$3",
        )
        .bind(id)
        .bind(local)
        .bind(&cfg.timezone)
        .execute(&mut *db)
        .await?;
    }
    touch(db, p, id).await
}

/// The caller has locked the project and task and checked the approval
/// snapshot. No agent-specific scheduler, completion or recurrence rules.
pub(crate) async fn mutate(
    app: &Application,
    db: &mut PgConnection,
    actor: &Actor,
    p: ProjectId,
    id: TaskId,
    name: &str,
    mut args: Value,
) -> Result<Value> {
    let fields = args.as_object_mut().ok_or_else(Problem::invalid)?;
    fields.remove("id");
    let target = Target {
        app,
        db,
        actor,
        id,
        p,
    };
    match name {
        "configure_task_routine" => {
            let cfg = serde_json::from_value(args).map_err(|_| Problem::invalid())?;
            save_in(target, Update::Put(cfg)).await?
        }
        "check_in_task_routine" => {
            let check: Check = serde_json::from_value(args).map_err(|_| Problem::invalid())?;
            apply_in(
                target,
                check.date,
                check.revision,
                Fact::Check(check.completed, None),
            )
            .await?
        }
        "set_task_routine_progress" => {
            let progress: Progress =
                serde_json::from_value(args).map_err(|_| Problem::invalid())?;
            apply_in(
                target,
                progress.date,
                Some(progress.revision),
                Fact::Amount(progress.amount, None),
            )
            .await?
        }
        _ => return Err(Problem::denied()),
    }
    let mut task = crate::tasks::one(db, actor, id).await?;
    if task["routine"].is_null() {
        task["routine"] = summary(app, db, actor, id).await?;
    }
    Ok(task)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn check_conditions_require_the_complete_pair_and_preserve_precision() {
        assert_eq!(condition(&mut json!({})).unwrap(), None);
        for mut fields in [
            json!({"expected_current_amount":0}),
            json!({"expected_completed_at":"0001-01-01T00:00:00Z"}),
            json!({"expected_current_amount":null,"expected_completed_at":null}),
            json!({"expected_current_amount":-1,"expected_completed_at":"0001-01-01T00:00:00Z"}),
            json!({"expected_current_amount":1,"expected_completed_at":"yesterday"}),
        ] {
            assert!(condition(&mut fields).is_err());
        }
        for at in ["0001-01-01T00:00:00Z", "2026-03-01T12:23:34.120456Z"] {
            let mut fields =
                json!({"expected_current_amount":1, "expected_completed_at":at, "completed":false});
            assert_eq!(
                condition(&mut fields).unwrap(),
                Some(Observed {
                    amount: 1,
                    at: at.into()
                })
            );
            assert_eq!(fields, json!({"completed":false}));
        }
    }

    #[test]
    fn absolute_progress_accepts_legacy_or_observed_state_with_a_revision() {
        let payload = json!({"date":"2026-03-01","revision":2,"amount":7});
        let mut legacy = payload.clone();
        assert_eq!(condition(&mut legacy).unwrap(), None);
        assert_eq!(command::<Progress>(legacy, "amount").unwrap().amount, 7);

        let mut guarded = payload;
        guarded["expected_current_amount"] = 5.into();
        guarded["expected_completed_at"] = "2026-03-01T12:23:34.120456Z".into();
        assert_eq!(
            condition(&mut guarded).unwrap(),
            Some(Observed {
                amount: 5,
                at: "2026-03-01T12:23:34.120456Z".into()
            })
        );
        assert_eq!(
            command::<Progress>(guarded.clone(), "amount")
                .unwrap()
                .revision,
            2
        );
        guarded.as_object_mut().unwrap().remove("revision");
        assert!(command::<Progress>(guarded, "amount").is_err());
    }

    #[test]
    fn computed_fields_are_ignored_only_when_replacing_settings() {
        let config = settings(json!({"task_id":1, "completed_by_id":3, "schedule_key":"x",
            "current_amount":9, "revision":7, "enabled":true, "timezone":"UTC"}))
        .unwrap();
        assert_eq!(config.revision, 7);
        assert!(config.enabled);
        assert!(settings(json!({"user_id": 3})).is_err());

        let check = json!({"date":"2026-01-02","completed":true,"completed_by_id":3});
        assert!(command::<Check>(check, "completed").is_err());
        let progress = json!({"date":"2026-01-02","revision":2,"amount":7,"task_id":3});
        assert!(command::<Progress>(progress, "amount").is_err());
    }
}
