//! Shared GET / REPORT serializer. Read descriptions only after explicit
//! authorization and a byte budget. Batched expansion avoids per-task queries.
use super::{
    agenda::{Collection, Member},
    *,
};
use chrono::{Datelike, NaiveDate};
use std::fmt::Write;
pub(super) mod filter;

type Time = NaiveDateTime;
#[derive(sqlx::FromRow)]
struct Todo {
    id: i64,
    uid: String,
    title: String,
    description: Option<String>,
    created: Time,
    updated: Time,
    priority: Option<i64>,
    hex_color: Option<String>,
    done: Option<bool>,
    done_at: Option<Time>,
    all_day: bool,
    all_day_start: String,
    all_day_end: String,
    start_date: Option<Time>,
    end_date: Option<Time>,
    due_date: Option<Time>,
    repeat_after: Option<i64>,
    repeat_mode: i32,
}
#[derive(sqlx::FromRow)]
struct Alarm {
    task_id: i64,
    reminder: Option<Time>,
    relative_period: Option<i64>,
    relative_to: Option<String>,
}
#[derive(Default)]
struct Extra {
    labels: Vec<String>,
    links: Vec<(String, String)>,
    alarms: Vec<Alarm>,
}

fn text(input: &str) -> String {
    input
        .replace("\r\n", "\n")
        .replace('\r', "\n")
        .replace('\\', "\\\\")
        .replace('\n', "\\n")
        .replace(',', "\\,")
        .replace(';', "\\;")
}
fn when(time: Time) -> String {
    time.format("%Y%m%dT%H%M%SZ").to_string()
}
fn instant(t: Option<Time>) -> Option<Time> {
    t.filter(|v| v.and_utc().timestamp() > 0)
}
pub(super) fn monthly_day(civil: &str, due: Option<Time>, start: Option<Time>) -> Result<u32> {
    if civil.is_empty() {
        Ok(instant(due).or(instant(start)).map_or(1, |t| t.day()))
    } else {
        Ok(civil.parse::<NaiveDate>().map_err(|_| invalid())?.day())
    }
}
fn color(buffer: &mut String, color: &str) {
    if color.len() == 6 && color.bytes().all(|c| c.is_ascii_hexdigit()) {
        for field in [
            "X-APPLE-CALENDAR-COLOR",
            "X-OUTLOOK-COLOR",
            "X-FUNAMBOL-COLOR",
            "COLOR",
        ] {
            let _ = writeln!(buffer, "{field}:#{color}FF");
        }
    }
}
pub(super) const INTERVALS: [(&str, i64); 6] = [
    ("WEEKLY", 604800),
    ("DAILY", 86400),
    ("HOURLY", 3600),
    ("MINUTELY", 60),
    ("SECONDLY", 1),
    ("MONTHLY", 0),
];

