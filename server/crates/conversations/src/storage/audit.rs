//! Offline, read-only inspection. No directory repair, caches, writer locks,
//! socket connections, provider calls, plaintext or per-account output.
use super::{
    DIR_FLAGS, Dir, Errno, Error, Files, Key, Mode, OwnedFd, Owner, Path, Result, Uuid,
    fingerprint, fs, push,
};
use crate::{
    Record,
    detail::{references::References, wire::Conversation},
    http,
};
use serde::Serialize;
use std::collections::BTreeSet;

#[derive(Default, Serialize)]
pub struct ArchiveAudit {
    pub settings: usize,
    pub push_settings: usize,
    pub mcp_settings: usize,
    pub automation_books: usize,
    pub automations: usize,
    pub conversations: usize,
    pub turns: usize,
    pub legacy_images: usize,
    /// Authenticated legacy blobs whose bytes match a reference in a loaded conversation.
    pub referenced_legacy_images: usize,
    /// The subset also present in user-visible turns or drafts with a matching size.
    pub visible_legacy_images: usize,
    /// Authenticated legacy blobs with no legacy reference in a fully scanned account.
    pub unreferenced_legacy_images: usize,
    pub unfinished: usize,
    pub unknown_owner: usize,
    pub unreadable: usize,
    pub missing_images: usize,
}
impl ArchiveAudit {
    pub fn clean(&self) -> bool {
        self.unfinished == 0
            && self.unknown_owner == 0
            && self.unreadable == 0
            && self.missing_images == 0
    }

    fn count(&mut self, result: Result<()>) {
        if result.is_err() {
            self.unreadable += 1
        }
    }
    fn chat(
        &mut self,
        files: &Files<'_>,
        name: &str,
        incomplete: &mut BTreeSet<String>,
        visible: &mut BTreeSet<(String, i64)>,
    ) -> Result<BTreeSet<String>> {
        let id = Uuid::parse_str(name).map_err(|_| Error::InvalidRecord)?;
        if id.to_string() != name {
            return Err(Error::InvalidRecord);
        }
        let (_, raw) = files.load_record(id)?;
        let record = Record::parse(&raw, id, true)?;
        let summary = record.summary()?;
        let chat = Conversation::from_record(&record, &raw)?;
        let mut refs = References::default();
        if let Err(error) = refs.scan(&raw) {
            // Preserve the existing missing-image tally without treating
            // references from a failed scan as confirmed.
            incomplete.extend(refs.legacy);
            return Err(error);
        }
        visible.extend(
            chat.attachments()
                .filter(|a| a.drive_file_id <= 0)
                .map(|a| (a.id.clone(), a.size)),
        );
        self.conversations += 1;
        self.turns += summary.turn_count;
        self.unfinished += usize::from(summary.running);
        Ok(refs.legacy)
    }
    fn account(&mut self, files: &Files<'_>) -> Result<()> {
        let mut legacy = BTreeSet::new();
        let mut incomplete = BTreeSet::new();
        let mut visible = BTreeSet::new();
        let mut complete_chat_scan = true;
        for entry in Dir::read_from(&files.dir)? {
            let item = entry?;
            let name = item.file_name().to_str().map_err(|_| Error::UnsafePath)?;
            match name {
                ".mcp-settings" => {
                    let result = files.load_mcp().and_then(|b| http::mcp::check_archive(&b));
                    self.mcp_settings += usize::from(result.is_ok());
                    self.count(result);
                }
                super::automations::NAME => {
                    match files
                        .load_book()
                        .and_then(|b| http::automations::check_archive(&b))
                    {
                        Ok((n, running)) => {
                            self.automation_books += 1;
                            self.automations += n;
                            self.unfinished += running;
                        }
                        Err(_) => self.unreadable += 1,
                    }
                }
                _ => {
                    if let Some(stem) = name.strip_suffix(".enc") {
                        match self.chat(files, stem, &mut incomplete, &mut visible) {
                            Ok(refs) => legacy.extend(refs),
                            Err(_) => {
                                complete_chat_scan = false;
                                self.unreadable += 1;
                            }
                        }
                    }
                }
            }
        }
        self.legacy_attachments(files, legacy, incomplete, complete_chat_scan, visible)
    }

