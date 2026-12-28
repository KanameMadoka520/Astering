use super::*;
use axum::extract::Query;
use chrono::{Datelike, NaiveDate as Date, NaiveDateTime, Utc};
use futures_util::TryStreamExt;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

#[derive(Deserialize)]
pub(super) struct Params {
    year: i32,
    #[serde(default, deserialize_with = "super::optional_filter")]
    timezone: Option<String>,
    #[serde(default, deserialize_with = "super::optional_filter")]
    project: Option<i64>,
    #[serde(default, deserialize_with = "super::optional_filter")]
    status: Option<String>,
    day: Option<String>,
    q: Option<String>,
    #[serde(default, deserialize_with = "super::optional_filter")]
    page: Option<usize>,
}

// PostgreSQL translates instants using the requested civil timezone. Calendar
// dates are evaluated separately, and never shifted by the timezone.
const SCHEDULE: &str = r#"
SELECT t.project_id,p.title,coalesce(p.hex_color,'') AS color,p.is_completed,p.is_archived,
 t.all_day,t.all_day_start,t.all_day_end,coalesce(t.done,false) AS done,
 coalesce(t.percent_done,0) AS progress,t.start_date AS starts,coalesce(t.end_date,t.due_date) AS ends,
 ((t.start_date AT TIME ZONE 'UTC') AT TIME ZONE $5)::date AS first_day,
 ((coalesce(t.end_date,t.due_date) AT TIME ZONE 'UTC') AT TIME ZONE $5)::date AS last_day,
 ((t.due_date AT TIME ZONE 'UTC') AT TIME ZONE $5)::date AS due_day,
 coalesce(t.due_date<$6,false) AS overdue,
 CASE WHEN t.done THEN least(t.done_at,$6) ELSE $6 END AS elapsed,
 ((CASE WHEN t.done THEN least(t.done_at,$6) ELSE $6 END AT TIME ZONE 'UTC') AT TIME ZONE $5)::date AS elapsed_day
FROM tasks t INNER JOIN projects p ON p.id=t.project_id
WHERE p.id=ANY($1) AND ($2=0 OR p.id=$2) AND t.deleted_at IS NULL
 AND ($3='all' OR ($3='active' AND NOT p.is_archived AND NOT p.is_completed)
      OR ($3='completed' AND p.is_completed) OR ($3='archived' AND p.is_archived))
 AND ($4='' OR position(lower($4) in lower(p.title))>0)
ORDER BY t.project_id,t.id"#;

#[derive(sqlx::FromRow)]
struct Task {
    project_id: i64,
    title: String,
    color: String,
    is_completed: bool,
    is_archived: bool,
    all_day: bool,
    all_day_start: String,
    all_day_end: String,
    done: bool,
    progress: f64,
    starts: Option<NaiveDateTime>,
    ends: Option<NaiveDateTime>,
    first_day: Option<Date>,
    last_day: Option<Date>,
    due_day: Option<Date>,
    overdue: bool,
    elapsed: NaiveDateTime,
    elapsed_day: Date,
}

#[derive(Default, Serialize)]
struct Day {
    scheduled_projects: usize,
    elapsed_projects: usize,
    deadlines: usize,
    deadline_projects: usize,
}

#[derive(Default, Serialize)]
struct ResultSet {
    year: i32,
    timezone: String,
    today: String,
    first_year: i32,
    last_year: i32,
    days: BTreeMap<Date, Day>,
    projects: usize,
    scheduled_days: usize,
    elapsed_days: usize,
    dated_tasks: usize,
    ranged_tasks: usize,
    deadline_only_tasks: usize,
    undated_tasks: usize,
    incomplete_tasks: usize,
    done_tasks: usize,
    overdue_tasks: usize,
    excluded_tasks: usize,
    invalid_tasks: usize,
    items: Vec<Value>,
    total: usize,
    page: usize,
    total_pages: usize,
}

#[derive(Default)]
struct RowState {
    id: i64,
    title: String,
    color: String,
    completed: bool,
    archived: bool,
    start: Option<Date>,
    end: Option<Date>,
    next: Option<Date>,
    overdue: Option<Date>,
    last: Option<Date>,
    tasks: usize,
    ranges: usize,
    done: usize,
    late: usize,
    progress: f64,
    scheduled: Coverage,
    elapsed: Coverage,
    deadlines: BTreeMap<Date, (usize, usize)>,
}

