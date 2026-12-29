//! Read each exported view in its own ID space. This phase has no access to
//! the database. Deleted tasks may still have placement rows in a .81 ZIP.
use super::{Backup, INVALID, Result, Value, date, id, items, string};
use crate::projects::{ArchiveView, archive_view};
use chrono::NaiveDateTime;
use serde::Serialize;
use std::collections::{HashMap, HashSet};

#[derive(Debug)]
pub(in crate::imports) struct Layout {
    pub views: Vec<View>,
}

#[derive(Debug)]
pub(in crate::imports) struct View {
    pub spec: ArchiveView,
    pub buckets: Vec<Bucket>,
    pub positions: HashMap<i64, f64>,
    pub placements: HashMap<i64, Placement>,
}

#[derive(Debug, Serialize)]
pub(in crate::imports) struct Bucket {
    pub id: i64,
    pub board: i64,
    pub title: String,
    pub capacity: i64,
    pub position: f64,
    pub created: Option<NaiveDateTime>,
    pub updated: Option<NaiveDateTime>,
}

#[derive(Debug)]
pub(in crate::imports) struct Placement {
    pub bucket: i64,
    pub mode: &'static str,
    pub target: i64,
}

fn positive_or_zero(v: &Value) -> Result<i64> {
    if v.is_null() {
        return Ok(0);
    }
    v.as_i64().filter(|n| *n >= 0).ok_or(INVALID)
}

impl Backup<'_> {
    pub(super) fn layout(&mut self, project: &Value) -> Result<Option<Layout>> {
        let definitions = items(project, "views")?;
        if definitions.is_empty() {
            return Ok(None);
        }
        let buckets = items(project, "buckets")?;
        self.charge(definitions.len() + buckets.len())?;
        let mut views = Vec::with_capacity(definitions.len());
        let mut by_view = HashMap::new();
        let mut owners = HashMap::new();
        for row in definitions {
            let source = id(row, "id")?;
            if by_view.insert(source, views.len()).is_some()
                || positive_or_zero(&row["project_id"])? > 0 && row["project_id"] != project["id"]
            {
                return Err(INVALID);
            }
            views.push(View {
                spec: archive_view(source, row).map_err(|_| INVALID)?,
                buckets: Vec::new(),
                positions: HashMap::new(),
                placements: HashMap::new(),
            });
        }
        let view_index = |row: &Value| {
            by_view
                .get(&id(row, "project_view_id")?)
                .copied()
                .ok_or(INVALID)
        };
        for row in buckets {
            let key = id(row, "id")?;
            let index = view_index(row)?;
            let title = string(row, "title");
            if title.trim().is_empty()
                || title.contains('\0')
                || title.chars().count() > 250
                || owners.insert(key, index).is_some()
            {
                return Err(INVALID);
            }
            let board = views[index].spec.source;
            views[index].buckets.push(Bucket {
                id: key,
                board,
                title,
                capacity: positive_or_zero(&row["limit"])?,
                position: row["position"].as_f64().unwrap_or_default(),
                created: date(&row["created"]).map(|t| t.naive_utc()),
                updated: date(&row["updated"]).map(|t| t.naive_utc()),
            });
        }
        for (index, view) in views.iter_mut().enumerate() {
            let spec = &mut view.spec;
            for key in [&mut spec.initial, &mut spec.done] {
                if *key != 0 && owners.get(key) != Some(&index) {
                    // A deleted lane cannot be the target of an automatic move.
                    *key = 0;
                }
            }
            if spec.mode == 1 && view.buckets.is_empty() {
                // Older empty boards have no lanes. Negative keys cannot be
                // supplied by the file. They exist only within this view.
                for (id, title) in [(-1, "To-Do"), (-2, "Doing"), (-3, "Done")] {
                    view.buckets.push(Bucket {
                        id,
                        board: spec.source,
                        title: title.into(),
                        capacity: 0,
                        position: -100.0 * id as f64,
                        created: None,
                        updated: None,
                    });
                }
                spec.initial = -1;
                spec.done = -3;
            }
            view.buckets
                .sort_unstable_by(|a, b| a.position.total_cmp(&b.position).then(a.id.cmp(&b.id)));
        }
        let tasks = items(project, "tasks")?
            .iter()
            .map(|task| id(task, "id"))
            .collect::<Result<HashSet<_>>>()?;
        for entry in items(project, "positions")? {
            let task = id(entry, "task_id")?;
            if !tasks.contains(&task) {
                continue;
            }
            let position = entry["position"].as_f64().ok_or(INVALID)?;
            if views[view_index(entry)?]
                .positions
                .insert(task, position)
                .is_some()
            {
                return Err(INVALID);
            }
        }
        for entry in items(project, "task_buckets")? {
            let task = id(entry, "task_id")?;
            if !tasks.contains(&task) {
                continue;
            }
            let index = view_index(entry)?;
            let view = &mut views[index];
            let bucket = id(entry, "bucket_id")?;
            if owners.get(&bucket) != Some(&index) {
                return Err(INVALID);
            }
            let mut target = positive_or_zero(&entry["repeat_return_bucket_id"])?;
            let mode = match entry["repeat_return_mode"].as_str().unwrap_or_default() {
                "bucket" if owners.get(&target) == Some(&index) && target != view.spec.done => {
                    "bucket"
                }
                "keep" => "keep",
                "" | "default" | "bucket" => "default",
                _ => return Err(INVALID),
            };
            if mode != "bucket" {
                target = 0;
            }
            if view
                .placements
                .insert(
                    task,
                    Placement {
                        bucket,
                        mode,
                        target,
                    },
                )
                .is_some()
            {
                return Err(INVALID);
            }
        }
        views.sort_unstable_by_key(|view| view.spec.source);
        Ok(Some(Layout { views }))
    }
}