    fn legacy_attachments(
        &mut self,
        files: &Files<'_>,
        mut legacy: BTreeSet<String>,
        mut incomplete: BTreeSet<String>,
        complete_chat_scan: bool,
        visible: BTreeSet<(String, i64)>,
    ) -> Result<()> {
        if let Some(dir) = subdir(&files.dir, "attachments")? {
            for entry in Dir::read_from(dir)? {
                let item = entry?;
                let name = item.file_name().to_str().map_err(|_| Error::UnsafePath)?;
                if let Some(hash) = name.strip_suffix(".enc") {
                    let referenced = legacy.remove(hash);
                    incomplete.remove(hash);
                    match files.legacy(hash) {
                        Ok(bytes) => {
                            self.legacy_images += 1;
                            if referenced && fingerprint(&bytes) == hash {
                                self.referenced_legacy_images += 1;
                                self.visible_legacy_images += usize::from(
                                    visible.contains(&(hash.to_owned(), bytes.len() as i64)),
                                );
                            } else if !referenced && complete_chat_scan {
                                self.unreferenced_legacy_images += 1;
                            }
                        }
                        Err(_) => self.unreadable += 1,
                    }
                }
            }
        }
        self.missing_images += legacy.union(&incomplete).count();
        Ok(())
    }
    fn settings(
        &mut self,
        dir: &OwnedFd,
        key: &Key,
        owners: &BTreeSet<i64>,
        bark: bool,
    ) -> Result<()> {
        for entry in Dir::read_from(dir)? {
            let item = entry?;
            let name = item.file_name().to_str().map_err(|_| Error::UnsafePath)?;
            let Some(stem) = name.strip_suffix(".enc") else {
                continue;
            };
            let Some(owner) = self.owner(stem, owners) else {
                continue;
            };
            let files = Files {
                dir: rustix::io::dup(dir)?,
                key,
                owner,
            };
            let result = if bark {
                files.load(name, stem, push::LIMIT).map(|p| p.1)
            } else {
                files.load_settings()
            };
            if result.is_ok_and(|raw| {
                matches!(
                    serde_json::from_slice::<serde_json::Value>(&raw),
                    Ok(serde_json::Value::Object(_))
                )
            }) {
                if bark {
                    self.push_settings += 1
                } else {
                    self.settings += 1
                }
            } else {
                self.unreadable += 1
            }
        }
        Ok(())
    }
    fn owner(&mut self, name: &str, owners: &BTreeSet<i64>) -> Option<Owner> {
        if let Ok(id) = name.parse::<i64>()
            && id > 0
            && id.to_string() == name
        {
            if owners.contains(&id) {
                return Some(Owner(id));
            }
            self.unknown_owner += 1;
        } else {
            self.unreadable += 1
        }
        None
    }
}
fn subdir(root: &OwnedFd, name: &str) -> Result<Option<OwnedFd>> {
    match fs::openat(root, name, DIR_FLAGS, Mode::empty()) {
        Err(Errno::NOENT) => Ok(None),
        result => Ok(Some(result?)),
    }
}
pub fn inspect_archive(base: &Path, service_secret: &str, owners: &[i64]) -> Result<ArchiveAudit> {
    let owners = owners.iter().copied().collect();
    let mut report = ArchiveAudit::default();
    let root = fs::open(base, DIR_FLAGS, Mode::empty())?;
    if let Some(push) = subdir(&root, push::FOLDER)? {
        let key = Key::domain(b"tcymc-bark-v1:", service_secret)?;
        report.settings(&push, &key, &owners, true)?;
    }
    let Some(ai) = subdir(&root, ".tcymc-ai")? else {
        return Ok(report);
    };
    let key = Key::from_secret(service_secret)?;
    report.settings(&ai, &key, &owners, false)?;
    if let Some(chats) = subdir(&ai, "conversations")? {
        for entry in Dir::read_from(&chats)? {
            let item = entry?;
            let name = item.file_name().to_str().map_err(|_| Error::UnsafePath)?;
            if name.starts_with('.') {
                continue;
            }
            let Some(owner) = report.owner(name, &owners) else {
                continue;
            };
            let result = Files::at(base, &key, owner, false).and_then(|f| report.account(&f));
            report.count(result);
        }
    }
    Ok(report)
}