// Two endpoint writes per clipped interval, one pass for the entire project.
// A year of 10,000 overlapping schedules has the same 367 slots as a single one.
struct Coverage([i64; 367]);
impl Default for Coverage {
    fn default() -> Self {
        Self([0; 367])
    }
}
impl Coverage {
    fn add(&mut self, year: i32, start: Date, end: Date) {
        if end < start || start.year() > year || end.year() < year {
            return;
        }
        let a = if start.year() == year {
            start.ordinal0() as usize
        } else {
            0
        };
        let b = if end.year() == year {
            end.ordinal() as usize
        } else {
            366
        };
        self.0[a] += 1;
        self.0[b] -= 1;
    }
    fn emit(&self, year: i32, mut on_day: impl FnMut(Date)) -> (usize, Vec<Value>) {
        let mut spans = Vec::new();
        let mut first = None;
        let mut last = None;
        let mut n = 0;
        let mut count = 0;
        for (i, diff) in self.0.iter().enumerate() {
            n += diff;
            if let Some(date) = Date::from_yo_opt(year, i as u32 + 1).filter(|_| n > 0) {
                first.get_or_insert(date);
                last = Some(date);
                count += 1;
                on_day(date);
            } else if let Some(start) = first.take() {
                spans.push(json!({"start":start,"end":last}));
            }
        }
        (count, spans)
    }
}
fn valid(date: Date) -> bool {
    (1970..=9998).contains(&date.year())
}
pub(super) fn civil(date: &str) -> Option<Date> {
    date.parse()
        .ok()
        .filter(|d| valid(*d) && date == d.to_string())
}
fn text(d: Option<Date>) -> String {
    d.map(|v| v.to_string()).unwrap_or_default()
}
fn before(slot: &mut Option<Date>, d: Date) {
    *slot = Some(slot.map_or(d, |old| old.min(d)))
}
fn after(slot: &mut Option<Date>, d: Date) {
    *slot = Some(slot.map_or(d, |old| old.max(d)))
}
impl ResultSet {
    fn include(&mut self, day: Date) {
        if self.first_year == 0 || self.first_year > day.year() {
            self.first_year = day.year()
        }
        self.last_year = self.last_year.max(day.year())
    }
    fn ingest(&mut self, record: &mut RowState, t: Task) {
        let dates = if t.all_day {
            civil(&t.all_day_start)
                .zip(civil(&t.all_day_end).and_then(|d| d.pred_opt()))
                .filter(|(s, e)| s <= e)
        } else {
            t.first_day
                .zip(t.last_day)
                .filter(|(s, e)| valid(*s) && valid(*e) && t.ends >= t.starts)
        };
        let due = t.due_day.filter(|d| valid(*d));
        let invalid = due != t.due_day
            || ((t.all_day || t.starts.is_some() && t.ends.is_some()) && dates.is_none());
        if invalid {
            self.invalid_tasks += 1
        } else if due.is_none() && dates.is_none() {
            if t.starts.is_none() && t.ends.is_none() {
                self.undated_tasks += 1
            } else {
                self.incomplete_tasks += 1
            }
            self.excluded_tasks += 1;
        }
        if let Some((a, b)) = dates {
            self.include(a);
            self.include(b)
        }
        if let Some(d) = due {
            self.include(d)
        }
        let range = dates.filter(|(s, e)| s.year() <= self.year && e.year() >= self.year);
        let node = due.filter(|d| d.year() == self.year);
        if range.is_none() && node.is_none() {
            return;
        }
        if record.tasks == 0 {
            record.id = t.project_id;
            record.title = t.title;
            record.color = t.color;
            record.completed = t.is_completed;
            record.archived = t.is_archived;
        }
        record.tasks += 1;
        self.dated_tasks += 1;
        if t.done {
            record.done += 1;
            self.done_tasks += 1;
            record.progress += 1.
        } else if t.progress.is_finite() {
            record.progress += t.progress.clamp(0., 1.)
        }
        if let Some(d) = due {
            after(&mut record.last, d);
            if !t.done && t.overdue {
                before(&mut record.overdue, d);
                record.late += 1;
                self.overdue_tasks += 1
            } else if !t.done {
                before(&mut record.next, d)
            }
        }
        if let Some(d) = node {
            let stats = record.deadlines.entry(d).or_default();
            stats.0 += 1;
            stats.1 += usize::from(t.done);
        }
        if let Some((a, b)) = range {
            self.ranged_tasks += 1;
            record.ranges += 1;
            before(&mut record.start, a);
            after(&mut record.end, b);
            record.scheduled.add(self.year, a, b);
            if t.starts.is_none_or(|start| start <= t.elapsed) {
                record.elapsed.add(self.year, a, b.min(t.elapsed_day));
            }
        } else {
            self.deadline_only_tasks += 1
        }
    }
    fn emit(&mut self, p: RowState, filter: Option<Date>, rows: &mut BTreeMap<(Date, i64), Value>) {
        if p.tasks == 0 {
            return;
        }
        self.projects += 1;
        let mut visible = filter.is_none_or(|d| p.deadlines.contains_key(&d));
        let (scheduled, spans) = p.scheduled.emit(self.year, |d| {
            self.days.entry(d).or_default().scheduled_projects += 1;
            visible |= filter == Some(d);
        });
        let (elapsed, elapsed_spans) = p.elapsed.emit(self.year, |d| {
            self.days.entry(d).or_default().elapsed_projects += 1
        });
        let first = p
            .start
            .into_iter()
            .chain(p.deadlines.keys().copied().take(1))
            .min();
        let mut deadlines = Vec::new();
        for (d, (n, done)) in p.deadlines {
            let day = self.days.entry(d).or_default();
            day.deadline_projects += 1;
            day.deadlines += n;
            if visible {
                deadlines.push(json!({"date":d,"count":n,"done":done,"open":n-done}));
            }
        }
        if visible && let Some(first) = first {
            self.total += 1;
            if rows.len() >= self.page * 24
                && rows
                    .last_key_value()
                    .is_some_and(|(k, _)| *k < (first, p.id))
            {
                return;
            }
            rows.insert((first,p.id),json!({
            "id":p.id,"title":p.title,"hex_color":p.color,"is_completed":p.completed,"is_archived":p.archived,
            "start_date":text(p.start),"end_date":text(p.end),"scheduled_days":scheduled,"elapsed_days":elapsed,
            "task_count":p.tasks,"ranged_tasks":p.ranges,"deadline_only_tasks":p.tasks-p.ranges,
            "deadline_days":deadlines,"done_tasks":p.done,"overdue_tasks":p.late,"progress":p.progress/p.tasks as f64,
            "next_deadline":text(p.next),"overdue_since":text(p.overdue),"last_deadline":text(p.last),
            "scheduled_spans":spans,"elapsed_spans":elapsed_spans
        }));
            if rows.len() > self.page * 24 {
                rows.pop_last();
            }
        }
    }
}

