//! Restore personal content, never owner IDs, sessions, old permissions or
//! pending model jobs. Sentences retain their timeline and are not appended
//! a second time to an already exported article.
use crate::{
    Application, Problem, Result,
    access::{ProjectId, Subject},
    notes::{
        self,
        capture::{Capture, Sentence},
    },
};
use chrono::{DateTime, Utc};
use serde::Deserialize;
use serde_json::Value;
use sqlx::PgConnection;
use std::collections::{BTreeMap, HashMap, HashSet};

#[derive(Default)]
pub(super) struct Extras {
    notes: BTreeMap<i64, Bundle>,
    filters: Option<Vec<Value>>,
    count: usize,
}
#[derive(Default)]
struct Bundle {
    article: Option<Article>,
    segments: Option<Vec<Segment>>,
}
#[derive(Deserialize)]
struct Article {
    id: i64,
    #[serde(flatten)]
    edit: notes::Edit,
    segment_count: Option<usize>,
    created: Option<DateTime<Utc>>,
    updated: Option<DateTime<Utc>>,
}
#[derive(Deserialize)]
struct Row {
    note_id: i64,
    #[serde(flatten)]
    sentence: Sentence,
    #[serde(default)]
    article_appended: bool,
    created: Option<DateTime<Utc>>,
}
struct Segment {
    capture: Capture,
    appended: bool,
    created: Option<DateTime<Utc>>,
}
fn bad() -> Problem {
    Problem::Request(
        axum::http::StatusCode::BAD_REQUEST,
        14010,
        "Invalid backup records.",
    )
}

#[derive(Default)]
pub(super) struct Keys {
    pub(super) projects: BTreeMap<i64, ProjectId>,
    pub(super) labels: HashMap<i64, i64>,
    pub(super) tasks: BTreeMap<i64, i64>,
}
impl Keys {
    pub(super) fn number(&self, field: &str, op: &str, id: i64) -> i64 {
        if id <= 0 {
            return id;
        }
        if matches!(field, "id" | "project" | "project_id") && matches!(op, "<" | ">" | "<=" | ">=")
        {
            // A deleted boundary may be absent from the archive. Use
            // the closest surviving lower bound, preserving strictness.
            let last = if field == "id" {
                self.tasks
                    .range(..=id)
                    .next_back()
                    .map(|(&old, &new)| (old, new))
            } else {
                self.projects
                    .range(..=id)
                    .next_back()
                    .map(|(&old, new)| (old, new.0))
            };
            let (old, prior) = last.unwrap_or_default();
            if old == id {
                return prior;
            }
            return prior + i64::from(matches!(op, "<" | ">="));
        }
        match field {
            "project" | "project_id" => self.projects.get(&id).map(|p| p.0),
            "id" => self.tasks.get(&id).copied(),
            "labels" => self.labels.get(&id).copied(),
            _ => None,
        }
        .unwrap_or(0)
    }
}
impl Extras {
    pub(super) fn add(&mut self, name: &str, data: &[u8]) -> Result<()> {
        if name == "filters.json" {
            if self.filters.is_some() {
                return Err(bad());
            }
            let entries: Option<Vec<Value>> = serde_json::from_slice(data).map_err(|_| bad())?;
            let entries = entries.unwrap_or_default();
            if entries.len() > 1024 {
                return Err(bad());
            }
            self.filters = Some(entries);
            return Ok(());
        }
        let (raw, file) = name
            .strip_prefix("notes/")
            .and_then(|k| k.split_once('/'))
            .ok_or_else(bad)?;
        let id = raw
            .parse::<i64>()
            .ok()
            .filter(|v| *v > 0 && v.to_string() == raw)
            .ok_or_else(bad)?;
        let item = self.notes.entry(id).or_default();
        match file {
            "note.json" if item.article.is_none() => {
                let note: Article = serde_json::from_slice(data).map_err(|_| bad())?;
                if note.id != id {
                    return Err(bad());
                }
                item.article = Some(note);
            }
            "transcript.jsonl" if item.segments.is_none() => {
                let mut segments = Vec::new();
                let mut clients = HashSet::new();
                for line in data.split(|c| *c == b'\n') {
                    if line.iter().all(u8::is_ascii_whitespace) {
                        continue;
                    }
                    self.count += 1;
                    if self.count > 500_000 {
                        return Err(bad());
                    }
                    let row: Row = serde_json::from_slice(line).map_err(|_| bad())?;
                    if row.note_id != id {
                        return Err(bad());
                    }
                    let capture = row.sentence.normalize()?;
                    if !clients.insert(capture.client_id.clone()) {
                        return Err(bad());
                    }
                    segments.push(Segment {
                        capture,
                        appended: row.article_appended,
                        created: row.created,
                    });
                }
                item.segments = Some(segments);
            }
            _ => return Err(bad()),
        }
        Ok(())
    }
    pub(super) fn check_counts(&self, limit: usize) -> Result<()> {
        if self.filters.as_ref().is_some_and(|f| f.len() > limit) {
            return Err(super::limits::ITEMS);
        }
        Ok(())
    }

