//! Calendar routines are shared facts. Completing one period must never
//! toggle task.done, reschedule a task, or move a Kanban card.
use super::*;
use axum::http::StatusCode;
use chrono::{DateTime, NaiveDate, NaiveDateTime, Utc};
use period::{Settings, Window};
use serde::Deserialize;
use sqlx::FromRow;
pub(crate) mod archive;
mod history;
mod period;
mod write;
pub(crate) use write::mutate;
pub(super) fn routes() -> Router<Application> {
    Router::new()
        .route(
            "/tasks/{task}/routine",
            get(read).put(write::replace).patch(write::patch),
        )
        .route(
            "/tasks/{task}/routine/check-in",
            axum::routing::post(write::check),
        )
        .route(
            "/tasks/{task}/routine/progress",
            axum::routing::post(write::progress),
        )
        .route("/tasks/{task}/routine/history", get(history::read))
}

#[derive(FromRow)]
struct Stored {
    task_id: i64,
    created: Option<NaiveDateTime>,
    updated: Option<NaiveDateTime>,
    #[sqlx(flatten)]
    settings: Settings,
}
struct Period {
    row: Stored,
    window: Window,
    key: String,
    amount: i64,
    at: Option<NaiveDateTime>,
    author: i64,
    quantitative: bool,
    legacy_zone: Option<String>,
}
impl Stored {
    fn period(mut self, now: DateTime<Utc>) -> Result<Period> {
        let zone = self.settings.normalize()?;
        let key = self.settings.key();
        let window = self.settings.window(zone, now);
        Ok(Period {
            row: self,
            window,
            key,
            amount: 0,
            at: None,
            author: 0,
            quantitative: false,
            legacy_zone: None,
        })
    }
}
impl Period {
    fn json(&self) -> Value {
        let mut v = json!(self.row.settings);
        v["task_id"] = self.row.task_id.into();
        v["date"] = self.window.date().to_string().into();
        v["schedule_key"] = self.key.as_str().into();
        v["period_start_at"] = self.window.start_text().into();
        v["next_reset_at"] = self.window.end_text().into();
        v["created"] = stamp(self.row.created).into();
        v["updated"] = stamp(self.row.updated).into();
        v["current_amount"] = self.amount.into();
        v["completed_period"] = (self.amount >= self.row.settings.target).into();
        v["completed_today"] = v["completed_period"].clone();
        v["completed_by_id"] = self.author.into();
        v["completed_at"] = stamp(self.at).into();
        v
    }
}
enum Projection {
    Single,
    Batch,
}

