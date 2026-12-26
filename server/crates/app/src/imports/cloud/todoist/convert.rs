use super::*;
use chrono::{NaiveDate, NaiveDateTime};

fn color(name: &str) -> String {
    match name {
        "berry_red" => "b8256f",
        "red" => "db4035",
        "orange" => "ff9933",
        "yellow" => "fad000",
        "olive_green" => "afb83b",
        "lime_green" => "7ecc49",
        "green" => "299438",
        "mint_green" => "6accbc",
        "teal" => "158fad",
        "sky_blue" => "14aaf5",
        "light_blue" => "96c3eb",
        "blue" => "4073ff",
        "grape" => "884dff",
        "violet" => "af38eb",
        "lavender" => "eb96eb",
        "magenta" => "e05194",
        "salmon" => "ff8d85",
        "charcoal" => "808080",
        "grey" => "b8b8b8",
        "taupe" => "ccac93",
        _ => "",
    }
    .into()
}
fn date(raw: &str) -> Result<DateTime<Utc>> {
    if let Ok(dt) = DateTime::parse_from_rfc3339(raw) {
        return Ok(dt.to_utc());
    }
    if let Ok(local) = raw.parse::<NaiveDateTime>() {
        return Ok(local.and_utc());
    }
    raw.parse::<NaiveDate>()
        .ok()
        .and_then(|d| d.and_hms_opt(23, 59, 0))
        .map(|d| d.and_utc())
        .ok_or(INVALID)
}
fn repeat(due: &Due) -> i64 {
    if !due.is_recurring {
        return 0;
    }
    let lower = due.string.to_lowercase();
    let parts = lower
        .split_whitespace()
        .take_while(|s| !matches!(*s, "at" | "@"))
        .collect::<Vec<_>>();
    let words = parts.strip_prefix(&["every"]).unwrap_or(&parts);
    let (interval, unit) = match words {
        [unit] => (1, *unit),
        ["other", unit] => (2, *unit),
        [n, unit] => (n.parse::<i64>().unwrap_or_default(), *unit),
        _ => return 0,
    };
    let days = match unit {
        "day" | "days" | "daily" => 1,
        "week" | "weeks" | "weekly" => 7,
        "month" | "months" | "monthly" => 30,
        "year" | "years" | "yearly" | "annually" => 365,
        _ => return 0,
    };
    interval
        .checked_mul(days * 86400)
        .filter(|n| (1..=315360000).contains(n))
        .unwrap_or_default()
}
fn append(target: &mut String, body: &str) {
    if !target.is_empty() {
        target.push('\n');
    }
    target.push_str(body);
}

