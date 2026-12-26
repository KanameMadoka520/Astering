use crate::{Error, Result, storage::Stamp};
use chrono::{DateTime, FixedOffset, SecondsFormat};
use ring::digest::{SHA256, digest};
use serde::{Deserialize, Serialize};
use serde_json::value::{RawValue, to_raw_value};
use std::collections::BTreeMap;
use uuid::Uuid;

type Timestamp = DateTime<FixedOffset>;

#[derive(Clone, Serialize, Deserialize)]
pub struct Summary {
    pub unread: bool,
    pub latest_reply_id: String,
    pub pinned: bool,
    pub archived: bool,
    pub id: Uuid,
    pub title: String,
    #[serde(serialize_with = "serialize_time")]
    pub updated: Timestamp,
    pub turn_count: usize,
    pub running: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub parent_id: Option<Uuid>,
}

#[derive(Serialize)]
pub struct Receipt {
    pub id: Uuid,
    pub read_through_reply_id: String,
    pub latest_reply_id: String,
    pub unread: bool,
}

#[derive(Default, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Metadata {
    pub title: Option<String>,
    pub pinned: Option<bool>,
    pub archived: Option<bool>,
}

#[derive(Deserialize)]
struct Steering {
    message: String,
}

#[derive(Default, Deserialize)]
#[serde(default)]
struct Answer {
    reply: String,
    error_code: String,
    error: String,
}

#[derive(Deserialize)]
struct Turn {
    id: String,
    #[serde(default)]
    prompt: String,
    status: String,
    finished: Option<Timestamp>,
    #[serde(default)]
    result: Answer,
    steering: Option<Vec<Steering>>,
}

impl Turn {
    fn terminal(&self) -> bool {
        self.status == "completed"
            || (matches!(self.status.as_str(), "failed" | "stopped" | "interrupted")
                && (!self.result.reply.is_empty()
                    || !self.result.error_code.is_empty()
                    || !self.result.error.is_empty()))
    }

    fn input(&self) -> String {
        let mut text = self.prompt.clone();
        for entry in self.steering.iter().flatten() {
            text.push('\n');
            text.push_str(&entry.message);
        }
        text
    }

    fn reply_id(&self) -> Result<String> {
        // Field order, RFC3339Nano, HTML escaping and JS line separators mirror
        // encoding/json in conversation_read.go, including after a retry.
        #[derive(Serialize)]
        struct Final<'a> {
            finished: String,
            status: &'a str,
            reply: &'a str,
            error_code: &'a str,
            error: &'a str,
        }
        let raw = serde_json::to_string(&Final {
            finished: self
                .finished
                .as_ref()
                .map(go_time)
                .unwrap_or_else(|| "0001-01-01T00:00:00Z".into()),
            status: &self.status,
            reply: &self.result.reply,
            error_code: &self.result.error_code,
            error: &self.result.error,
        })?;
        let escaped = raw
            .replace('<', "\\u003c")
            .replace('>', "\\u003e")
            .replace('&', "\\u0026")
            .replace('\u{2028}', "\\u2028")
            .replace('\u{2029}', "\\u2029");
        let sum = digest(&SHA256, escaped.as_bytes());
        let mut result = format!("{}:", self.id);
        for b in sum.as_ref() {
            use std::fmt::Write;
            write!(result, "{b:02x}").map_err(|_| Error::InvalidRecord)?;
        }
        Ok(result)
    }
}

fn serialize_time<S: serde::Serializer>(
    time: &Timestamp,
    serializer: S,
) -> std::result::Result<S::Ok, S::Error> {
    serializer.serialize_str(&go_time(time))
}

pub(crate) fn go_time(time: &Timestamp) -> String {
    let mut stamp = time.to_rfc3339_opts(SecondsFormat::Nanos, true);
    let end = stamp.len() - if stamp.ends_with('Z') { 1 } else { 6 };
    let trim = stamp[..end]
        .trim_end_matches('0')
        .trim_end_matches('.')
        .len();
    stamp.replace_range(trim..end, "");
    stamp
}

#[derive(Deserialize)]
pub(crate) struct Record {
    pub id: Uuid,
    title: String,
    updated: Timestamp,
    #[serde(default)]
    pinned: bool,
    #[serde(default)]
    archived: bool,
    parent_id: Option<Uuid>,
    read_through_reply_id: Option<String>,
    turns: Option<Vec<Turn>>,
}

impl Record {
    pub fn from_bytes(raw: &[u8], id: Uuid) -> Result<Self> {
        Self::parse(raw, id, false)
    }
    pub fn parse(raw: &[u8], id: Uuid, active: bool) -> Result<Self> {
        let mut this: Self = serde_json::from_slice(raw)?;
        if this.id != id || this.title.len() > 4096 {
            return Err(Error::InvalidRecord);
        }
        // Persisted, unowned work was interrupted. The agent runtime owns live
        // overlays. Never present an abandoned operation as still executing.
        let count = this.turns.as_ref().map_or(0, Vec::len);
        for (i, turn) in this.turns.iter_mut().flatten().enumerate() {
            if turn.id.is_empty() || turn.id.len() > 63 {
                return Err(Error::InvalidRecord);
            }
            if turn.status == "running" && (!active || i + 1 != count) {
                turn.status = "interrupted".to_owned();
                turn.result.error_code = "INTERRUPTED".to_owned();
            }
        }
        Ok(this)
    }

