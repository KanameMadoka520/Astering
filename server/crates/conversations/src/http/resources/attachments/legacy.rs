//! A private, read-only view over pre-Drive uploads. The ordinary file list
//! may request a cheap count. Only an explicit visit reads chat metadata.
//! Download goes through the original handler, with the original hash and AAD.
use super::{MAX_BYTES, Visible, media};
use crate::{Directory, Error, Owner, Result, Uuid, storage::OVERHEAD};
use serde::Serialize;
use std::collections::{BTreeMap, BTreeSet};

#[derive(Serialize)]
pub struct LegacyChatFile {
    pub conversation_id: Uuid,
    pub id: String,
    pub name: String,
    pub mime: String,
    pub size: i64,
}

#[derive(Default, Serialize)]
pub struct LegacyChatPage {
    pub files: Vec<LegacyChatFile>,
    pub unavailable: usize,
}

impl Directory {
    pub async fn legacy_chat_count(&self, owner: Owner) -> Result<usize> {
        self.job(&self.0.readers, move |inner, cancel| {
            cancel.check()?;
            match inner.files(owner) {
                Ok(files) => files.visit_legacy(|_| ()),
                Err(Error::Missing) => Ok(0),
                Err(e) => Err(e),
            }
        })
        .await
    }

    pub async fn legacy_chat_files(&self, owner: Owner) -> Result<LegacyChatPage> {
        self.job(&self.0.readers, move |inner, cancel| {
            let files = match inner.files(owner) {
                Ok(f) => f,
                Err(Error::Missing) => return Ok(LegacyChatPage::default()),
                Err(e) => return Err(e),
            };
            let mut ids = BTreeSet::new();
            let count = files.visit_legacy(|id| {
                ids.insert(id.to_owned());
            })?;
            if count == 0 {
                return Ok(LegacyChatPage::default());
            }
            // Only draft and visible message attachments are download grants.
            // No titles, hidden contexts, bodies or account paths in the result.
            let mut items = BTreeMap::new();
            files.visit_stamps(|id, stamp| {
                cancel.check()?;
                if ids.is_empty() || stamp.is_err() {
                    return Ok(());
                }
                let Ok((opened, raw)) = files.load_record(id) else {
                    return Ok(());
                };
                let Ok(visible) = serde_json::from_slice::<Visible>(&raw) else {
                    return Ok(());
                };
                if visible.id != id || Ok(opened) != stamp || files.stamp(id) != Ok(opened) {
                    return Ok(());
                }
                for item in visible.attachments() {
                    if item.drive_file_id > 0
                        || !ids.contains(&item.id)
                        || !(1..=MAX_BYTES as i64).contains(&item.size)
                        || files.attachment_size(&item.id) != Ok(item.size as u64 + OVERHEAD as u64)
                    {
                        continue;
                    }
                    let mime = media::safe_mime(&item.mime).to_owned();
                    let name = media::clean(&item.name).unwrap_or_else(|| "attachment".to_owned());
                    ids.remove(&item.id);
                    items.insert(
                        item.id.clone(),
                        LegacyChatFile {
                            conversation_id: id,
                            id: item.id.clone(),
                            name,
                            mime,
                            size: item.size,
                        },
                    );
                }
                Ok(())
            })?;
            Ok(LegacyChatPage {
                files: items.into_values().collect(),
                unavailable: ids.len(),
            })
        })
        .await
    }
}