async fn load(
    db: &mut PgConnection,
    ids: &[i64],
    now: DateTime<Utc>,
    projection: Projection,
) -> Result<BTreeMap<i64, Period>> {
    let mut periods = BTreeMap::new();
    if ids.is_empty() {
        return Ok(periods);
    }
    let rows = sqlx::query_as::<_, Stored>("SELECT * FROM task_routines WHERE task_id=ANY($1)")
        .bind(ids)
        .fetch_all(&mut *db)
        .await?;
    if rows.is_empty() {
        return Ok(periods);
    }
    let mut keys = Vec::with_capacity(rows.len());
    let mut targets = Vec::with_capacity(rows.len());
    let mut dates = Vec::with_capacity(rows.len());
    for row in rows {
        let id = row.task_id;
        // Never reinterpret shared history using a viewer's local timezone.
        // An invalid stored schedule must not roll back unrelated alarms.
        // Single-task reads and check-ins fail explicitly instead of falling
        // through to the disabled default for a missing configuration.
        let current = match row.period(now) {
            Ok(period) => period,
            Err(Problem::Request(StatusCode::UNPROCESSABLE_ENTITY, ..))
                if matches!(projection, Projection::Batch) =>
            {
                continue;
            }
            Err(err) => return Err(err),
        };
        dates.push(current.window.date());
        keys.push(current.key.clone());
        targets.push(id);
        periods.insert(id, current);
    }
    if periods.is_empty() {
        return Ok(periods);
    }
    let rows = sqlx::query(
        "SELECT x.task_id,l.timezone,l.completed_at AS old_at,l.completed_by_id AS old_by,
           p.amount,p.completed_at,p.completed_by_id FROM
           unnest($1::bigint[],$2::date[],$3::text[]) x(task_id,local_date,schedule_key)
           LEFT JOIN task_routine_checkins l USING(task_id,local_date)
           LEFT JOIN task_routine_progress p USING(task_id,local_date,schedule_key)",
    )
    .bind(&targets)
    .bind(&dates)
    .bind(&keys)
    .fetch_all(db)
    .await?;
    for r in rows {
        let period = periods
            .get_mut(&r.try_get::<i64, _>("task_id")?)
            .ok_or_else(Problem::invalid)?;
        let cfg = &period.row.settings;
        period.legacy_zone = r.try_get("timezone")?;
        if let Some(amount) = r.try_get::<Option<i64>, _>("amount")? {
            period.quantitative = true;
            period.amount = amount;
            period.at = r.try_get("completed_at")?;
            if period.at.is_some() {
                period.author = r.try_get("completed_by_id")?
            }
        } else if cfg.legacy() && period.legacy_zone.as_ref() == Some(&cfg.timezone) {
            period.amount = 1;
            period.at = r.try_get("old_at")?;
            period.author = r.try_get("old_by")?;
        }
    }
    Ok(periods)
}
pub(super) async fn expand(db: &mut PgConnection, tasks: &mut BTreeMap<i64, Value>) -> Result<()> {
    let ids = tasks.keys().copied().collect::<Vec<_>>();
    let periods = load(db, &ids, Utc::now(), Projection::Batch).await?;
    for (id, task) in tasks {
        if let Some(p) = periods.get(id) {
            task["routine"] = p.json();
        }
        if let Some(reminders) = task["reminders"].as_array_mut() {
            for item in reminders
                .iter_mut()
                .filter(|r| r["relative_to"] == "routine_period_end")
            {
                let seconds = item["relative_period"].as_i64().unwrap_or_default();
                item["reminder"] = stamp(
                    periods
                        .get(id)
                        .filter(|p| p.window.valid_offset(seconds))
                        .map(|p| p.window.end.naive_utc() + chrono::Duration::seconds(seconds)),
                )
                .into();
            }
        }
    }
    Ok(())
}
async fn current(
    app: &Application,
    db: &mut PgConnection,
    actor: &dyn Subject,
    id: TaskId,
    now: DateTime<Utc>,
) -> Result<Period> {
    if let Some(p) = load(db, &[id.0], now, Projection::Single)
        .await?
        .remove(&id.0)
    {
        return Ok(p);
    }
    let settings = Settings {
        timezone: timezone(db, app, actor, "").await?,
        ..Default::default()
    };
    Stored {
        task_id: id.0,
        settings,
        created: None,
        updated: None,
    }
    .period(now)
}
async fn read(
    State(app): State<Application>,
    actor: SharedActor,
    Path(id): Path<TaskId>,
) -> Result<Json<Value>> {
    if id.0 < 1 {
        return Err(Problem::invalid());
    }
    let (mut tx, scope) = app.snapshot(&actor).await?;
    scope.read_one(project_id(&mut tx, id).await?)?;
    let p = current(&app, &mut tx, &actor, id, Utc::now()).await?;
    tx.commit().await?;
    Ok(app.envelope("TaskRoutine", p.json()))
}
pub(crate) fn incompatible() -> Problem {
    Problem::Request(
        StatusCode::BAD_REQUEST,
        20003,
        "Use period check-in for this task, or disable its routine before setting done or ordinary repeats.",
    )
}
pub(crate) async fn reminder_anchor(
    db: &mut PgConnection,
    id: TaskId,
    offsets: Vec<i64>,
) -> Result<NaiveDateTime> {
    let mut cfg = sqlx::query_as::<_, Settings>("SELECT * FROM task_routines WHERE task_id=$1")
        .bind(id)
        .fetch_optional(db)
        .await?
        .ok_or_else(Problem::invalid)?;
    let now = Utc::now();
    let tz = cfg.normalize()?;
    validate(cfg.clone(), tz, offsets, now).await?;
    Ok(cfg.window(tz, now).end.naive_utc())
}
async fn validate(
    cfg: Settings,
    tz: chrono_tz::Tz,
    offsets: Vec<i64>,
    now: DateTime<Utc>,
) -> Result<()> {
    if offsets.is_empty() {
        return Ok(());
    }
    tokio::task::spawn_blocking(move || cfg.validate_offsets(tz, &offsets, now))
        .await
        .map_err(|_| Problem::invalid())?
}

/// Call only after filtering task IDs by viewer permissions. Reuse the same
/// UTC instant for an entire reminder scan, including cross-midnight pages.
pub(crate) async fn reminder_windows(
    db: &mut PgConnection,
    ids: &[i64],
    now: DateTime<Utc>,
) -> Result<BTreeMap<i64, (NaiveDateTime, NaiveDateTime)>> {
    Ok(load(db, ids, now, Projection::Batch)
        .await?
        .into_iter()
        .filter_map(|(id, p)| {
            let cfg = &p.row.settings;
            (cfg.enabled && !cfg.paused && p.amount < cfg.target)
                .then(|| (id, (p.window.start.naive_utc(), p.window.end.naive_utc())))
        })
        .collect())
}

pub(crate) async fn inspect(
    app: &Application,
    actor: &Actor,
    id: TaskId,
    history_args: Option<Value>,
) -> Result<Value> {
    let state = State(app.clone());
    let actor = SharedActor::Human(Actor(actor.0.clone()));
    let result = if let Some(values) = history_args {
        let query = serde_json::from_value(values).map_err(|_| Problem::invalid())?;
        history::list(state, actor, Path(id), axum::extract::Query(query)).await?
    } else {
        read(state, actor, Path(id)).await?
    };
    Ok(result.0)
}
pub(crate) async fn summary(
    app: &Application,
    db: &mut PgConnection,
    actor: &Actor,
    id: TaskId,
) -> Result<Value> {
    Ok(current(app, db, actor, id, Utc::now()).await?.json())
}