    fn turns(&self) -> &[Turn] {
        self.turns.as_deref().unwrap_or_default()
    }

    fn position(&self, receipt: &str) -> Option<usize> {
        let (id, _) = receipt.split_once(':')?;
        self.turns().iter().rposition(|t| t.id == id)
    }

    pub fn receipt(&self) -> Result<Receipt> {
        let latest_pos = self.turns().iter().rposition(Turn::terminal);
        let latest = latest_pos
            .map(|i| self.turns()[i].reply_id())
            .transpose()?
            .unwrap_or_default();
        let cursor = self.read_through_reply_id.as_ref().unwrap_or(&latest);
        let cursor_pos = self.position(cursor);
        Ok(Receipt {
            id: self.id,
            unread: latest_pos > cursor_pos
                || (latest_pos.is_some() && latest_pos == cursor_pos && &latest != cursor),
            read_through_reply_id: cursor.clone(),
            latest_reply_id: latest,
        })
    }

    pub fn mark_read(&mut self, through: String) -> Result<bool> {
        let i = self.position(&through).ok_or(Error::ReplyChanged)?;
        let turn = &self.turns()[i];
        if !turn.terminal() || turn.reply_id()? != through {
            return Err(Error::ReplyChanged);
        }
        let current = self.receipt()?.read_through_reply_id;
        if self.position(&current) > Some(i) || current == through {
            return Ok(false);
        }
        self.read_through_reply_id = Some(through);
        Ok(true)
    }

    pub fn organize(&mut self, change: Metadata) -> Result<bool> {
        if change.archived == Some(true) && change.pinned == Some(true) {
            return Err(Error::InvalidMetadata);
        }
        let mut changed = false;
        if let Some(title) = change.title {
            if title.trim().is_empty() || title.chars().count() > 150 {
                return Err(Error::InvalidMetadata);
            }
            changed = self.title != title.trim();
            self.title = title.trim().to_owned();
        }
        let pinned = change.pinned.unwrap_or(self.pinned) && change.archived != Some(true);
        let archived = change.archived.unwrap_or(self.archived) && change.pinned != Some(true);
        changed |= self.pinned != pinned || self.archived != archived;
        self.pinned = pinned;
        self.archived = archived;
        Ok(changed)
    }

    pub fn summary(&self) -> Result<Summary> {
        let receipt = self.receipt()?;
        Ok(Summary {
            id: self.id,
            title: self.title.clone(),
            updated: self.updated,
            pinned: self.pinned,
            archived: self.archived,
            parent_id: self.parent_id,
            unread: receipt.unread,
            latest_reply_id: receipt.latest_reply_id,
            running: self.turns().last().is_some_and(|t| t.status == "running"),
            turn_count: self.turns().len(),
        })
    }

    pub fn patch(&self, raw: &[u8]) -> Result<Vec<u8>> {
        // Never reconstruct the private file from a public DTO. Unknown fields,
        // native provider blobs, precise numbers, receipt state and attachment
        // references survive byte-for-byte, even if not yet supported in Rust.
        let mut fields: BTreeMap<&str, &RawValue> = serde_json::from_slice(raw)?;
        let title = to_raw_value(&self.title)?;
        let pinned = to_raw_value(&self.pinned)?;
        let archived = to_raw_value(&self.archived)?;
        let cursor = to_raw_value(&self.receipt()?.read_through_reply_id)?;
        fields.insert("title", &title);
        fields.insert("pinned", &pinned);
        fields.insert("archived", &archived);
        fields.insert("read_through_reply_id", &cursor);
        Ok(serde_json::to_vec(&fields)?)
    }

    pub fn matches(&self, q: &str) -> bool {
        self.turns()
            .iter()
            .any(|t| lower(&t.input()).contains(q) || lower(&t.result.reply).contains(q))
    }

    pub fn index(&self, stamp: Stamp) -> Result<Row> {
        let mut terms = Terms::default();
        for turn in self.turns() {
            terms.insert(&lower(&turn.input()));
            terms.insert(&lower(&turn.result.reply));
        }
        Ok(Row {
            stamp,
            summary: self.summary()?,
            terms,
        })
    }
}

#[derive(Serialize, Deserialize)]
pub(crate) struct Row {
    pub summary: Summary,
    pub stamp: Stamp,
    pub terms: Terms,
}

// Go strings.ToLower uses a simple per-rune case transform, including Σ and İ.
pub(crate) fn lower(s: &str) -> String {
    s.chars()
        .map(|ch| ch.to_lowercase().next().unwrap_or(ch))
        .collect()
}

// Only an absence proof. Positive candidates must still match the exact
// searchable fields. Short queries and saturated filters safely fall back.
#[derive(Default, Serialize, Deserialize)]
pub(crate) struct Terms([u64; 32]);

impl Terms {
    fn bit(triple: &[u8]) -> (usize, u64) {
        let value = u32::from_be_bytes([0, triple[0], triple[1], triple[2]]);
        let n = value.wrapping_mul(0x9E37_79B1) >> 21;
        ((n >> 6) as usize, 1 << (n & 63))
    }

    fn insert(&mut self, text: &str) {
        for gram in text.as_bytes().windows(3) {
            let (i, mask) = Self::bit(gram);
            self.0[i] |= mask;
        }
    }

    pub fn maybe_contains(&self, query: &str) -> bool {
        query.as_bytes().windows(3).take(32).all(|gram| {
            let (i, mask) = Self::bit(gram);
            self.0[i] & mask != 0
        })
    }
}