    pub(super) fn is_empty(&self) -> bool {
        self.notes.is_empty() && self.filters.as_ref().is_none_or(Vec::is_empty)
    }

    // Legacy note-only exports include a segment file even for an empty note.
    pub(super) fn complete_notes(&self) -> bool {
        !self.notes.is_empty()
            && self.notes.values().all(|note| {
                matches!((&note.article, &note.segments),
                    (Some(article), Some(rows)) if article.segment_count == Some(rows.len()))
            })
    }

    pub(super) async fn save(
        self,
        db: &mut PgConnection,
        app: &Application,
        actor: &dyn Subject,
        keys: &Keys,
    ) -> Result<()> {
        let uid = actor.id();
        let mut zones = HashSet::new();
        for bundle in self.notes.into_values() {
            let Article {
                edit,
                created,
                updated,
                segment_count,
                ..
            } = bundle.article.ok_or_else(bad)?;
            let segments = bundle.segments.unwrap_or_default();
            if segment_count.is_some_and(|n| n != segments.len()) {
                return Err(bad());
            }
            let id = notes::create_in(db, uid, edit).await?["id"]
                .as_i64()
                .ok_or_else(bad)?;
            let mut bytes = 0i64;
            for batch in segments.chunks(256) {
                for s in batch {
                    if zones.insert(s.capture.timezone.clone()) {
                        s.capture.validate_zone(db).await?;
                    }
                    bytes += s.capture.text.len() as i64;
                }
                let mut q=sqlx::QueryBuilder::new("INSERT INTO aster_note_segments(note_id,client_id,text,start_ms,end_ms,timing_estimated,recording_id,
                    recording_started_at,recording_offset_ms,captured_at,timezone,append_to_article,article_appended,created,author_id) ");
                q.push_values(batch, |mut row, s| {
                    let c = &s.capture;
                    row.push_bind(id)
                        .push_bind(&c.client_id)
                        .push_bind(&c.text)
                        .push_bind(c.start_ms)
                        .push_bind(c.end_ms)
                        .push_bind(c.timing_estimated)
                        .push_bind(&c.recording_id)
                        .push_bind(c.recording_started_at)
                        .push_bind(c.recording_offset_ms)
                        .push_bind(c.captured_at)
                        .push_bind(&c.timezone)
                        .push_bind(c.append_to_article)
                        .push_bind(s.appended)
                        .push_bind(s.created.unwrap_or_else(Utc::now).naive_utc())
                        .push_bind(uid);
                });
                q.build().execute(&mut *db).await?;
            }
            sqlx::query("UPDATE aster_notes SET segment_count=$3,transcript_bytes=$4,created=coalesce($5,created),updated=coalesce($6,updated) WHERE id=$1 AND owner_id=$2")
                .bind(id).bind(uid).bind(segments.len() as i64).bind(bytes)
                .bind(created.map(|d|d.naive_utc())).bind(updated.map(|d|d.naive_utc())).execute(&mut *db).await?;
        }
        for mut filter in self.filters.unwrap_or_default() {
            if let Some(text) = filter["filters"]["filter"].as_str() {
                let updated = crate::tasks::filter::import_ids(text, |field, op, id| {
                    keys.number(field, op, id)
                })?;
                filter["filters"]["filter"] = Value::String(updated);
            }
            crate::filters::imported(db, app, actor, filter).await?;
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_remap_numeric_filter_fields() {
        let mut keys = Keys::default();
        keys.projects.insert(5, ProjectId(19));
        keys.labels.insert(51, 832);
        let source = "project_id in 5,7 && title like 'project_id = 5' && labels = 51";
        let result =
            crate::tasks::filter::import_ids(source, |name, op, id| keys.number(name, op, id))
                .unwrap();
        assert_eq!(
            result,
            "project_id in 19,0 && title like 'project_id = 5' && labels = 832"
        );
    }
    #[test]
    fn project_range_and_task_range_use_independent_sequences() {
        let mut keys = Keys::default();
        keys.projects
            .extend([(10, ProjectId(101)), (20, ProjectId(105))]);
        keys.tasks.extend([(10, 78), (20, 98)]);
        let result = crate::tasks::filter::import_ids(
            "project_id <= 10 || (project > 14 && id < 14) || project_id >= 1",
            |name, op, id| keys.number(name, op, id),
        )
        .unwrap();
        assert_eq!(
            result,
            "project_id <= 101 || (project > 101 && id < 79) || project_id >= 1"
        );
    }
    #[test]
    fn archived_id_ranges_keep_their_boundary_even_if_a_task_is_missing() {
        let mut keys = Keys::default();
        keys.tasks.extend([(3, 27), (10, 52)]);
        for id in [1, 3, 7, 10, 14] {
            for op in [">", ">=", "<", "<="] {
                let filtered =
                    crate::tasks::filter::import_ids(&format!("id {op} {id}"), |field, op, id| {
                        keys.number(field, op, id)
                    })
                    .unwrap();
                let mapped = filtered
                    .split_whitespace()
                    .last()
                    .unwrap()
                    .parse::<i64>()
                    .unwrap();
                let matches = |a, b| match op {
                    ">" => a > b,
                    ">=" => a >= b,
                    "<" => a < b,
                    _ => a <= b,
                };
                for (&old, &new) in &keys.tasks {
                    assert_eq!(matches(old, id), matches(new, mapped));
                }
            }
        }
    }

    #[test]
    fn notes_only_exports_need_a_complete_pair_and_a_matching_count() {
        let mut notes = Extras::default();
        assert!(!notes.complete_notes());
        notes
            .add(
                "notes/1/note.json",
                br#"{"id":1,"title":"Empty","segment_count":0}"#,
            )
            .unwrap();
        assert!(!notes.complete_notes());
        notes.add("notes/1/transcript.jsonl", b"").unwrap();
        assert!(notes.complete_notes());
        notes.add("notes/2/transcript.jsonl", b"").unwrap();
        assert!(!notes.complete_notes());
        notes
            .add(
                "notes/2/note.json",
                br#"{"id":2,"title":"Missing","segment_count":1}"#,
            )
            .unwrap();
        assert!(!notes.complete_notes());
    }

    #[test]
    fn attachment_path_and_owner_fields_cannot_cross_notes() {
        let mut e = Extras::default();
        assert!(
            e.add("notes/4/note.json", br#"{"id":2,"title":"M"}"#)
                .is_err()
        );
        assert!(
            e.add("notes/04/note.json", br#"{"id":4,"title":"M"}"#)
                .is_err()
        );
        assert!(
            e.add(
                "notes/4/note.json",
                br#"{"id":4,"title":"M","owner_id":88}"#
            )
            .is_ok()
        );
        assert!(e.add("notes/4/transcript.jsonl",br#"{"note_id":2,"text":"T","client_id":"d8eb8420-c165-49f7-86cc-37c3a1761723","start_ms":0,"end_ms":4}"#).is_err());
    }
}
