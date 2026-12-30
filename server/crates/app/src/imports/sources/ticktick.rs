//! TickTick has an unstructured multi-line preamble, followed by ordinary
//! CSV. Only inspect lines while locating the header, never for data rows.
use super::*;
use chrono::NaiveDateTime;
use std::collections::{BTreeMap, HashMap};

fn stamp(raw: &str) -> Result<Option<DateTime<Utc>>> {
    if raw.trim().is_empty() {
        return Ok(None);
    }
    DateTime::parse_from_rfc3339(raw)
        .or_else(|_| DateTime::parse_from_str(raw, "%Y-%m-%dT%H:%M:%S%z"))
        .map(|v| v.to_utc())
        .or_else(|_| NaiveDateTime::parse_from_str(raw, "%Y-%m-%d %H:%M:%S").map(|v| v.and_utc()))
        .map(Some)
        .map_err(|_| invalid())
}

// TickTick stores an advance duration. Match the legacy 30/365 day
// convention and keep seconds relative to the deadline.
fn advance(raw: &str) -> Option<i64> {
    let source = raw
        .trim()
        .strip_prefix('+')
        .unwrap_or(raw.trim())
        .strip_prefix('P')?;
    let mut time = false;
    let mut secs = 0.;
    let mut start = 0;
    for (i, c) in source.char_indices() {
        if c == 'T' && i == start && !time {
            time = true;
            start = i + 1;
            continue;
        }
        if c.is_ascii_digit() || c == '.' {
            continue;
        }
        let rate = match (time, c) {
            (false, 'Y') => 365. * 86400.,
            (false, 'M') => 30. * 86400.,
            (false, 'W') => 7. * 86400.,
            (false, 'D') => 86400.,
            (true, 'H') => 3600.,
            (true, 'M') => 60.,
            (true, 'S') => 1.,
            _ => return None,
        };
        secs += source[start..i].parse::<f64>().ok()? * rate;
        start = i + 1;
    }
    (start == source.len() && secs >= 1. && secs <= i32::MAX as f64).then_some(-(secs as i64))
}

