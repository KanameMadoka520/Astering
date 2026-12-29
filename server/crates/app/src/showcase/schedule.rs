//! Only explicitly allowlisted strings and times can enter Page. Sources
//! belong to the authenticated editor and cannot be serialized by public().
use super::{Application, DENIED, Draft, HeaderMap, Mode, Result, Serialize, TOO_MANY, ZERO};
use astering_project_core::GRANTS;
use chrono::{DateTime, Datelike, Duration, FixedOffset, NaiveDate, NaiveDateTime, TimeZone, Utc};
use futures_util::TryStreamExt;
use std::collections::BTreeMap;

type Time = DateTime<FixedOffset>;

#[derive(Serialize)]
pub(super) struct Preview {
    pub page: Page,
    sources: Vec<Source>,
}

#[derive(Serialize)]
struct Source {
    id: i64,
    project_id: i64,
    title: String,
}

#[derive(Serialize)]
pub(super) struct Page {
    custom_layout: bool,
    slug: String,
    title: String,
    intro: String,
    content: String,
    format: String,
    timezone: &'static str,
    generated_at: Time,
    pub published_at: String,
    until: Time,
    projects: Vec<String>,
    events: Vec<Event>,
    free: Vec<Interval>,
}

#[derive(Serialize)]
struct Event {
    all_day: bool,
    title: String,
    project: String,
    start: Time,
    end: Time,
    kind: &'static str,
}

#[derive(Clone, Copy, Debug, Serialize, PartialEq)]
struct Interval {
    start: Time,
    end: Time,
}

#[derive(sqlx::FromRow)]
struct Task {
    id: i64,
    project_id: i64,
    title: String,
    start_date: Option<NaiveDateTime>,
    end_date: Option<NaiveDateTime>,
    due_date: Option<NaiveDateTime>,
    all_day: bool,
    all_day_start: String,
    all_day_end: String,
}

fn midnight(date: NaiveDate, zone: FixedOffset) -> Option<Time> {
    zone.from_local_datetime(&date.and_hms_opt(0, 0, 0)?)
        .single()
}

impl Task {
    fn range(&self, zone: FixedOffset) -> Option<Interval> {
        let (start, end) = if self.all_day {
            (
                midnight(self.all_day_start.parse().ok()?, zone)?,
                midnight(self.all_day_end.parse().ok()?, zone)?,
            )
        } else {
            let start = self.start_date?;
            if start.year() <= 1 {
                return None;
            }
            (
                start.and_utc().fixed_offset(),
                self.end_date?.and_utc().fixed_offset(),
            )
        };
        (start < end).then_some(Interval { start, end })
    }

    fn event(&self, from: Time, until: Time, title: &str, project: &str) -> Option<Event> {
        if let Some(span) = self.range(*from.offset()) {
            let start = span.start.max(from);
            let end = span.end.min(until);
            if start < end {
                return Some(Event {
                    all_day: self.all_day,
                    title: title.into(),
                    project: project.into(),
                    start,
                    end,
                    kind: "busy",
                });
            }
        }
        let due = self.due_date?.and_utc().fixed_offset();
        (from <= due && due < until).then(|| Event {
            all_day: false,
            title: title.into(),
            project: project.into(),
            start: due,
            end: due,
            kind: "deadline",
        })
    }
}

// One pass over already sorted events, then a two-pointer sweep. Deadlines
// consume no time and a busy span may cross several contact windows.
fn available(from: Time, now: Time, draft: &Draft, events: &[Event]) -> Vec<Interval> {
    let mut busy = Vec::<Interval>::new();
    for event in events.iter().filter(|e| e.kind == "busy") {
        if let Some(prev) = busy.last_mut().filter(|b| event.start <= b.end) {
            prev.end = prev.end.max(event.end);
        } else {
            busy.push(Interval {
                start: event.start,
                end: event.end,
            });
        }
    }
    let mut free = Vec::new();
    let mut windows = busy.into_iter().peekable();
    for n in 0..draft.days {
        let day = from + Duration::days(n.into());
        if !draft
            .weekdays
            .as_deref()
            .unwrap_or_default()
            .contains(&(day.weekday().num_days_from_sunday() as u8))
        {
            continue;
        }
        let mut cursor = (day + Duration::hours(draft.start_hour.into())).max(now);
        let end = day + Duration::hours(draft.end_hour.into());
        while cursor < end {
            let Some(span) = windows.peek().filter(|s| s.start < end) else {
                free.push(Interval { start: cursor, end });
                break;
            };
            if cursor < span.start {
                free.push(Interval {
                    start: cursor,
                    end: span.start,
                })
            }
            cursor = cursor.max(span.end);
            if span.end <= end {
                windows.next();
            }
        }
    }
    free
}

