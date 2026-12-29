//! Reconstruct a portable .81 export without extracting arbitrary paths.
//! The declared size bound and the actual bytes read are checked separately.
use super::{extras::Extras, sources::*};
use crate::{Problem, Result};
use axum::http::StatusCode;
use chrono::{DateTime, Utc};
use serde_json::Value;
use std::{
    collections::{HashMap, HashSet},
    io::{Cursor, Read},
};
use zip::ZipArchive;
mod document;
pub(super) mod views;

const INVALID: Problem = Problem::Request(StatusCode::BAD_REQUEST, 14010, "Invalid backup.");
const MISSING_DATA: Problem =
    Problem::Request(StatusCode::BAD_REQUEST, 14009, "Missing data.json.");
const LARGE: Problem = Problem::Request(
    StatusCode::BAD_REQUEST,
    14018,
    "The backup exceeds the import limit.",
);
const MIB: usize = 1024 * 1024;
type Archive<'a> = ZipArchive<Cursor<&'a [u8]>>;
struct Backup<'a> {
    source: Archive<'a>,
    bytes: usize,
    count: usize,
}
fn id(v: &Value, key: &str) -> Result<i64> {
    v[key].as_i64().filter(|n| *n > 0).ok_or(INVALID)
}
fn string(v: &Value, key: &str) -> String {
    v[key].as_str().unwrap_or_default().into()
}
fn date(v: &Value) -> Option<DateTime<Utc>> {
    v.as_str()
        .filter(|d| !d.starts_with("0001-"))
        .and_then(|d| d.parse().ok())
}
fn items<'a>(v: &'a Value, k: &str) -> Result<&'a [Value]> {
    match &v[k] {
        Value::Null => Ok(&[]),
        Value::Array(a) => Ok(a),
        _ => Err(INVALID),
    }
}
fn check_version(v: &[u8]) -> Result<&str> {
    let raw = std::str::from_utf8(v).map_err(|_| INVALID)?.trim();
    let raw = raw.strip_prefix('v').unwrap_or(raw);
    let mut parts = raw.split(['+', '-']).next().ok_or(INVALID)?.split('.');
    let mut num = || {
        parts
            .next()
            .and_then(|s| s.parse::<u32>().ok())
            .ok_or(INVALID)
    };
    if (num()?, num()?, num()?) < (0, 20, 1) {
        return Err(Problem::Request(
            StatusCode::BAD_REQUEST,
            14013,
            "Unsupported export version.",
        ));
    }
    if parts.next().is_some() {
        return Err(INVALID);
    }
    Ok(raw.split_once('+').map_or(raw, |(release, _)| release))
}
impl Backup<'_> {
    fn read(&mut self, path: &str, max: usize) -> Result<Vec<u8>> {
        let file = self.source.by_name(path).map_err(|_| INVALID)?;
        if !file.is_file() || file.encrypted() || file.is_symlink() {
            return Err(INVALID);
        }
        let size = usize::try_from(file.size()).map_err(|_| LARGE)?;
        if size > max || size > self.bytes {
            return Err(LARGE);
        }
        let mut data = Vec::with_capacity(size);
        file.take(size as u64 + 1)
            .read_to_end(&mut data)
            .map_err(|_| INVALID)?;
        if data.len() != size {
            return Err(INVALID);
        }
        self.bytes -= size;
        Ok(data)
    }
    fn charge(&mut self, n: usize) -> Result<()> {
        self.count = self.count.checked_sub(n).ok_or(LARGE)?;
        Ok(())
    }
    fn project(
        &mut self,
        p: &Value,
        mut tasks: Vec<Task>,
        old_buckets: Vec<Option<i64>>,
        rows: views::Rows,
    ) -> Result<Project> {
        let pid = id(p, "id")?;
        let mut project = Project {
            id: pid,
            parent: id(p, "parent_project_id").ok(),
            title: string(p, "title"),
            identifier: string(p, "identifier"),
            position: p["position"].as_f64().unwrap_or_default(),
            layout: self.layout(p, &tasks, &rows)?,
            description: string(p, "description"),
            hex_color: string(p, "hex_color"),
            archived: p["is_archived"].as_bool().unwrap_or_default(),
            favorite: p["is_favorite"].as_bool().unwrap_or_default(),
            completed: p["is_completed"].as_bool().unwrap_or_default(),
            completed_at: date(&p["completed_at"]),
            created: date(&p["created"]),
            updated: date(&p["updated"]),
            ..Default::default()
        };
        if let Ok(bg) = id(p, "background_file_id") {
            project.background = Some(Attachment {
                name: "background".into(),
                data: self.read(&format!("files/{bg}"), 64 * MIB)?,
                ..Default::default()
            })
        }
        let mut buckets = HashMap::new();
        let mut lanes = HashMap::new();
        let mut positions = HashMap::new();
        // Only pre-view exports still store one flat set of buckets.
        if project.layout.is_none() {
            for b in items(p, "buckets")? {
                self.charge(1)?;
                if buckets
                    .insert(id(b, "id")?, project.buckets.len())
                    .is_some()
                {
                    return Err(INVALID);
                }
                project.buckets.push(string(b, "title"));
            }
            for b in &rows.assignments {
                if let Some(idx) = buckets.get(&b.bucket.ok_or(INVALID)?) {
                    lanes.entry(b.task.ok_or(INVALID)?).or_insert(*idx);
                }
            }
            for b in &rows.positions {
                if let Some(n) = b.position {
                    positions.entry(b.task.ok_or(INVALID)?).or_insert(n);
                }
            }
        }
        // A task can precede its project ID and view definitions in a ZIP.
        // Resolve local references only once the entire header is known.
        for (task, bucket) in tasks.iter_mut().zip(old_buckets) {
            if let Some(position) = positions.get(&task.id) {
                task.position = *position;
            }
            task.bucket = lanes
                .get(&task.id)
                .copied()
                .or_else(|| buckets.get(&bucket?).copied());
            task.relations.retain_mut(|edge| {
                if edge.target.0 == 0 {
                    edge.target.0 = pid;
                }
                edge.target != (pid, task.id)
            });
        }
        project.tasks = tasks;
        Ok(project)
    }
    fn task(&mut self, t: &Value) -> Result<Task> {
        let tid = id(t, "id")?;
        self.charge(items(t, "assignees")?.len())?;
        let mut relations = Vec::new();
        if let Some(groups) = t["related_tasks"].as_object() {
            use crate::tasks::relations::inverse;
            for name in groups.keys() {
                let targets = items(&t["related_tasks"], name)?;
                self.charge(targets.len())?;
                let Ok(back) = inverse(name) else {
                    continue;
                };
                let kind = inverse(back)?;
                for target in targets {
                    let Ok(task) = id(target, "id") else {
                        continue;
                    };
                    let project = match target.get("project_id") {
                        None | Some(Value::Null) => 0,
                        Some(_) => match id(target, "project_id") {
                            Ok(project) => project,
                            Err(_) => continue,
                        },
                    };
                    relations.push(Relation {
                        target: (project, task),
                        kind,
                    });
                }
            }
        }

        let routine = crate::tasks::routine::archive::Routine::read(t).map_err(|_| INVALID)?;
        if let Some(record) = &routine {
            self.charge(record.count())?;
        }
        let mut task = Task {
            id: tid,
            routine,
            index: id(t, "index").ok().filter(|n| *n <= 9_007_199_254_740_991),
            title: string(t, "title"),
            description: string(t, "description"),
            relations,
            done: t["done"].as_bool().unwrap_or(false),
            favorite: t["is_favorite"].as_bool().unwrap_or(false),
            done_at: date(&t["done_at"]),
            created: date(&t["created"]),
            updated: date(&t["updated"]),
            due: date(&t["due_date"]),
            start: date(&t["start_date"]),
            end: date(&t["end_date"]),
            percent_done: t["percent_done"].as_f64().unwrap_or_default(),
            priority: t["priority"].as_i64().unwrap_or_default(),
            hex_color: string(t, "hex_color"),
            position: t["position"].as_f64().unwrap_or_default(),
            repeat_after: t["repeat_after"].as_i64().unwrap_or_default(),
            repeat_mode: t["repeat_mode"].as_i64().unwrap_or_default(),
            all_day: t["all_day"].as_bool().unwrap_or_default(),
            all_day_start: string(t, "all_day_start"),
            all_day_end: string(t, "all_day_end"),
            ..Default::default()
        };
        for r in items(t, "reminders")? {
            self.charge(1)?;
            task.reminders.push(Reminder {
                reminder: date(&r["reminder"]),
                relative_period: r["relative_period"].as_i64().unwrap_or_default(),
                relative_to: string(r, "relative_to"),
            });
        }
        if task.reminders.is_empty() {
            for r in items(t, "reminder_dates")? {
                self.charge(1)?;
                if let Some(dt) = date(r) {
                    task.reminders.push(Reminder {
                        reminder: Some(dt),
                        relative_period: 0,
                        relative_to: String::new(),
                    });
                }
            }
        }
        for l in items(t, "labels")? {
            self.charge(1)?;
            task.labels.push(Label {
                id: id(l, "id").ok(),
                title: string(l, "title"),
                color: string(l, "hex_color"),
            });
        }
        for c in items(t, "comments")? {
            self.charge(1)?;
            task.comments.push(Comment {
                text: string(c, "comment"),
                created: date(&c["created"]),
            });
        }
        for a in items(t, "attachments")? {
            self.charge(1)?;
            let aid = id(a, "id")?;
            let file = &a["file"];
            let fid = id(file, "id")?;
            let data = self.read(&format!("files/{fid}"), 64 * MIB)?;
            task.attachments.push(Attachment {
                id: Some(aid),
                name: string(file, "name"),
                mime: string(file, "mime"),
                created: date(&a["created"]),
                cover: t["cover_image_attachment_id"].as_i64() == Some(aid),
                data,
            });
        }
        crate::drive::import::prepare_images(&mut task)?;
        Ok(task)
    }
}
pub(super) fn projects(
    bytes: &[u8],
    limits: super::limits::Limits,
) -> Result<(Vec<Project>, Extras)> {
    let mut source = ZipArchive::new(Cursor::new(bytes))
        .map_err(|_| Problem::Request(StatusCode::BAD_REQUEST, 14011, "Not a ZIP file."))?;
    if source.len() > 20_000 || source.len() > limits.entries + 3 || bytes.len() > limits.bytes {
        return Err(super::limits::FILES);
    }
    let mut budget = limits.bytes as u64;
    let mut remaining = limits.entries;
    let mut names = HashSet::new();
    let mut extra = vec![];
    for i in 0..source.len() {
        let f = source.by_index_raw(i).map_err(|_| INVALID)?;
        budget = budget.checked_sub(f.size()).ok_or(super::limits::FILES)?;
        let n = f.name();
        if n.starts_with("files/") {
            remaining = remaining.checked_sub(1).ok_or(super::limits::FILES)?;
        }
        if f.enclosed_name().is_none()
            || f.is_symlink()
            || f.encrypted()
            || !names.insert(n.to_string())
        {
            return Err(INVALID);
        }
        if f.is_dir() {
            continue;
        }
        if n.starts_with("files/") && n[6..].parse::<i64>().ok().filter(|n| *n > 0).is_none() {
            return Err(INVALID);
        }
        if n == "filters.json"
            || n.starts_with("notes/")
                && (n.ends_with("/note.json") || n.ends_with("/transcript.jsonl"))
        {
            extra.push(n.to_owned());
        }
    }
    let has_projects = names.contains("data.json");
    let has_notes = extra.iter().any(|name| name.ends_with("/note.json"));
    if !has_projects && (!has_notes || remaining != limits.entries) {
        return Err(MISSING_DATA);
    }
    let mut archive = Backup {
        source,
        bytes: limits.bytes,
        count: limits.items.min(100_000),
    };
    let version = archive.read("VERSION", 128)?;
    // .81 omits data.json entirely when the account can see no projects.
    if check_version(&version)? != "2.7.1-aster.81" && !has_projects {
        return Err(MISSING_DATA);
    }
    let mut extras = Extras::default();
    for name in extra {
        extras.add(&name, &archive.read(&name, 16 * MIB)?)?;
    }
    extras.check_counts(limits.items)?;
    let mut all = if has_projects {
        document::read(&mut archive, limits.items)?
    } else if extras.complete_notes() {
        Vec::new()
    } else {
        return Err(INVALID);
    };
    let pids = all.iter().map(|p| p.id).collect::<HashSet<_>>();
    let tids = all
        .iter()
        .flat_map(|p| p.tasks.iter().map(move |t| (p.id, t.id)))
        .collect::<HashSet<_>>();
    for p in &mut all {
        p.parent = p.parent.filter(|id| pids.contains(id));
        for t in &mut p.tasks {
            t.relations
                .retain(|relation| tids.contains(&relation.target));
        }
    }
    Ok((all, extras))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;
    fn projects(bytes: &[u8]) -> Result<(Vec<Project>, Extras)> {
        super::projects(bytes, crate::imports::limits::Limits::load().unwrap())
    }
    use zip::{ZipWriter, write::SimpleFileOptions};
    fn archive(data: &str, entry: &str) -> Vec<u8> {
        let mut out = ZipWriter::new(Cursor::new(vec![]));
        for (name, bytes) in [
            ("VERSION", "v2.7.1-aster.81"),
            ("data.json", data),
            (entry, "attached"),
        ] {
            out.start_file(name, SimpleFileOptions::default()).unwrap();
            out.write_all(bytes.as_bytes()).unwrap();
        }
        out.finish().unwrap().into_inner()
    }
    #[test]
    fn legacy_files_and_limits() {
        assert!(projects(b"broken").is_err());
        assert!(projects(&archive("[]", "../remove")).is_err());
        assert!(projects(&archive("[]", "files/-20")).is_err());
        assert!(check_version(b"0.19.1").is_err());
        assert!(check_version(b"dev").is_err());
        assert!(check_version(b"3.0.0-dev").is_ok());
        assert!(check_version(b"0.20.1+61").is_ok());
    }
    #[test]
    fn legacy_notes_only_archive() {
        let notes = |version: &str, original: Option<&str>| {
            let mut out = ZipWriter::new(Cursor::new(vec![]));
            for (name, data) in [
                ("VERSION", version),
                (
                    "notes/9/note.json",
                    r#"{"id":9,"title":"Title only","segment_count":0}"#,
                ),
                ("notes/9/transcript.jsonl", ""),
            ] {
                out.start_file(name, SimpleFileOptions::default()).unwrap();
                out.write_all(data.as_bytes()).unwrap();
            }
            if let Some(name) = original {
                out.start_file(name, SimpleFileOptions::default()).unwrap();
                out.write_all(b"original").unwrap();
            }
            out.finish().unwrap().into_inner()
        };
        let (list, extras) = projects(&notes("v2.7.1-aster.81", None)).unwrap();
        assert!(list.is_empty());
        assert!(!extras.is_empty());
        assert!(projects(&notes("3.0.0", None)).is_err());
        assert!(projects(&notes("vv2.7.1-aster.81", None)).is_err());
        assert!(projects(&notes("v2.7.1-aster.81+local", None)).is_ok());
        assert!(projects(&notes("v2.7.1-aster.81", Some("files/4"))).is_err());
    }
    #[test]
    fn legacy_virtual_favorites_are_not_projects() {
        let data = archive(
            r#"[{"id":-1,"title":"Favorites","is_favorite":true,"tasks":null},{"id":6,"title":"Real","tasks":[{"id":7,"title":"Starred","is_favorite":true},{"id":8,"title":"Ordinary"}]}]"#,
            "extra.txt",
        );
        let (projects, _) = projects(&data).unwrap();
        assert_eq!(projects.len(), 1);
        assert!(projects[0].tasks[0].favorite);
        assert!(!projects[0].tasks[1].favorite);
    }
    #[test]
    fn archive_relations_require_targets_in_the_matching_project() {
        let data = archive(
            r#"[{"id":6,"title":"Root","tasks":[{"id":7,"title":"Origin","related_tasks":{"related":[{"id":8},{"id":8,"project_id":99},{"id":7,"project_id":6},{"id":12,"project_id":11},{"id":13,"project_id":11}]}},{"id":8,"title":"Same project"}]},{"id":11,"title":"Next","tasks":[{"id":12,"title":"Cross project"}]}]"#,
            "extra.txt",
        );
        let (projects, _) = projects(&data).unwrap();
        let targets = projects[0].tasks[0]
            .relations
            .iter()
            .map(|edge| edge.target)
            .collect::<Vec<_>>();
        assert_eq!(targets, vec![(6, 8), (11, 12)]);
    }
    #[test]
    fn archived_views_discard_deleted_cards_and_only_use_local_targets() {
        let mut data = serde_json::json!([{
            "id":7,"title":"Project","identifier":"EV",
            "views":[
                {"id":41,"title":"Review","view_kind":"kanban","default_bucket_id":43,"done_bucket_id":44},
                {"id":42,"title":"Other","view_kind":"kanban","default_bucket_id":43},
                {"id":43,"title":"Empty","view_kind":"kanban"}
            ],
            "buckets":[
                {"id":43,"title":"A","project_view_id":41},
                {"id":44,"title":"B","project_view_id":41},
                {"id":45,"title":"C","project_view_id":42}
            ],
            "tasks":[{"id":5,"title":"Task"}],
            "positions":[
                {"project_view_id":41,"task_id":5,"position":1.5},
                {"project_view_id":42,"task_id":5,"position":10.25},
                {"project_view_id":42,"task_id":71,"position":1}
            ],
            "task_buckets":[{
                "task_id":5,"project_view_id":41,"bucket_id":43,
                "repeat_return_mode":"bucket","repeat_return_bucket_id":45
            }]
        }]);
        let read = |rows: &Value| projects(&archive(&rows.to_string(), "extra.txt"));
        let (p, _) = read(&data).unwrap();
        let views = &p[0].layout.as_ref().unwrap().views;
        assert_eq!(views[0].positions[&5], 1.5);
        assert_eq!(views[1].positions.len(), 1);
        assert_eq!(views[1].positions[&5], 10.25);
        assert_eq!(views[0].placements[&5].mode, "default");
        assert_eq!(views[0].placements[&5].target, 0);
        assert_eq!(views[1].spec.initial, 0);
        assert_eq!(views[2].buckets.len(), 3);
        data[0]["task_buckets"][0]["bucket_id"] = 45.into();
        assert!(read(&data).is_err());
        data[0]["task_buckets"] = Value::Null;
        data[0]["views"][0]["project_id"] = 8.into();
        assert!(read(&data).is_err());
        data[0]["views"][0]["project_id"] = 7.into();
        data[0]["views"][0]["id"] = 42.into();
        assert!(read(&data).is_err());
    }

    #[test]
    fn old_archives_without_views_keep_the_single_board_path() {
        let data = archive(
            r#"[{"id":7,"title":"Classic",
          "buckets":[{"id":12,"title":"Queue"},{"id":13,"title":"Selected"}],
          "tasks":[{"id":2,"title":"Card","bucket_id":13}]}]"#,
            "extra.txt",
        );
        let (p, _) = projects(&data).unwrap();
        assert!(p[0].layout.is_none());
        assert_eq!(p[0].tasks[0].bucket, Some(1));
    }

    #[test]
    fn streamed_rows_do_not_depend_on_field_order() {
        let data = archive(
            r#"[{
                "child_projects":[{"tasks":null,"id":18,"title":"Child","parent_project_id":75}],
                "tasks":[
                    {"id":41,"title":"First","bucket_id":9,
                     "related_tasks":{"parenttask":[{"id":41},{"id":42}]}},
                    {"id":42,"title":"Second","position":3.5,"bucket_id":8}
                ],
                "positions":[{"task_id":41,"position":1.25}],
                "task_buckets":[{"task_id":42,"bucket_id":9}],
                "buckets":[{"id":8,"title":"A"},{"id":9,"title":"B"}],
                "title":"Parent","id":17
            }]"#,
            "extra.txt",
        );
        let (p, _) = projects(&data).unwrap();
        assert_eq!(p.len(), 2);
        assert_eq!(p[1].parent, Some(17));
        let tasks = &p[0].tasks;
        assert_eq!((tasks[0].bucket, tasks[0].position), (Some(1), 1.25));
        assert_eq!((tasks[1].bucket, tasks[1].position), (Some(1), 3.5));
        assert_eq!(tasks[0].relations.len(), 1);
        assert_eq!(tasks[0].relations[0].target, (17, 42));
    }

    #[test]
    fn streamed_document_must_finish_and_remain_in_budget() {
        for invalid in [
            "null",
            "[] []",
            "[{}]",
            r#"[{"id":1,"id":2}]"#,
            r#"[{"id":1,"tasks":[],"tasks":null}]"#,
            r#"[{"id":1,"child_projects":[],"child_projects":[]}]"#,
            r#"[{"id":1,"tasks":{}}]"#,
            r#"[{"id":1,"child_projects":[{"id":-1}]}]"#,
            r#"[{"id":1,"tasks":[{"id":2}]},"#,
        ] {
            assert!(
                projects(&archive(invalid, "extra.txt")).is_err(),
                "{invalid}"
            );
        }
        let data = archive(r#"[{"id":1,"tasks":[{"id":2},{"id":3}]}] "#, "extra.txt");
        let mut limits = crate::imports::limits::Limits::load().unwrap();
        limits.items = 2;
        assert!(matches!(
            super::projects(&data, limits),
            Err(Problem::Request(_, 14018, _))
        ));
        limits.items = 3;
        assert_eq!(super::projects(&data, limits).unwrap().0[0].tasks.len(), 2);
        limits.bytes = data.len() - 1;
        assert!(matches!(
            super::projects(&data, limits),
            Err(Problem::Request(_, 14007, _))
        ));
    }

    #[test]
    fn graph_and_attachments() {
        let data = archive(
            r#"[{"id":13,"title":"Parent","parent_project_id":99,"child_projects":[{"id":16,"title":"Child","tasks":[{"id":1,"title":"A","related_tasks":{"parenttask":[{"id":2}]},"cover_image_attachment_id":12,"attachments":[{"id":12,"file":{"id":23,"name":"a.png"}}]},{"id":2,"title":"B","related_tasks":{"parenttask":[{"id":83}]},"reminder_dates":["2026-01-01T10:00:00Z","2026-01-01T11:00:00Z"]}]}]}]"#,
            "files/23",
        );
        let (list, _) = projects(&data).unwrap();
        assert_eq!(list.len(), 2);
        assert_eq!(list[0].parent, None);
        assert_eq!(list[1].parent, Some(13));
        let tasks = &list[1].tasks;
        assert_eq!(tasks[0].relations[0].target, (16, 2));
        assert_eq!(tasks[0].relations[0].kind, "parenttask");
        assert!(tasks[0].attachments[0].cover);
        assert_eq!(tasks[0].attachments[0].data, b"attached");
        assert!(tasks[1].relations.is_empty());
        assert_eq!(tasks[1].reminders.len(), 2);
    }
}