fn todo(task: &Todo, more: Extra) -> Result<String> {
    let summary = text(&task.title);
    let mut doc = format!(
        "BEGIN:VTODO\nUID:{}\nDTSTAMP:{}\nSUMMARY:{summary}\n",
        text(&task.uid),
        when(task.updated)
    );
    color(&mut doc, task.hex_color.as_deref().unwrap_or_default());
    if task.all_day {
        let start = task
            .all_day_start
            .parse::<NaiveDate>()
            .map_err(|_| invalid())?;
        let end = task
            .all_day_end
            .parse::<NaiveDate>()
            .map_err(|_| invalid())?;
        if end <= start {
            return Err(invalid());
        }
        let _ = writeln!(
            doc,
            "DTSTART;VALUE=DATE:{}\nDURATION:P{}D",
            start.format("%Y%m%d"),
            (end - start).num_days()
        );
    } else {
        for (key, t) in [("DTSTART", task.start_date), ("DTEND", task.end_date)] {
            if let Some(t) = instant(t) {
                let _ = writeln!(doc, "{key}:{}", when(t));
            }
        }
    }
    let body = astering_richtext::markdown(task.description.as_deref().unwrap_or_default())
        .map_err(|_| invalid())?;
    if !body.is_empty() {
        let _ = writeln!(doc, "DESCRIPTION:{}", text(&body));
    }
    if task.done == Some(true) {
        if let Some(t) = instant(task.done_at) {
            let _ = writeln!(doc, "COMPLETED:{}", when(t));
        }
        doc.push_str("STATUS:COMPLETED\n")
    } else {
        doc.push_str("STATUS:NEEDS-ACTION\n")
    }
    if let Some(t) = instant(task.due_date) {
        let _ = writeln!(
            doc,
            "{}DUE:{}",
            if task.all_day { "X-VIKUNJA-" } else { "" },
            when(t)
        );
    }
    let _ = writeln!(doc, "CREATED:{}", when(task.created));
    if let Some(v) = task.priority.filter(|v| (1..=5).contains(v)) {
        let _ = writeln!(doc, "PRIORITY:{}", [0, 9, 5, 3, 2, 1][v as usize]);
    }
    if task.repeat_mode == 1 {
        let civil = if task.all_day {
            task.all_day_start.as_str()
        } else {
            ""
        };
        let day = monthly_day(civil, task.due_date, task.start_date)?;
        let _ = writeln!(doc, "RRULE:FREQ=MONTHLY;BYMONTHDAY={day:02}");
    } else if let Some(seconds) = task.repeat_after.filter(|s| *s > 0)
        && let Some((freq, interval)) = INTERVALS.iter().find(|(_, i)| *i > 0 && seconds % i == 0)
    {
        let _ = writeln!(doc, "RRULE:FREQ={freq};INTERVAL={}", seconds / interval);
    }
    if !more.labels.is_empty() {
        let _ = writeln!(doc, "CATEGORIES:{}", more.labels.join(","));
    }
    let _ = writeln!(doc, "LAST-MODIFIED:{}", when(task.updated));
    for alarm in more.alarms {
        let line = match alarm.relative_to.as_deref().unwrap_or_default() {
            "routine_period_end" => continue,
            kind @ ("start_date" | "end_date" | "due_date") if !task.all_day => {
                let seconds = alarm.relative_period.unwrap_or(0);
                format!(
                    "RELATED={}:{}PT{}S",
                    if kind == "start_date" { "START" } else { "END" },
                    if seconds < 0 { "-" } else { "" },
                    seconds.unsigned_abs()
                )
            }
            _ => match instant(alarm.reminder) {
                Some(time) => format!("VALUE=DATE-TIME:{}", when(time)),
                None => continue,
            },
        };
        if doc.len() + summary.len() > MAX_INPUT {
            return Err(limit());
        }
        let _ = writeln!(
            doc,
            "BEGIN:VALARM\nTRIGGER;{line}\nACTION:DISPLAY\nDESCRIPTION:{summary}\nEND:VALARM"
        );
    }
    for (kind, uid) in more.links {
        let _ = writeln!(
            doc,
            "RELATED-TO;RELTYPE={}:{}",
            if kind == "parenttask" {
                "PARENT"
            } else {
                "CHILD"
            },
            text(&uid)
        );
    }
    doc.push_str("END:VTODO\n");
    Ok(doc)
}

