//! Project a private file onto the fixed v2 public schema. No response ever
//! serializes an input, checkpoint, native provider field or retry history.
pub(crate) mod drive;
mod recovery;
pub(crate) mod references;
pub(crate) mod wire;

use crate::{Error, Result, record::Record, storage::Files};
use serde::{Deserialize, Deserializer, Serialize};
use serde_json::value::RawValue;
use std::collections::{BTreeMap, BTreeSet, HashMap};
use uuid::Uuid;
use wire::{ChatAttachment, Conversation, ConversationStorage};

fn zero(n: &i64) -> bool {
    *n == 0
}

fn null_vec<'de, D, T>(de: D) -> std::result::Result<Vec<T>, D::Error>
where
    D: Deserializer<'de>,
    T: Deserialize<'de>,
{
    Ok(Option::<Vec<T>>::deserialize(de)?.unwrap_or_default())
}

impl Conversation {
    pub fn from_record(record: &Record, raw: &[u8]) -> Result<Self> {
        let mut out: Self = serde_json::from_slice(raw)?;
        let receipt = record.receipt()?;
        let summary = record.summary()?;
        out.title = summary.title;
        out.pinned = summary.pinned;
        out.archived = summary.archived;
        out.latest_reply_id = receipt.latest_reply_id;
        out.unread = receipt.unread;
        out.storage = None;
        recovery::recover(&mut out, raw, summary.running)?;
        Ok(out)
    }

    pub(crate) fn attachments(&self) -> impl Iterator<Item = &ChatAttachment> {
        self.draft_attachments
            .iter()
            .chain(self.turns.iter().flat_map(|t| t.attachments.iter()))
    }

    pub fn drive_ids(&self) -> BTreeSet<i64> {
        self.attachments()
            .map(|a| a.drive_file_id)
            .filter(|id| *id > 0)
            .collect()
    }

    pub fn decorate(
        &mut self,
        files: &Files<'_>,
        bytes: u64,
        drive: &HashMap<i64, i64>,
    ) -> Result<()> {
        let mut stats = ConversationStorage {
            record_bytes: bytes as i64,
            ..Default::default()
        };
        let mut seen = BTreeSet::new();
        let mut available = BTreeSet::new();
        let mut absent = Vec::new();
        for a in self.attachments() {
            let hash = if a.drive_file_id > 0 {
                ""
            } else {
                a.id.as_str()
            };
            if !seen.insert((a.drive_file_id, hash)) {
                continue;
            }
            stats.attachment_count += 1;
            let stored = if a.drive_file_id > 0 {
                if (1..=32 * 1024 * 1024).contains(&a.size)
                    && drive.get(&a.drive_file_id) == Some(&a.size)
                {
                    stats.drive_attachment_count += 1;
                    stats.drive_attachment_bytes += a.size;
                    Some(a.size)
                } else {
                    None
                }
            } else {
                match files.attachment_size(&a.id) {
                    Ok(n) => Some(i64::try_from(n).map_err(|_| Error::Limit)?),
                    Err(Error::Missing) => None,
                    Err(e) => return Err(e),
                }
            };
            if let Some(size) = stored {
                stats.attachment_bytes = stats
                    .attachment_bytes
                    .checked_add(size)
                    .ok_or(Error::Limit)?;
                available.insert(a.id.clone());
            } else {
                absent.push(a.id.clone());
            }
        }
        stats.missing_count = absent.iter().filter(|id| !available.contains(*id)).count() as i64;
        stats.total_bytes = stats
            .record_bytes
            .checked_add(stats.attachment_bytes)
            .ok_or(Error::Limit)?;
        self.storage = Some(stats);
        for a in self
            .draft_attachments
            .iter_mut()
            .chain(self.turns.iter_mut().flat_map(|t| t.attachments.iter_mut()))
        {
            a.missing = !available.contains(&a.id);
        }
        Ok(())
    }

    pub fn create(id: Uuid, now: String, title: &str) -> Result<Self> {
        if title.chars().count() > 150 {
            return Err(Error::InvalidMetadata);
        }
        Ok(Self {
            id: id.to_string(),
            title: title.trim().to_owned(),
            created: now.clone(),
            updated: now,
            ..Default::default()
        })
    }

    pub fn to_private(&self) -> Result<Vec<u8>> {
        Ok(serde_json::to_vec(&NewFile::empty(self))?)
    }

    pub fn branch(mut self, raw: &[u8], new_id: Uuid, turn: Uuid, now: String) -> Result<Vec<u8>> {
        let turn_id = turn.to_string();
        let cut = self
            .turns
            .iter()
            .position(|t| t.id == turn_id)
            .ok_or(Error::Missing)?
            + 1;
        let mut private: History<'_> = serde_json::from_slice(raw)?;
        if cut > private.contexts.len() {
            return Err(Error::InvalidRecord);
        }
        private.contexts.truncate(cut);
        self.draft_attachments.clear();
        self.pinned = false;
        self.archived = false;
        self.parent_id = std::mem::replace(&mut self.id, new_id.to_string());
        self.parent_turn_id = turn_id;
        self.created = now.clone();
        self.updated = now;
        self.turns.truncate(cut);
        self.compactions.clear();
        self.unread = false;
        self.latest_reply_id.clear();
        let mut retained = BTreeMap::new();
        let mut requests = BTreeMap::new();
        for t in &mut self.turns {
            if private.context_rebased.get(&t.id) == Some(&true) {
                retained.insert(t.id.clone(), true);
            }
            if let Some(fp) = private.requests.remove(&t.request_id) {
                requests.insert(t.request_id.clone(), fp);
            }
            if matches!(
                t.status.as_str(),
                "awaiting_approval" | "awaiting_input" | "paused"
            ) {
                t.status = "stopped".to_owned();
                t.result.pending = None;
                t.result.pause.clear();
            }
            t.retryable = false;
        }
        let mut branch = NewFile {
            public: &self,
            read_through_reply_id: String::new(),
            history: History {
                contexts: private.contexts,
                context_rebased: retained,
                requests,
            },
        };
        // Baseline must be the latest turn in the branch, not the current
        // latest turn in the parent or an acknowledgement from a different run.
        let record = Record::from_bytes(&serde_json::to_vec(&branch)?, new_id)?;
        branch.read_through_reply_id = record.receipt()?.latest_reply_id;
        Ok(serde_json::to_vec(&branch)?)
    }
}

#[derive(Default, Deserialize, Serialize)]
#[serde(default)]
struct History<'a> {
    #[serde(borrow)]
    contexts: Vec<&'a RawValue>,
    #[serde(skip_serializing_if = "BTreeMap::is_empty")]
    context_rebased: BTreeMap<String, bool>,
    #[serde(skip_serializing_if = "BTreeMap::is_empty")]
    requests: BTreeMap<String, String>,
}

#[derive(Serialize)]
struct NewFile<'a> {
    #[serde(flatten)]
    public: &'a Conversation,
    read_through_reply_id: String,
    #[serde(flatten)]
    history: History<'a>,
}

impl<'a> NewFile<'a> {
    fn empty(public: &'a Conversation) -> Self {
        Self {
            public,
            read_through_reply_id: String::new(),
            history: History::default(),
        }
    }
}