// Same .81 limit of 40 x 50 per project plus a sentinel. No eager loading of
// task details, people, descriptions, labels, reminders, or attachments. For
// public busy-only projects the title does not even leave PostgreSQL.
const TASKS: &str = "SELECT p.project_id,t.id,
    CASE WHEN $2 OR p.project_id=ANY($3) THEN t.title ELSE '' END AS title,
    t.start_date,t.end_date,t.due_date,t.all_day,t.all_day_start,t.all_day_end
    FROM unnest($1::bigint[]) AS p(project_id)
    CROSS JOIN LATERAL (
        SELECT id,title,start_date,end_date,due_date,all_day,all_day_start,all_day_end
        FROM tasks WHERE project_id=p.project_id AND deleted_at IS NULL AND NOT coalesce(done,false)
        AND ((start_date < $5 AND end_date > $4) OR (due_date >= $4 AND due_date < $5)
            OR (all_day AND all_day_start < $7 AND all_day_end > $6))
        ORDER BY id LIMIT 2001
    ) AS t";

pub(super) async fn project(
    app: &Application,
    owner: i64,
    draft: &Draft,
    headers: &HeaderMap,
    preview: bool,
) -> Result<Preview> {
    draft.validate()?;
    let zh = headers
        .get("accept-language")
        .and_then(|v| v.to_str().ok())
        .and_then(|s| s.get(..2))
        .is_some_and(|s| s.eq_ignore_ascii_case("zh"));
    let (private, busy) = if zh {
        ("私人项目", "忙碌")
    } else {
        ("Private project", "Busy")
    };
    let now = Utc::now().with_timezone(&FixedOffset::east_opt(8 * 3600).ok_or(DENIED)?);
    let from = midnight(now.date_naive(), *now.offset()).ok_or(DENIED)?;
    let until = from + Duration::days(draft.days.into());

    let mut ids = Vec::new();
    let mut titles = Vec::new();
    let mut rules = BTreeMap::new();
    let mut projects = Vec::new();
    for p in draft.projects.iter().flatten() {
        if p.mode == Mode::Hidden {
            continue;
        }
        let alias = if p.alias.is_empty() {
            private
        } else {
            &p.alias
        };
        ids.push(p.id);
        if p.mode == Mode::Titles {
            titles.push(p.id)
        }
        rules.insert(p.id, (alias, p.mode, 0_usize));
        projects.push(alias.to_owned());
    }
    let overrides = draft
        .tasks
        .iter()
        .flatten()
        .map(|t| (t.id, t))
        .collect::<BTreeMap<_, _>>();
    let mut events = Vec::new();
    let mut sources = Vec::new();
    let mut bytes = 0_usize;
    let mut tx = app.0.pool.begin().await?;
    sqlx::query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY")
        .execute(&mut *tx)
        .await?;
    let active = sqlx::query_scalar::<_, bool>(
        "SELECT EXISTS(SELECT FROM users WHERE id=$1 AND status=0 AND COALESCE(bot_owner_id,0)=0)",
    )
    .bind(owner)
    .fetch_one(&mut *tx)
    .await?;
    if !active {
        return Err(DENIED);
    }
    if !ids.is_empty() {
        let visible=sqlx::query_scalar::<_,i64>(const_str::concat!("SELECT count(*) FROM (", GRANTS, ") AS scope(id,permission)
            JOIN projects p ON p.id=scope.id WHERE scope.id=ANY($2) AND scope.permission BETWEEN 0 AND 2"))
            .bind(owner).bind(&ids).fetch_one(&mut *tx).await?;
        if visible != ids.len() as i64 {
            return Err(DENIED);
        }
        let mut rows = sqlx::query_as::<_, Task>(TASKS)
            .bind(&ids)
            .bind(preview)
            .bind(titles)
            .bind(from.naive_utc())
            .bind(until.naive_utc())
            .bind(from.date_naive().to_string())
            .bind(until.date_naive().to_string())
            .fetch(&mut *tx);
        while let Some(task) = rows.try_next().await? {
            let (alias, mode, count) = rules.get_mut(&task.project_id).ok_or(DENIED)?;
            *count += 1;
            bytes = bytes.saturating_add(task.title.len());
            if *count > 2000 || bytes > 8 * 1024 * 1024 {
                return Err(TOO_MANY);
            }
            if preview {
                sources.push(Source {
                    id: task.id,
                    project_id: task.project_id,
                    title: task.title.clone(),
                })
            }
            let rule = overrides.get(&task.id);
            if rule.is_some_and(|t| t.hidden) {
                continue;
            }
            let title = rule
                .map(|t| t.alias.as_str())
                .filter(|s| !s.is_empty())
                .unwrap_or(if *mode == Mode::Titles {
                    &task.title
                } else {
                    busy
                });
            if let Some(event) = task.event(from, until, title, alias) {
                events.push(event)
            }
        }
    }
    tx.commit().await?;
    events.sort_by_key(|event| event.start);
    let free = available(from, now, draft, &events);
    Ok(Preview {
        sources,
        page: Page {
            custom_layout: draft.custom_layout,
            slug: draft.slug.clone(),
            title: draft.title.clone(),
            intro: draft.intro.clone(),
            content: draft.content.clone(),
            format: draft.format.clone(),
            timezone: "Asia/Shanghai",
            generated_at: now,
            published_at: ZERO.into(),
            until,
            projects,
            events,
            free,
        },
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::showcase::Document;

    fn start() -> Time {
        "2026-12-27T00:00:00+08:00".parse().unwrap()
    }

    #[test]
    fn merged_cross_day_windows_exclude_deadlines_and_past_hours() {
        let start = start();
        let mut d = Document::default().draft;
        d.days = 3;
        d.weekdays = Some(vec![0, 1, 2]);
        let at = |n| start + Duration::hours(n);
        let event = |a, b| Event {
            start: at(a),
            end: at(b),
            all_day: false,
            title: String::new(),
            project: String::new(),
            kind: if a == b { "deadline" } else { "busy" },
        };
        let blocked = [
            event(8, 12),
            event(11, 14),
            event(15, 15),
            event(16, 60),
            event(65, 67),
        ];
        let free = available(start, at(10), &d, &blocked);
        let expected = |a, b| Interval {
            start: at(a),
            end: at(b),
        };
        assert_eq!(
            free,
            vec![expected(14, 16), expected(60, 65), expected(67, 69)]
        );
        assert_eq!(available(start, at(20), &d, &[])[0], expected(20, 21));
    }

    #[test]
    fn explicit_civil_range_and_due_fallback() {
        let from = start();
        let until = from + Duration::days(2);
        let mut task = Task {
            id: 1,
            project_id: 2,
            title: String::new(),
            all_day: true,
            all_day_start: "2026-12-24".into(),
            all_day_end: "2026-12-28".into(),
            start_date: None,
            end_date: None,
            due_date: Some((from + Duration::hours(9)).naive_utc()),
        };
        let event = task.event(from, until, "busy", "p").unwrap();
        assert!(event.all_day);
        assert_eq!(event.start, from);
        assert_eq!(event.end, from + Duration::days(1));
        task.all_day_end = "2026-12-26".into();
        assert_eq!(
            task.event(from, until, "busy", "p").unwrap().kind,
            "deadline"
        );
        task.due_date = Some(until.naive_utc());
        assert!(task.event(from, until, "busy", "p").is_none());
    }
}
