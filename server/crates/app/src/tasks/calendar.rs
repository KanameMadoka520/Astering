//! An interval query on existing tasks. Civil days are not 86400-second slots.
//! Only the requested page is materialized. No task relations or attachments.
use super::*;
use axum::http::StatusCode;
use chrono::{Datelike, Duration, NaiveDate, NaiveDateTime, NaiveTime, TimeZone};
use chrono_tz::Tz;

fn bad(msg: &'static str) -> Problem {
    Problem::Request(StatusCode::BAD_REQUEST, 0, msg)
}

fn civil(value: &str) -> Result<NaiveDate> {
    value
        .parse::<NaiveDate>()
        .ok()
        .filter(|d| d.to_string() == value && (1970..=9998).contains(&d.year()))
        .ok_or_else(|| bad("Use a valid YYYY-MM-DD date between 1970 and 9998."))
}
fn start(label: NaiveDate, tz: Tz) -> Result<NaiveDateTime> {
    let midnight = label.and_time(NaiveTime::MIN);
    let local = |n| {
        tz.from_local_datetime(&(midnight + Duration::seconds(n)))
            .earliest()
    };
    if let Some(value) = local(0) {
        return Ok(value.naive_utc());
    }
    // The old API accepts a skipped midnight but rejects an entirely missing date.
    let mut hi = 43200;
    let mut lo = 0;
    let absent =
        || bad("The requested range contains a civil date that does not exist in this timezone.");
    if local(hi).is_none() {
        return Err(absent());
    }
    while lo < hi {
        let mid = (lo + hi) / 2;
        if local(mid).is_some() {
            hi = mid
        } else {
            lo = mid + 1
        }
    }
    local(hi).map(|d| d.naive_utc()).ok_or_else(absent)
}
fn bounds(from: &str, to: &str, zone: &str) -> Result<(NaiveDateTime, NaiveDateTime, Vec<Value>)> {
    let tz = zone
        .parse::<Tz>()
        .map_err(|_| bad("Use a valid IANA timezone."))?;
    let first = civil(from)?;
    let count = (civil(to)? - first).num_days();
    if !(1..=62).contains(&count) {
        return Err(bad(
            "The calendar range must contain between 1 and 62 civil days; to is exclusive.",
        ));
    }
    let left = start(first, tz)?;
    let mut cursor = left;
    let mut days = Vec::with_capacity(count as usize);
    for i in 0..count {
        let date = first + Duration::days(i);
        let next = start(date + Duration::days(1), tz)?;
        if next <= cursor {
            return Err(bad(
                "The requested timezone has an unsupported civil-day transition.",
            ));
        }
        days.push(json!({"date":date,"start_at":stamp(Some(cursor)),"end_at":stamp(Some(next))}));
        cursor = next;
    }
    Ok((left, cursor, days))
}

const WINDOW: &str = " FROM tasks t JOIN projects p ON t.project_id=p.id
WHERE t.project_id=ANY($1) AND ($2::bigint=0 OR t.project_id=$2)
 AND t.deleted_at IS NULL AND ($3 OR NOT p.is_archived)
 AND ($4::boolean IS NULL OR coalesce(t.done,false)=$4)
 AND ((t.start_date >= $5 AND t.start_date < $6)
 OR (t.end_date >= $5 AND t.end_date < $6)
 OR (t.due_date >= $5 AND t.due_date < $6)
 OR (t.start_date > timestamp '0001-01-01' AND t.start_date < $6 AND t.end_date > $5)
 OR (t.all_day AND t.all_day_start < $8 AND t.all_day_end > $7))";
const FIELDS: &str =
    "SELECT t.id,t.title,t.project_id,p.title project_title,coalesce(p.hex_color,'') project_color,
 coalesce(t.hex_color,'') hex_color,coalesce(t.priority,0) priority,coalesce(t.done,false) done,
 t.start_date,t.end_date,t.due_date,t.all_day,t.all_day_start,t.all_day_end,t.updated";

#[derive(sqlx::FromRow)]
struct Item {
    id: i64,
    title: String,
    project_id: i64,
    project_title: String,
    project_color: String,
    hex_color: String,
    priority: i64,
    done: bool,
    start_date: Option<NaiveDateTime>,
    end_date: Option<NaiveDateTime>,
    due_date: Option<NaiveDateTime>,
    all_day: bool,
    all_day_start: String,
    all_day_end: String,
    updated: NaiveDateTime,
}

