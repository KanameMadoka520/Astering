use super::*;
use axum::extract::Query;
use chrono::Datelike;

#[derive(Deserialize)]
pub(super) struct Month {
    year: i32,
    month: u32,
}
struct Span {
    start: NaiveDateTime,
    end: NaiveDateTime,
    done: bool,
}
fn streaks(mut spans: Vec<Span>, active: &Window) -> (usize, usize) {
    spans.sort_by_key(|s| s.start);
    let mut previous = None;
    let (mut length, mut longest) = (0, 0);
    for span in spans {
        if !span.done {
            length = 0;
            previous = None;
            continue;
        }
        length = if previous == Some(span.start) {
            length + 1
        } else {
            1
        };
        previous = Some(span.end);
        longest = longest.max(length);
    }
    if previous != Some(active.start.naive_utc()) && previous != Some(active.end.naive_utc()) {
        length = 0
    }
    (length, longest)
}
fn month_query(raw: &str) -> Result<Month> {
    // Match .81's first query value and structured 422 for missing,
    // malformed or out-of-range dates. Never echo the query on failure.
    let first = |name: &str| {
        url::form_urlencoded::parse(raw.as_bytes())
            .find(|(k, _)| k == name)
            .and_then(|(_, v)| v.parse::<i32>().ok())
            .ok_or_else(Problem::invalid)
    };
    Ok(Month {
        year: first("year")?,
        month: first("month")?.try_into().map_err(|_| Problem::invalid())?,
    })
}

pub(super) async fn read(
    state: State<Application>,
    actor: SharedActor,
    path: Path<TaskId>,
    axum::extract::RawQuery(raw): axum::extract::RawQuery,
) -> Result<Json<Value>> {
    list(
        state,
        actor,
        path,
        Query(month_query(raw.as_deref().unwrap_or_default())?),
    )
    .await
}

pub(super) async fn list(
    State(app): State<Application>,
    actor: SharedActor,
    Path(id): Path<TaskId>,
    Query(Month { year, month }): Query<Month>,
) -> Result<Json<Value>> {
    if id.0 < 1 || !(1970..=9998).contains(&year) || !(1..=12).contains(&month) {
        return Err(Problem::invalid());
    }
    let first = NaiveDate::from_ymd_opt(year, month, 1).ok_or_else(Problem::invalid)?;
    let next = first + chrono::Months::new(1);
    let (mut tx, scope) = app.snapshot(&actor).await?;
    scope.permission(project_id(&mut tx, id).await?)?;
    let now = current(&app, &mut tx, &actor, id, Utc::now()).await?;
    let cfg = &now.row.settings;
    let legacy = cfg.legacy();
    let tz = now.window.start.timezone();
    let mut spans = Vec::new();
    let mut items = Vec::new();
    let mut periods = Vec::new();
    // Only the requested month needs full rows. For streaks, fetch narrow
    // projections of the matching calendar, including incomplete periods.
    let total = sqlx::query_scalar::<_, i64>(
        "SELECT (SELECT count(*) FROM task_routine_checkins WHERE task_id=$1)
       +(SELECT count(*) FROM task_routine_progress WHERE task_id=$1 AND completed_at IS NOT NULL)",
    )
    .bind(id)
    .fetch_one(&mut *tx)
    .await?;
    let checks = sqlx::query(
        "SELECT * FROM task_routine_checkins WHERE task_id=$1 AND
        ((local_date >= $2 AND local_date < $3) OR ($4 AND timezone=$5)) ORDER BY local_date",
    )
    .bind(id)
    .bind(first)
    .bind(next)
    .bind(legacy)
    .bind(&cfg.timezone)
    .fetch_all(&mut *tx)
    .await?;
    for row in checks {
        let date = row.try_get::<NaiveDate, _>("local_date")?;
        let zone = row.try_get::<&str, _>("timezone")?;
        if date.month() == month && date.year() == year {
            items.push(json!({"task_id":id,"id":row.try_get::<i64,_>("id")?,"date":date,"timezone":zone,
              "completed_by_id":row.try_get::<i64,_>("completed_by_id")?,"completed_at":stamp(row.try_get("completed_at")?)}));
        }
        if legacy && zone == cfg.timezone {
            spans.push(Span {
                start: cfg.anchor(tz, date).naive_utc(),
                end: cfg
                    .anchor(tz, date.succ_opt().ok_or_else(Problem::invalid)?)
                    .naive_utc(),
                done: true,
            });
        }
    }
    for (start, end, done) in sqlx::query_as::<_, (NaiveDateTime, NaiveDateTime, bool)>(
        "SELECT period_start_at,period_end_at,completed_at IS NOT NULL FROM task_routine_progress
         WHERE task_id=$1 AND schedule_key=$2 ORDER BY period_start_at,id",
    )
    .bind(id)
    .bind(now.key)
    .fetch_all(&mut *tx)
    .await?
    {
        spans.push(Span { start, end, done });
    }
    for row in sqlx::query(
        "SELECT * FROM task_routine_progress WHERE task_id=$1 AND local_date >= $2
         AND local_date < $3 ORDER BY period_start_at,id",
    )
    .bind(id)
    .bind(first)
    .bind(next)
    .fetch_all(&mut *tx)
    .await?
    {
        let mut item = json!({"task_id":id,"date":row.try_get::<NaiveDate,_>("local_date")?});
        for name in ["id", "amount", "target", "completed_by_id", "updated_by_id"] {
            item[name] = row.try_get::<i64, _>(name)?.into();
        }
        for name in ["schedule_key", "unit", "period", "timezone"] {
            item[name] = row.try_get::<&str, _>(name)?.into();
        }
        for name in [
            "period_start_at",
            "period_end_at",
            "created",
            "updated",
            "completed_at",
        ] {
            item[name] = row
                .try_get::<Option<NaiveDateTime>, _>(name)?
                .map(|v| stamp(Some(v)))
                .into();
        }
        periods.push(item);
    }
    tx.commit().await?;
    let (length, longest) = streaks(spans, &now.window);
    Ok(app.envelope(
        "TaskRoutineHistory",
        json!({"periods":periods,"timezone":cfg.timezone,"year":year,"month":month,
        "items":items,"total_checkins":total,"current_streak":length,"longest_streak":longest}),
    ))
}
