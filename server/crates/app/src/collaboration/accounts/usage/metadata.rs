//! No file contents or names leave this boundary. Pin each directory using
//! descriptor-relative operations, and only stat canonical single components.
use super::Account;
use rustix::{
    fd::OwnedFd,
    fs::{self, AtFlags, Dir, FileType, Mode, OFlags},
    io::Errno,
};
use std::{path::Path, time::Instant};
use uuid::Uuid;

const FLAGS: OFlags = OFlags::RDONLY
    .union(OFlags::DIRECTORY)
    .union(OFlags::NOFOLLOW)
    .union(OFlags::CLOEXEC);
const MAX_ENTRIES: usize = 250_000;

fn child(dir: &OwnedFd, name: &str) -> Result<Option<OwnedFd>, Errno> {
    match fs::openat(dir, name, FLAGS, Mode::empty()) {
        Ok(fd) => Ok(Some(fd)),
        Err(Errno::NOENT) => Ok(None),
        Err(e) => Err(e),
    }
}

fn size(dir: &OwnedFd, name: &str, complete: &mut bool) -> Option<i64> {
    match fs::statat(dir, name, AtFlags::SYMLINK_NOFOLLOW) {
        Ok(st)
            if FileType::from_raw_mode(st.st_mode) == FileType::RegularFile
                && st.st_nlink == 1
                && st.st_size >= 0 =>
        {
            Some(st.st_size)
        }
        Err(Errno::NOENT) => None,
        _ => {
            *complete = false;
            None
        }
    }
}

fn conversation(name: &str) -> bool {
    name.strip_suffix(".enc")
        .is_some_and(|s| s.len() == 36 && Uuid::parse_str(s).is_ok_and(|id| id.to_string() == s))
}

fn attachment(name: &str) -> bool {
    name.strip_suffix(".enc").is_some_and(|s| {
        s.len() == 64
            && s.bytes()
                .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
    })
}

struct Budget {
    until: Instant,
    remaining: usize,
}

impl Budget {
    fn available(&self) -> bool {
        self.remaining > 0 && Instant::now() < self.until
    }

    fn files(
        &mut self,
        dir: &OwnedFd,
        canonical: fn(&str) -> bool,
        complete: &mut bool,
    ) -> (i64, i64) {
        let Ok(entries) = Dir::read_from(dir) else {
            *complete = false;
            return (0, 0);
        };
        let (mut count, mut bytes) = (0, 0i64);
        for entry in entries {
            if !self.available() {
                *complete = false;
                break;
            }
            let Ok(entry) = entry else {
                *complete = false;
                break;
            };
            let raw = entry.file_name().to_bytes();
            if raw == b"." || raw == b".." {
                continue;
            }
            self.remaining -= 1;
            let Ok(name) = std::str::from_utf8(raw) else {
                continue;
            };
            if canonical(name)
                && let Some(n) = size(dir, name, complete)
            {
                if let Some(sum) = bytes.checked_add(n) {
                    bytes = sum;
                    count += 1;
                } else {
                    *complete = false;
                    break;
                }
            }
        }
        (count, bytes)
    }

    fn account(
        &mut self,
        ai: &OwnedFd,
        conversations: Option<&OwnedFd>,
        row: &mut Account,
    ) -> Result<(), Errno> {
        let uid = row.user.id.to_string();
        let complete = &mut row.ai_scan_complete;
        let c = &mut row.counts;
        c.ai_settings_bytes = size(ai, &format!("{uid}.enc"), complete).unwrap_or_default();
        let Some(conversations) = conversations else {
            return Ok(());
        };
        let Some(dir) = child(conversations, &uid)? else {
            return Ok(());
        };
        let mcp = size(&dir, ".mcp-settings", complete).unwrap_or_default();
        c.ai_settings_bytes = c
            .ai_settings_bytes
            .checked_add(mcp)
            .ok_or(Errno::OVERFLOW)?;
        c.ai_automation_bytes = size(&dir, ".automations.enc", complete).unwrap_or_default();
        (c.ai_conversations, c.ai_conversation_bytes) = self.files(&dir, conversation, complete);
        if let Some(attachments) = child(&dir, "attachments")? {
            c.ai_attachment_bytes = self.files(&attachments, attachment, complete).1;
        }
        Ok(())
    }
}

pub(super) fn scan(root: &Path, rows: &mut [Account], until: Instant) {
    let mut budget = Budget {
        until,
        remaining: MAX_ENTRIES,
    };
    let ai = fs::open(root, FLAGS, Mode::empty()).and_then(|fd| child(&fd, ".tcymc-ai"));
    let conversations = match &ai {
        Ok(Some(dir)) => child(dir, "conversations"),
        _ => Ok(None),
    };
    for row in rows {
        row.ai_scan_complete = ai.is_ok() && conversations.is_ok() && budget.available();
        if row.ai_scan_complete
            && let Ok(Some(ai)) = &ai
            && budget
                .account(
                    ai,
                    conversations.as_ref().ok().and_then(Option::as_ref),
                    row,
                )
                .is_err()
        {
            row.ai_scan_complete = false;
        }
        let c = &mut row.counts;
        for value in [
            c.ai_settings_bytes,
            c.ai_automation_bytes,
            c.ai_conversation_bytes,
            c.ai_attachment_bytes,
        ] {
            if let Some(sum) = c.ai_bytes.checked_add(value) {
                c.ai_bytes = sum
            } else {
                row.ai_scan_complete = false
            }
        }
        c.total_storage_bytes = c.file_bytes.checked_add(c.ai_bytes).unwrap_or_else(|| {
            row.ai_scan_complete = false;
            c.file_bytes
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_lowercase_canonical_names_count() {
        let id = "ab12acbd-4373-4ad8-b305-ea7a96a5eede";
        assert!(conversation(&format!("{id}.enc")));
        assert!(!conversation(&format!("{}.enc", id.to_uppercase())));
        assert!(!conversation(&format!("{id}.enc.backup")));
        assert!(attachment(&format!("{}.enc", "ef".repeat(32))));
        assert!(!attachment(&format!("{}.enc", "AB".repeat(32))));
        assert!(!attachment(&format!("{}.enc", "00".repeat(31))));
    }
}