pub(super) async fn contents(
    db: &mut PgConnection,
    acl: &Access,
    members: &[Member],
    filter: Option<&filter::Filter>,
) -> Result<BTreeMap<i64, String>> {
    if members.iter().map(|m| m.bytes).sum::<i64>() > MAX_OUTPUT as i64 {
        return Err(limit());
    }
    let mut contents = BTreeMap::new();
    let mut total = 0;
    for chunk in members.chunks(512) {
        let ids = chunk
            .iter()
            .filter(|m| !m.deleted)
            .map(|m| m.id)
            .collect::<Vec<_>>();
        let mut extra = BTreeMap::<i64, Extra>::new();
        let tasks: Vec<Todo> = sqlx::query_as(
            "SELECT * FROM tasks WHERE id=ANY($1) AND deleted_at IS NULL AND project_id=ANY($2)",
        )
        .bind(&ids)
        .bind(acl.ids())
        .fetch_all(&mut *db)
        .await?;
        if tasks.len() != ids.len() {
            return Err(Problem::conflict());
        }
        let labels:Vec<(i64,String)>=sqlx::query_as("SELECT lt.task_id,l.title FROM label_tasks lt JOIN labels l ON l.id=lt.label_id WHERE lt.task_id=ANY($1) ORDER BY l.id LIMIT 50001")
            .bind(&ids).fetch_all(&mut *db).await?;
        let links:Vec<(i64,String,String)>=sqlx::query_as("SELECT r.task_id,r.relation_kind,t.uid FROM task_relations r JOIN tasks t ON t.id=r.other_task_id WHERE r.task_id=ANY($1) AND r.relation_kind IN ('parenttask','subtask') AND t.deleted_at IS NULL AND t.uid<>'' AND t.project_id=ANY($2) ORDER BY r.id LIMIT 50001")
            .bind(&ids).bind(acl.ids()).fetch_all(&mut *db).await?;
        let alarms:Vec<Alarm>=sqlx::query_as("SELECT task_id,reminder,relative_period,relative_to FROM task_reminders WHERE task_id=ANY($1) ORDER BY id LIMIT 50001")
            .bind(&ids).fetch_all(&mut *db).await?;
        if [labels.len(), links.len(), alarms.len()]
            .iter()
            .any(|l| *l > MAX_MEMBERS)
        {
            return Err(limit());
        }
        for (id, title) in labels {
            extra.entry(id).or_default().labels.push(text(&title));
        }
        for (id, kind, uid) in links {
            extra.entry(id).or_default().links.push((kind, uid));
        }
        for a in alarms {
            extra.entry(a.task_id).or_default().alarms.push(a);
        }
        let filter = filter.cloned().unwrap_or_default();
        let batch = crate::markup::convert(move || {
            let mut rows = Vec::with_capacity(tasks.len());
            for task in tasks {
                if !filter.matches_dates(&task)? {
                    continue;
                }
                let body = todo(&task, extra.remove(&task.id).unwrap_or_default())?;
                total += body.len();
                if total > MAX_OUTPUT {
                    return Err(limit());
                }
                if filter.matches_text(&body) {
                    rows.push((task.id, body));
                }
            }
            Ok((total, rows))
        })
        .await?;
        total = batch.0;
        contents.extend(batch.1);
    }
    Ok(contents)
}

/// Fold at UTF-8 scalar boundaries, counting the continuation space in the
/// next physical line's 75-octet budget (RFC 5545 §3.1).
pub(super) fn wrap<'a>(
    project: Option<&Collection>,
    items: impl Iterator<Item = &'a str>,
) -> Result<String> {
    let mut meta = format!(
        "BEGIN:VCALENDAR\nVERSION:2.0\nX-PUBLISHED-TTL:PT4H\nX-WR-CALNAME:{}\nPRODID:-//Astering//EN\n",
        project.map(|p| text(&p.title)).unwrap_or_default()
    );
    if let Some(p) = project {
        color(&mut meta, &p.color)
    }
    let mut out = String::new();
    let mut push = |doc: &str| -> Result<()> {
        for mut line in doc.lines() {
            let mut n = 75;
            while line.len() > n {
                while !line.is_char_boundary(n) {
                    n -= 1
                }
                out.push_str(&line[..n]);
                out.push_str("\r\n ");
                line = &line[n..];
                n = 74;
            }
            out.push_str(line);
            out.push_str("\r\n");
        }
        if out.len() > MAX_OUTPUT {
            return Err(limit());
        }
        Ok(())
    };
    push(&meta)?;
    for item in items {
        push(item)?
    }
    push("END:VCALENDAR")?;
    Ok(out)
}