pub(super) fn parse(bytes: &[u8]) -> Result<Vec<Project>> {
    let not_csv = || Problem::Request(StatusCode::BAD_REQUEST, 14003, "Not a TickTick CSV export.");
    let input = std::str::from_utf8(bytes).map_err(|_| not_csv())?;
    let mut offset = 0;
    for line in input.split_inclusive('\n') {
        if line.contains("Folder Name") && line.contains("List Name") && line.contains("Title") {
            break;
        }
        offset += line.len();
    }
    let mut reader = csv::ReaderBuilder::new()
        .flexible(true)
        .trim(csv::Trim::Headers)
        .from_reader(&bytes[offset..]);
    let headers = reader.headers().map_err(|_| not_csv())?.clone();
    if headers.len() > 256 {
        return Err(invalid());
    }
    let indices: HashMap<_, _> = headers.iter().enumerate().map(|(i, f)| (f, i)).collect();
    if !["Folder Name", "List Name", "Title"]
        .iter()
        .all(|k| indices.contains_key(k))
    {
        return Err(not_csv());
    }
    let mut groups = BTreeMap::new();
    let mut projects = vec![Project {
        id: 1,
        title: "Migrated from TickTick".into(),
        ..Project::default()
    }];
    let mut ids = HashMap::new();
    let mut tag_count = 0;
    for (i, row) in reader.records().enumerate() {
        if i >= ITEMS {
            return Err(Problem::Request(
                StatusCode::BAD_REQUEST,
                14006,
                "Too many CSV rows.",
            ));
        }
        let row = row.map_err(|_| invalid())?;
        let get = |key: &str| {
            indices
                .get(key)
                .and_then(|i| row.get(*i))
                .unwrap_or_default()
        };
        let name = get("List Name").trim();
        if name.is_empty() || name.len() > 1024 {
            return Err(invalid());
        }
        let group = *groups.entry(name.to_string()).or_insert_with(|| {
            let idx = projects.len();
            projects.push(Project {
                id: idx as i64 + 1,
                parent: Some(1),
                title: name.into(),
                ..Project::default()
            });
            idx
        });
        let project = &mut projects[group];
        let id = i as i64 + 1;
        if let Ok(external) = get("taskId").trim().parse::<i64>()
            && external != 0
        {
            // Repeated or malformed external IDs must never overwrite a task.
            ids.entry(external).or_insert((project.id, id));
        }
        let parent = get("parentId")
            .trim()
            .parse::<i64>()
            .ok()
            .filter(|v| *v != 0);
        let due = stamp(get("Due Date"))?;
        let position = get("Order").trim().parse::<f64>().unwrap_or_default();
        if !position.is_finite() {
            return Err(invalid());
        }
        let priority = get("Priority")
            .trim()
            .trim_start_matches(['p', 'P'])
            .parse::<i64>()
            .unwrap_or_default();
        let mut labels = Vec::new();
        for tag in get("Tags")
            .split(", ")
            .map(str::trim)
            .filter(|v| !v.is_empty())
        {
            tag_count += 1;
            if tag_count > ITEMS {
                return Err(limit());
            }
            labels.push(Label {
                title: tag.into(),
                ..Default::default()
            });
        }
        project.tasks.push(Task {
            id,
            parent,
            title: get("Title").into(),
            description: get("Content").into(),
            start: stamp(get("Start Date"))?,
            due,
            end: due,
            done: matches!(get("Status"), "1" | "2"),
            done_at: stamp(get("Completed Time"))?,
            position,
            priority,
            labels,
            reminder: due.and_then(|_| advance(get("Reminder"))),
            ..Task::default()
        });
    }
    if projects.len() == 1 {
        return Err(empty());
    }
    for project in &mut projects {
        for task in &mut project.tasks {
            let p = task.parent.take().and_then(|id| ids.get(&id));
            if let Some(&(parent_project, parent)) = p
                && parent != task.id
            {
                task.parent = Some(parent);
                task.parent_project = (parent_project != project.id).then_some(parent_project);
            }
        }
    }
    // Task relationships are created only after all IDs are known.
    projects[1..].sort_by(|a, b| a.title.cmp(&b.title));
    Ok(projects)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn preamble_bom_quotes_and_parent_across_lists() {
        let text = "\u{feff}metadata\n2 Archived\"\nFolder Name,List Name,Title,Content,taskId,parentId,Priority,Due Date,Reminder\n,First,Child,\"Hello,\nworld\",6,9,P3,2025-02-01T04:00:00+0800,PT15M\n,Other,Parent,,9,,p2,,\n";
        let projects = parse(&text.as_bytes()[3..]).unwrap();
        let child = &projects[1].tasks[0];
        assert_eq!(child.parent_project, Some(projects[2].id));
        assert_eq!(child.parent, Some(projects[2].tasks[0].id));
        assert_eq!(child.description, "Hello,\nworld");
        assert_eq!(child.priority, 3);
        assert_eq!(child.due.unwrap().to_rfc3339(), "2025-01-31T20:00:00+00:00");
        assert_eq!(child.reminder, Some(-900));
        assert_eq!(advance("P1DT2H30M"), Some(-95400));
        assert_eq!(advance("-PT3M"), None);
        assert!(parse(b"title,content\nA,B").is_err());
    }
    #[test]
    fn existing_exports() {
        for raw in [
            include_bytes!("../../../../../../compat/v81/pkg/modules/migration/ticktick/testdata_ticktick_export.csv").as_slice(),
            include_bytes!("../../../../../../compat/v81/pkg/modules/migration/ticktick/testdata_ticktick_invalid_numbers.csv").as_slice(),
            include_bytes!("../../../../../../compat/v81/pkg/modules/migration/ticktick/testdata_ticktick_multiline.csv").as_slice(),
            include_bytes!("../../../../../../compat/v81/pkg/modules/migration/ticktick/testdata_ticktick_space_dates.csv").as_slice(),
        ]{
            let data=super::super::file("ticktick",raw).unwrap();
            assert!(data.iter().any(|p| !p.tasks.is_empty()));
        }
    }
}