pub(super) async fn read(
    State(app): State<Application>,
    actor: AccountActor,
    query: std::result::Result<Query<Params>, axum::extract::rejection::QueryRejection>,
) -> Result<Json<Value>> {
    let Query(input) = query.map_err(|_| Problem::invalid())?;
    let page = input.page.unwrap_or(1);
    let year = input.year;
    let project = input.project.unwrap_or(0);
    let search = input.q.unwrap_or_default();
    let status = input.status.as_deref().unwrap_or("all");
    let tz = input.timezone.unwrap_or_else(|| "UTC".into());
    if !(1970..=9998).contains(&year)
        || !(1..=10000000).contains(&page)
        || project < 0
        || search.chars().count() > 250
        || !matches!(status, "all" | "active" | "completed" | "archived")
    {
        return Err(Problem::invalid());
    }
    let day = input
        .day
        .filter(|s| !s.is_empty())
        .map(|s| {
            civil(&s)
                .filter(|d| d.year() == year)
                .ok_or_else(history::invalid_date)
        })
        .transpose()?;
    let (mut tx, scope) = app.snapshot(&actor).await?;
    if tz != "UTC"
        && !sqlx::query_scalar::<_, bool>(
            "SELECT exists(SELECT 1 FROM pg_timezone_names WHERE name=$1)",
        )
        .bind(&tz)
        .fetch_one(&mut *tx)
        .await?
    {
        return Err(history::invalid_date());
    }
    let now = Utc::now();
    let today: Date = sqlx::query_scalar("SELECT ($1::timestamptz AT TIME ZONE $2)::date")
        .bind(now)
        .bind(&tz)
        .fetch_one(&mut *tx)
        .await?;
    let mut result = ResultSet {
        year,
        page,
        timezone: tz.clone(),
        today: today.to_string(),
        ..Default::default()
    };
    let mut record = RowState::default();
    let mut rows = BTreeMap::new();
    {
        let mut tasks = sqlx::query_as::<_, Task>(SCHEDULE)
            .bind(scope.ids())
            .bind(project)
            .bind(status)
            .bind(search)
            .bind(tz)
            .bind(now.naive_utc())
            .fetch(&mut *tx);
        while let Some(t) = tasks.try_next().await? {
            if record.tasks != 0 && record.id != t.project_id {
                result.emit(std::mem::take(&mut record), day, &mut rows);
            }
            result.ingest(&mut record, t);
        }
    }
    tx.commit().await?;
    result.emit(record, day, &mut rows);
    result.scheduled_days = result
        .days
        .values()
        .filter(|d| d.scheduled_projects > 0)
        .count();
    result.elapsed_days = result
        .days
        .values()
        .filter(|d| d.elapsed_projects > 0)
        .count();
    result.total_pages = result.total.div_ceil(24);
    result.items = rows.into_values().skip((page - 1) * 24).collect();
    Ok(app.envelope(
        "ProjectTimeline",
        serde_json::to_value(result).map_err(|_| Problem::invalid())?,
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn agent_project_and_page_stay_scoped() {
        let query =
            serde_json::from_value::<Params>(json!({"year":2020, "project":21, "page":2})).unwrap();
        assert_eq!((query.project, query.page), (Some(21), Some(2)));
        assert!(serde_json::from_value::<Params>(json!({"year":2020, "project":false})).is_err());
    }

    #[test]
    fn union_across_leap_day_and_year_boundary() {
        let mut dates = Coverage::default();
        for (start, end) in [
            ("2019-12-30", "2020-01-02"),
            ("2020-02-28", "2020-03-01"),
            ("2020-02-29", "2020-03-02"),
            ("2020-12-31", "2021-01-01"),
        ] {
            dates.add(2020, civil(start).unwrap(), civil(end).unwrap());
        }
        let (days, spans) = dates.emit(2020, |_| {});
        assert_eq!((days, spans.len()), (7, 3));
        assert_eq!(spans[1]["end"], "2020-03-02");
        assert_eq!(spans[2]["end"], "2020-12-31");
    }
}
