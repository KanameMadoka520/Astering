//! Input-only records. IDs live within a single import and must never be
//! used as database keys. Flat providers have one ordered list of buckets.
//! A personal archive may instead carry independent views and placements.
pub(crate) use crate::mutations::schedule::Reminder;
use chrono::{DateTime, Utc};

#[derive(Default, Debug)]
pub(crate) struct Project {
    pub(crate) id: i64,
    pub(crate) parent: Option<i64>,
    pub(crate) title: String,
    pub(crate) identifier: String,
    pub(crate) position: f64,
    pub(in crate::imports) layout: Option<super::backup::views::Layout>,
    pub(crate) description: String,
    pub(crate) hex_color: String,
    pub(crate) archived: bool,
    pub(crate) favorite: bool,
    pub(crate) completed: bool,
    pub(crate) completed_at: Option<DateTime<Utc>>,
    pub(crate) created: Option<DateTime<Utc>>,
    pub(crate) updated: Option<DateTime<Utc>>,
    pub(crate) buckets: Vec<String>,
    pub(crate) background: Option<Attachment>,
    pub(crate) tasks: Vec<Task>,
}
impl Project {
    pub(crate) fn has_views(&self) -> bool {
        self.layout.is_some()
    }
}
#[derive(Default, Debug)]
pub(crate) struct Task {
    pub(crate) id: i64,
    /// Stable, project-local display number. It is not a task ID.
    pub(crate) index: Option<i64>,
    pub(crate) parent: Option<i64>,
    /// None means the same project as this task.
    pub(crate) parent_project: Option<i64>,
    pub(crate) relations: Vec<Relation>,
    pub(crate) title: String,
    pub(crate) description: String,
    pub(crate) hex_color: String,
    pub(crate) percent_done: f64,
    /// Zero-based index into Project.buckets. None uses the default bucket.
    pub(crate) bucket: Option<usize>,
    pub(crate) done: bool,
    pub(crate) favorite: bool,
    pub(crate) priority: i64,
    pub(crate) position: f64,
    pub(crate) created: Option<DateTime<Utc>>,
    pub(crate) updated: Option<DateTime<Utc>>,
    pub(crate) start: Option<DateTime<Utc>>,
    pub(crate) end: Option<DateTime<Utc>>,
    pub(crate) due: Option<DateTime<Utc>>,
    pub(crate) done_at: Option<DateTime<Utc>>,
    /// Seconds relative to due, negative for advance notifications.
    pub(crate) reminder: Option<i64>,
    pub(crate) reminder_at: Option<DateTime<Utc>>,
    pub(crate) reminders: Vec<Reminder>,
    pub(crate) routine: Option<Box<crate::tasks::routine::archive::Routine>>,
    pub(crate) repeat_after: i64,
    pub(crate) repeat_mode: i64,
    pub(crate) all_day: bool,
    pub(crate) all_day_start: String,
    pub(crate) all_day_end: String,
    pub(crate) labels: Vec<Label>,
    pub(crate) attachments: Vec<Attachment>,
    pub(crate) comments: Vec<Comment>,
}
#[derive(Debug)]
pub(crate) struct Relation {
    /// Original project and task IDs, scoped to this archive.
    pub(crate) target: (i64, i64),
    pub(crate) kind: &'static str,
}
#[derive(Default, Debug)]
pub(crate) struct Label {
    pub(crate) id: Option<i64>,
    pub(crate) title: String,
    pub(crate) color: String,
}
#[derive(Default, Debug)]
pub(crate) struct Attachment {
    pub(crate) name: String,
    pub(crate) mime: String,
    pub(crate) created: Option<DateTime<Utc>>,
    pub(crate) data: Vec<u8>,
    pub(crate) cover: bool,
    /// External attachment id for rich-text links within the same source task.
    pub(crate) id: Option<i64>,
}
#[derive(Default, Debug)]
pub(crate) struct Comment {
    pub(crate) text: String,
    pub(crate) created: Option<DateTime<Utc>>,
}

use crate::error::{Problem, Result};
use axum::http::StatusCode;
use serde::{
    Deserialize, Deserializer,
    de::{Error, SeqAccess, Visitor},
};
use std::{fmt, marker::PhantomData};
mod ticktick;
mod wekan;

const ITEMS: usize = 100_000;
fn empty() -> Problem {
    Problem::Request(StatusCode::BAD_REQUEST, 14012, "The import file is empty.")
}
fn invalid() -> Problem {
    Problem::Request(StatusCode::BAD_REQUEST, 14010, "Invalid import file.")
}
fn limit() -> Problem {
    Problem::Request(
        StatusCode::BAD_REQUEST,
        14018,
        "The import contains too many items.",
    )
}

/// Cap a sequence while decoding rather than after allocating the whole
/// array. Several legacy exporters encode empty arrays as null.
pub(crate) fn bounded<'de, T: Deserialize<'de>, D: Deserializer<'de>>(
    de: D,
) -> std::result::Result<Vec<T>, D::Error> {
    struct Rows<T>(PhantomData<T>);
    impl<'de, T: Deserialize<'de>> Visitor<'de> for Rows<T> {
        type Value = Vec<T>;
        fn expecting(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
            f.write_str("a list of import records")
        }
        fn visit_unit<E: Error>(self) -> std::result::Result<Self::Value, E> {
            Ok(Vec::new())
        }
        fn visit_seq<A: SeqAccess<'de>>(
            self,
            mut seq: A,
        ) -> std::result::Result<Self::Value, A::Error> {
            let mut rows = Vec::new();
            while let Some(row) = seq.next_element()? {
                if rows.len() == ITEMS {
                    return Err(A::Error::custom("import item limit"));
                }
                rows.push(row);
            }
            Ok(rows)
        }
    }
    de.deserialize_any(Rows(PhantomData))
}

pub(crate) fn file(provider: &str, bytes: &[u8]) -> Result<Vec<Project>> {
    let bytes = bytes.strip_prefix(&[0xEF, 0xBB, 0xBF]).unwrap_or(bytes);
    if bytes.is_empty() {
        return Err(empty());
    }
    match provider {
        "ticktick" => ticktick::parse(bytes),
        "wekan" => wekan::parse(bytes),
        _ => Err(invalid()),
    }
}

pub(super) fn markdown(raw: &str) -> String {
    use pulldown_cmark::{Event, Options, Parser, html};
    if raw.is_empty() {
        return String::new();
    }
    let mut out = String::new();
    let options =
        Options::ENABLE_TABLES | Options::ENABLE_STRIKETHROUGH | Options::ENABLE_TASKLISTS;
    let input = Parser::new_ext(raw, options).map(|event| match event {
        Event::Html(t) | Event::InlineHtml(t) => Event::Text(t),
        other => other,
    });
    html::push_html(&mut out, input);
    out
}
pub(super) fn escape(raw: &str) -> String {
    raw.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
        .replace('\'', "&#39;")
}
mod planka;
pub(crate) use planka::{Planka, check_planka, planka};
