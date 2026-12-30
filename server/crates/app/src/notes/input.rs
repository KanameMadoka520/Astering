//! .81 clients may submit a note or transcript response again. Type-check
//! read-only fields without copying them into the stored record. In particular
//! neither the note identifier nor its owner can come from the request body.
use super::{Edit, Problem, Result, note_id};
use axum::{
    extract::{FromRequestParts, Path},
    http::request::Parts,
};
use chrono::{DateTime, FixedOffset};
use serde::{Deserialize, Deserializer, de::IgnoredAny};

pub(super) struct Key(pub i64);

impl<S: Send + Sync> FromRequestParts<S> for Key {
    type Rejection = Problem;

    async fn from_request_parts(parts: &mut Parts, state: &S) -> Result<Self> {
        let Path(id) = Path::<i64>::from_request_parts(parts, state)
            .await
            .map_err(|_| Problem::invalid())?;
        Ok(Self(note_id(id)?))
    }
}

/// Missing or null primitives were decoded as their Go zero values.
pub(super) fn zero<'de, T, D>(d: D) -> std::result::Result<T, D::Error>
where
    T: Default + Deserialize<'de>,
    D: Deserializer<'de>,
{
    Ok(Option::<T>::deserialize(d)?.unwrap_or_default())
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Article {
    title: Option<String>,
    content: Option<String>,
    pinned: Option<bool>,
    expected_revision: Option<i64>,
    #[serde(rename = "$schema")]
    _schema: Option<IgnoredAny>,
    #[serde(rename = "id")]
    _id: Option<i64>,
    #[serde(rename = "revision")]
    _revision: Option<i64>,
    #[serde(rename = "created")]
    _created: Option<DateTime<FixedOffset>>,
    #[serde(rename = "updated")]
    _updated: Option<DateTime<FixedOffset>>,
    #[serde(rename = "excerpt")]
    _excerpt: Option<String>,
    #[serde(rename = "segment_count")]
    _segment_count: Option<i64>,
    #[serde(rename = "content_bytes")]
    _content_bytes: Option<i64>,
    #[serde(rename = "transcript_bytes")]
    _transcript_bytes: Option<i64>,
    #[serde(rename = "matched_segment_id")]
    _matched_segment_id: Option<i64>,
    #[serde(rename = "owner")]
    _owner: Option<IgnoredAny>,
    #[serde(rename = "last_editor")]
    _last_editor: Option<IgnoredAny>,
    #[serde(rename = "role")]
    _role: Option<String>,
    #[serde(rename = "shared")]
    _shared: Option<bool>,
    #[serde(rename = "collab_version")]
    _collab_version: Option<i64>,
    #[serde(rename = "member_count")]
    _member_count: Option<i64>,
}

impl Article {
    pub(super) fn edit(self) -> Result<Edit> {
        if self.expected_revision.is_some_and(|revision| revision < 1) {
            return Err(Problem::invalid());
        }
        Ok(Edit {
            title: self.title.unwrap_or_default(),
            content: self.content.unwrap_or_default(),
            pinned: self.pinned.unwrap_or_default(),
            expected_revision: self.expected_revision,
        })
    }
}
