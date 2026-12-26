//! Slow, fail-closed sweep for file purge. Call before acquiring SQL locks.
//! Every new durable reference is pinned in the database before publication,
//! so the Drive transaction must still check revision and pins under row lock.
use super::{null_vec, references::References, wire::ChatAttachment};
use crate::{Directory, Error, Owner, Result, Uuid};
use serde::Deserialize;

pub struct DriveUsage {
    pub id: Uuid,
    pub title: String,
    pub draft: bool,
    pub sent: bool,
}
#[derive(Default, Deserialize)]
#[serde(default)]
struct Stored {
    title: String,
    #[serde(deserialize_with = "null_vec")]
    draft_attachments: Vec<ChatAttachment>,
    #[serde(deserialize_with = "null_vec")]
    turns: Vec<Part>,
    #[serde(deserialize_with = "null_vec")]
    contexts: Vec<Option<Vec<Part>>>,
}
#[derive(Deserialize)]
struct Part {
    #[serde(default, deserialize_with = "null_vec")]
    attachments: Vec<ChatAttachment>,
}

impl Directory {
    /// Resolve only the authenticated owner's personal files. No data should
    /// be surfaced to other viewers, including administrators and project peers.
    pub async fn drive_references(&self, owner: Owner, file_id: i64) -> Result<Vec<DriveUsage>> {
        if file_id <= 0 {
            return Err(Error::InvalidAttachment);
        }
        self.job(&self.0.readers, move |inner, cancel| {
            let files = match inner.files(owner) {
                Ok(f) => f,
                Err(Error::Missing) => return Ok(vec![]),
                Err(e) => return Err(e),
            };
            let mut rows = Vec::new();
            files.visit(|id, stamp| {
                cancel.check()?;
                let (actual, bytes) = files.load_record(id)?;
                if actual != stamp {
                    return Err(Error::Changed);
                }
                let hidden = References::from_bytes(&bytes)?.drive.contains(&file_id);
                let record: Stored = serde_json::from_slice(&bytes)?;
                let matches = |a: &ChatAttachment| a.drive_file_id == file_id;
                let draft = record.draft_attachments.iter().any(matches);
                let sent = record
                    .turns
                    .iter()
                    .chain(record.contexts.iter().flatten().flatten())
                    .any(|part| part.attachments.iter().any(matches));
                if hidden || draft || sent {
                    rows.push(DriveUsage {
                        id,
                        title: record.title,
                        draft,
                        sent,
                    });
                }
                Ok(())
            })?;
            rows.sort_unstable_by_key(|row| row.id);
            Ok(rows)
        })
        .await
    }
}