pub(super) async fn projects(api: &mut (impl Api + Send), mut data: Cloud) -> Result<Vec<Project>> {
    let mut list = vec![Project {
        id: 1,
        title: "Migrated from todoist".into(),
        ..Default::default()
    }];
    data.projects
        .sort_by(|a, b| (&a.order_key, a.child_order).cmp(&(&b.order_key, b.child_order)));
    let mut ids = HashMap::new();
    let mut parents = Vec::new();
    for p in data.projects {
        if p.is_deleted {
            continue;
        }
        segment(&p.id)?;
        let idx = list.len();
        if ids.insert(p.id, idx).is_some() {
            return Err(INVALID);
        }
        parents.push((idx, p.parent_id));
        list.push(Project {
            id: idx as i64 + 1,
            title: p.name,
            hex_color: color(&p.color),
            archived: p.is_archived,
            ..Default::default()
        });
    }
    for (idx, source) in parents {
        let parent = source
            .and_then(|id| ids.get(&id).copied())
            .unwrap_or_default();
        list[idx].parent = Some(list[parent].id);
    }
    let mut lanes = HashMap::new();
    data.sections
        .sort_by(|a, b| (&a.order_key, a.section_order).cmp(&(&b.order_key, b.section_order)));
    for lane in data.sections {
        if lane.is_deleted {
            continue;
        }
        if let Some(&p) = ids.get(&lane.project_id) {
            let bucket = list[p].buckets.len();
            list[p].buckets.push(lane.name);
            lanes.insert((p, lane.id), bucket);
        }
    }
    let mut project_notes = HashSet::new();
    for comment in data.project_notes {
        if comment.is_deleted || (!comment.id.is_empty() && !project_notes.insert(comment.id)) {
            continue;
        }
        if let Some(&p) = comment.project_id.as_ref().and_then(|p| ids.get(p)) {
            append(&mut list[p].description, &comment.content);
        }
    }
    let mut tags = HashMap::new();
    for label in data.labels {
        tags.insert(label.name, color(&label.color));
    }
    let mut tasks = HashMap::new();
    let mut edges = Vec::new();
    data.items
        .sort_by(|a, b| (&a.order_key, a.child_order).cmp(&(&b.order_key, b.child_order)));
    for item in data.items {
        let Some(&p) = ids.get(&item.project_id) else {
            continue;
        };
        if item.is_deleted || tasks.contains_key(&item.id) {
            continue;
        }
        segment(&item.id)?;
        let index = list[p].tasks.len();
        let id = tasks.len() as i64 + 1;
        tasks.insert(item.id, (p, index));
        if let Some(parent) = item.parent_id {
            edges.push((p, index, parent));
        }
        let bucket = item
            .section_id
            .and_then(|sid| lanes.get(&(p, sid)).copied());
        let priority = if item.priority <= 1 { 0 } else { item.priority };
        let labels = item
            .labels
            .into_iter()
            .filter(|title| !title.is_empty())
            .map(|title| Label {
                color: tags.get(&title).cloned().unwrap_or_default(),
                title,
                id: None,
            })
            .collect();
        let mut task = Task {
            id,
            title: item.content,
            description: item.description,
            priority,
            bucket,
            created: item.added_at,
            done: item.checked,
            done_at: item.completed_at,
            labels,
            ..Default::default()
        };
        if let Some(due) = item.due {
            task.due = Some(date(&due.date)?);
            task.repeat_after = repeat(&due);
        }
        list[p].tasks.push(task);
    }
    for (p, idx, parent) in edges {
        if let Some(&(parent_p, parent_idx)) = tasks.get(&parent) {
            let parent_id = list[parent_p].tasks[parent_idx].id;
            list[p].tasks[idx].parent = Some(parent_id);
            list[p].tasks[idx].parent_project = Some(list[parent_p].id);
        }
    }
    let mut notes = HashSet::new();
    for note in data.notes {
        if note.is_deleted || (!note.id.is_empty() && !notes.insert(note.id)) {
            continue;
        }
        let Some(&(p, idx)) = note.item_id.as_ref().and_then(|k| tasks.get(k)) else {
            continue;
        };
        let task = &mut list[p].tasks[idx];
        append(&mut task.description, &note.content);
        if let Some(file) = note.file_attachment
            && let Ok(url) = url::Url::parse(&file.file_url)
            && url.scheme() == "https"
            && url.username().is_empty()
            && url.password().is_none()
        {
            match api.attachment(url.as_str()).await {
                Ok(data) => task.attachments.push(Attachment {
                    name: file.file_name,
                    mime: file.file_type,
                    data,
                    created: note.posted_at,
                    ..Default::default()
                }),
                Err(
                    Problem::Request(StatusCode::PAYLOAD_TOO_LARGE, ..)
                    | Problem::Request(_, 14018, _),
                ) => return Err(LARGE),
                Err(_) => tracing::warn!("Unavailable Todoist attachment omitted"),
            }
        }
    }
    let mut reminders = HashSet::new();
    for alarm in data.reminders {
        if alarm.is_deleted || (!alarm.id.is_empty() && !reminders.insert(alarm.id)) {
            continue;
        }
        let Some(&(p, idx)) = tasks.get(&alarm.item_id) else {
            continue;
        };
        let task = &mut list[p].tasks[idx];
        if let Some(due) = alarm.due {
            task.reminders.push(Reminder {
                reminder: Some(date(&due.date)?),
                ..Default::default()
            });
        } else if task.due.is_some() && alarm.mm_offset > 0 {
            task.reminders.push(Reminder {
                relative_to: "due_date".into(),
                relative_period: alarm.mm_offset.checked_mul(-60).ok_or(INVALID)?,
                ..Default::default()
            });
        }
    }
    Ok(list)
}