impl Item {
    fn json(self) -> Value {
        json!({"id":self.id,"title":self.title,"project_id":self.project_id,"project_title":self.project_title,
 "project_color":self.project_color,"hex_color":self.hex_color,"priority":self.priority,"done":self.done,
 "start_date":stamp(self.start_date),"end_date":stamp(self.end_date),"due_date":stamp(self.due_date),
 "all_day":self.all_day,"all_day_start":self.all_day_start,"all_day_end":self.all_day_end,"updated":stamp(Some(self.updated))})
    }
}

pub(crate) async fn read<S: Subject>(
    State(app): State<Application>,
    actor: S,
    RawQuery(q): RawQuery,
) -> Result<Json<Value>> {
    let page = Page::parse(q.as_deref(), app.0.page_max)?;
    let from = page.get("from");
    let to = page.get("to");
    if from.is_empty() || to.is_empty() {
        return Err(Problem::invalid());
    }
    let project = match page.get("project_id") {
        "" => 0,
        raw => raw
            .parse::<i64>()
            .ok()
            .filter(|p| *p >= 0)
            .ok_or_else(Problem::invalid)?,
    };
    if page.number > 10_000_000 {
        return Err(bad("Invalid calendar project or pagination parameters."));
    }
    let done = match page.get("done") {
        "" | "open" => Some(false),
        "all" => None,
        "done" => Some(true),
        _ => return Err(Problem::invalid()),
    };
    let archived = match page.get("include_archived") {
        "" | "false" | "0" => false,
        "true" | "1" => true,
        _ => return Err(Problem::invalid()),
    };
    let (mut tx, acl) = app.snapshot(&actor).await?;
    let zone = super::timezone(&mut tx, &app, &actor, page.get("timezone")).await?;
    let (left, right, days) = bounds(from, to, &zone)?;
    let ids = acl.ids();
    macro_rules! scope {
        ($q:expr) => {
            $q.bind(&ids)
                .bind(project)
                .bind(archived)
                .bind(done)
                .bind(left)
                .bind(right)
                .bind(from)
                .bind(to)
        };
    }
    let total: i64 = scope!(sqlx::query_scalar(&format!("SELECT count(*){WINDOW}")))
        .fetch_one(&mut *tx)
        .await?;
    let rows = if total > page.offset {
        scope!(sqlx::query_as::<_, Item>(&format!(
            "{FIELDS}{WINDOW} ORDER BY t.id LIMIT $9 OFFSET $10"
        )))
        .bind(page.size)
        .bind(page.offset)
        .fetch_all(&mut *tx)
        .await?
    } else {
        vec![]
    };
    tx.commit().await?;
    let mut data = page.response(
        &app,
        "CalendarTasksResponse",
        rows.into_iter().map(Item::json).collect(),
        total,
    );
    data.0["from"] = from.into();
    data.0["to"] = to.into();
    data.0["timezone"] = zone.into();
    data.0["days"] = Value::Array(days);
    Ok(data)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn civil_day_boundaries() {
        for (zone, from, to, start, hours) in [
            (
                "America/New_York",
                "2024-03-10",
                "2024-03-11",
                "2024-03-10T05:00:00Z",
                23,
            ),
            (
                "America/New_York",
                "2024-11-03",
                "2024-11-04",
                "2024-11-03T04:00:00Z",
                25,
            ),
            (
                "Asia/Shanghai",
                "2024-02-29",
                "2024-03-01",
                "2024-02-28T16:00:00Z",
                24,
            ),
            (
                "America/Santiago",
                "2024-09-08",
                "2024-09-09",
                "2024-09-08T04:00:00Z",
                23,
            ),
        ] {
            let (a, b, d) = bounds(from, to, zone).unwrap();
            assert_eq!(d[0]["start_at"], start);
            assert_eq!((b - a).num_hours(), hours);
        }
        assert!(bounds("2011-12-29", "2011-12-31", "Pacific/Apia").is_err());
        assert_eq!(
            bounds("2023-12-31", "2024-03-02", "UTC").unwrap().2.len(),
            62
        );
        for end in ["2024-03-03", "2024-02-30", "2023-12-31", "2024-3-01"] {
            assert!(bounds("2023-12-31", end, "UTC").is_err());
        }
    }
}
