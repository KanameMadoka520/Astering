//! Durable replay boundary for the legacy request-scoped assistant. Each
//! request has one atomic authenticated file. The per-owner advisory lease
//! is independent of every conversation, automation, and database lock.
use super::*;
use serde::{Deserialize, Serialize};
use serde_json::value::RawValue;
use std::time::Duration;

pub(crate) const TTL: Duration = Duration::from_secs(600);
// Model scheduling stops after three minutes. A write handed to the domain
// keeps its exclusive lease until it settles, including past that deadline.
pub(crate) const HOLD: Duration = Duration::from_secs(180 + TTL.as_secs());
pub(crate) const MAX_ENTRIES: usize = 256;
pub(crate) const CAPACITY: usize = 32 * 1024 * 1024;
const FOLDER: &str = ".run-receipts";
const LOCK: &str = ".owner.lock";
const OVERDRAFT: usize = 1024;

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Receipt {
    fingerprint: String,
    until: i64,
    reply: Option<Box<RawValue>>,
}

pub(crate) enum Admission {
    Launch(Ticket),
    Stored,
    Replay(Vec<u8>, Duration),
}

pub(crate) struct Ticket {
    _lock: OwnedFd,
    dir: OwnedFd,
    owner: Owner,
    hash: String,
    capacity: usize,
    fingerprint: String,
}

pub(crate) fn open<'a>(base: &Path, key: &'a Key, owner: Owner, create: bool) -> Result<Files<'a>> {
    Files::under(
        base,
        key,
        owner,
        create,
        &[".tcymc-ai", "conversations", &owner.0.to_string(), FOLDER],
    )
}
// Keep the directory cursor across batches. A cold scan never loads all
// accounts into memory or drops owners past a fixed pagination cutoff.
pub(crate) struct Scan(Dir);
pub(crate) const BATCH: usize = 256;
pub(crate) fn owners(
    base: &Path,
    cursor: Option<Scan>,
    cancel: &crate::Cancellation,
) -> Result<(Vec<Owner>, Option<Scan>)> {
    let mut scan = match cursor {
        Some(scan) => scan,
        None => {
            let base = fs::open(base, DIR_FLAGS, Mode::empty())?;
            let ai = fs::openat(base, ".tcymc-ai", DIR_FLAGS, Mode::empty())?;
            let parent = fs::openat(ai, "conversations", DIR_FLAGS, Mode::empty())?;
            Scan(Dir::new(parent)?)
        }
    };
    let mut owners = Vec::new();
    for _ in 0..BATCH {
        cancel.check()?;
        let Some(entry) = scan.0.next() else {
            return Ok((owners, None));
        };
        let entry = entry?;
        let Some(name) = entry.file_name().to_str().ok() else {
            continue;
        };
        if let Ok(id) = name.parse::<i64>()
            && id > 0
            && id.to_string() == name
        {
            owners.push(Owner(id));
        }
    }
    Ok((owners, Some(scan)))
}

fn digest(id: &str) -> String {
    fingerprint(id.as_bytes())
}
fn aad(owner: Owner, name: &str) -> String {
    format!("astering:ai-command-receipt:v1:{}:{name}", owner.0)
}
fn read(files: &Files<'_>, name: &str) -> Result<Receipt> {
    let (_, bytes) = files.load(name, &aad(files.owner, name), CAPACITY)?;
    Ok(serde_json::from_slice(&bytes)?)
}
fn save(
    files: &Files<'_>,
    name: &str,
    fingerprint: String,
    until: i64,
    reply: Option<&[u8]>,
    capacity: usize,
) -> Result<()> {
    let mut receipt = Receipt {
        fingerprint,
        until,
        reply: None,
    };
    if let Some(bytes) = reply
        && bytes.len().saturating_add(OVERDRAFT) <= capacity
    {
        receipt.reply = Some(serde_json::from_slice(bytes)?);
    }
    files.save(
        name,
        &aad(files.owner, name),
        serde_json::to_vec(&receipt)?,
        capacity.checked_sub(OVERHEAD).ok_or(Error::Limit)?,
        || Ok(()),
    )
}

// Filesystem time is only a negative optimization. A timestamp change is
// never sufficient to expire a receipt. Verify the encrypted expiry first.
#[derive(Default)]
struct Usage {
    used: usize,
    count: usize,
    next: Option<Duration>,
}
fn prune(files: &Files<'_>, now: i64, replacing: Option<&str>) -> Result<Usage> {
    let mut usage = Usage::default();
    let mut deleted = false;
    for (i, entry) in Dir::read_from(&files.dir)?.enumerate() {
        if i >= MAX_ENTRIES + 16 {
            return Err(Error::Limit);
        }
        let entry = entry?;
        let name = entry.file_name().to_str().map_err(|_| Error::UnsafePath)?;
        if matches!(name, "." | ".." | LOCK) || Some(name) == replacing {
            continue;
        }
        if let Some(suffix) = name.strip_prefix(".conversation-")
            && Uuid::parse_str(suffix)
                .is_ok_and(|id| id.get_version_num() == 4 && id.to_string() == suffix)
        {
            // A writer interrupted between fsync and atomic rename. We own
            // the folder's exclusive lock so no such file is currently live.
            Stamp::for_file(&files.file(name)?)?;
            fs::unlinkat(&files.dir, name, AtFlags::empty())?;
            deleted = true;
            continue;
        }
        if name.len() != 64
            || !name
                .bytes()
                .all(|c| c.is_ascii_hexdigit() && !c.is_ascii_uppercase())
        {
            return Err(Error::UnsafePath);
        }
        let stamp = Stamp::for_file(&files.file(name)?)?;
        let earliest = expiry(stamp.modified.0, TTL);
        let until = if earliest <= now || stamp.modified.0 > now {
            read(files, name)?.until
        } else {
            earliest
        };
        if until <= now {
            fs::unlinkat(&files.dir, name, AtFlags::empty())?;
            deleted = true;
            continue;
        }
        let delay = Duration::from_secs(until.abs_diff(now)).min(HOLD);
        usage.next = Some(usage.next.unwrap_or(HOLD).min(delay));
        usage.used = usage
            .used
            .checked_add(stamp.size as usize)
            .ok_or(Error::Limit)?;
        if usage.used > CAPACITY {
            return Err(Error::Limit);
        }
        usage.count += 1;
    }
    if deleted {
        fs::fsync(&files.dir)?;
    }
    Ok(usage)
}

pub(crate) fn cleanup(files: &Files<'_>, now: i64) -> Result<Option<Duration>> {
    let _lock = super::automations::lock(&files.dir, LOCK, false)?;
    Ok(prune(files, now, None)?.next)
}

// A memory hit can only read a previously published record. It must not
// become an admission if the durable storage is missing or has expired.
pub(crate) fn replay(
    files: &Files<'_>,
    id: &str,
    fingerprint: &str,
    now: i64,
) -> Result<Option<(Vec<u8>, Duration)>> {
    match read(files, &digest(id)) {
        Ok(row) if row.until > now => {
            if fingerprint != row.fingerprint {
                return Err(Error::Changed);
            }
            let remaining = Duration::from_secs(row.until.abs_diff(now)).min(TTL);
            row.reply
                .map(|r| Some((r.get().as_bytes().to_vec(), remaining)))
                .ok_or(Error::Unknown)
        }
        Ok(_) | Err(Error::Missing) => Ok(None),
        Err(e) => Err(e),
    }
}
fn expiry(now: i64, lifetime: Duration) -> i64 {
    // Seconds since epoch are truncated, never shorten a user's retry window.
    now.saturating_add(lifetime.as_secs() as i64 + 1)
}

pub(crate) fn reserve(
    files: Files<'_>,
    id: &str,
    fingerprint: String,
    now: i64,
    known: Option<&[u8]>,
) -> Result<Admission> {
    let lock = super::automations::lock(&files.dir, LOCK, false)?;
    let hash = digest(id);
    if let Some((reply, remaining)) =
        replay(&files, id, &fingerprint, now).map_err(|error| match error {
            Error::Changed => Error::Changed,
            _ => Error::Unknown,
        })?
    {
        return Ok(Admission::Replay(reply, remaining));
    }
    let usage = prune(&files, now, Some(&hash))?;
    let capacity = CAPACITY - usage.used;
    if usage.count >= MAX_ENTRIES
        || capacity < OVERDRAFT.saturating_add(known.map_or(0, <[u8]>::len))
    {
        return Err(Error::Busy);
    }
    let lifetime = if known.is_some() { TTL } else { HOLD };
    save(
        &files,
        &hash,
        fingerprint.clone(),
        expiry(now, lifetime),
        known,
        capacity,
    )?;
    if known.is_some() {
        return Ok(Admission::Stored);
    }
    Ok(Admission::Launch(Ticket {
        _lock: lock,
        dir: files.dir,
        owner: files.owner,
        hash,
        capacity,
        fingerprint,
    }))
}

impl Ticket {
    pub(crate) fn finish(self, key: &Key, now: i64, reply: &[u8]) -> Result<()> {
        let files = Files {
            dir: self.dir,
            key,
            owner: self.owner,
        };
        save(
            &files,
            &self.hash,
            self.fingerprint,
            expiry(now, TTL),
            Some(reply),
            self.capacity,
        )
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    const ID: &str = "../../outside";
    const REPLY: &[u8] = br#"{"reply":"confirmed","operations":[{"status":"succeeded"}]}"#;
    #[test]
    fn command_restart_exclusion_and_encrypted_recovery() {
        let folder = tempfile::tempdir().unwrap();
        let key = Key::from_secret("local-fixture").unwrap();
        let now = chrono::Utc::now().timestamp();
        let file = |n| open(folder.path(), &key, Owner(n), true).unwrap();
        let admit = |n, id: &str, hash: &str| reserve(file(n), id, hash.into(), now, None);
        let Admission::Launch(job) = admit(7, ID, "session1").unwrap() else {
            panic!()
        };
        assert!(matches!(
            admit(7, "different", "session1"),
            Err(Error::Busy)
        ));
        // A second owner can immediately issue the same ID.
        let Admission::Launch(aborted) = admit(8, ID, "session1").unwrap() else {
            panic!()
        };
        drop(aborted);
        assert!(matches!(admit(8, ID, "session1"), Err(Error::Unknown)));
        assert!(matches!(admit(8, ID, "session2"), Err(Error::Changed)));
        job.finish(&key, now, REPLY).unwrap();
        let Admission::Replay(reply, remaining) =
            reserve(file(7), ID, "session1".into(), now + 590, None).unwrap()
        else {
            panic!()
        };
        assert_eq!(reply, REPLY);
        assert_eq!(remaining, Duration::from_secs(11));
        assert!(matches!(admit(7, ID, "session2"), Err(Error::Changed)));
        assert!(!folder.path().join("outside").exists());
        let hash = digest(ID);
        let path = folder.path().join(".tcymc-ai/conversations");
        let from = path.join("7").join(FOLDER).join(&hash);
        let dest = path.join("8").join(FOLDER).join(&hash);
        let encrypted = std::fs::read(&from).unwrap();
        assert!(!String::from_utf8_lossy(&encrypted).contains("confirmed"));
        std::fs::copy(&from, &dest).unwrap();
        assert!(admit(8, ID, "session1").is_err());
        assert!(cleanup(&file(8), now + 900).is_err());
        cleanup(&file(7), now + 590).unwrap();
        assert!(from.exists());
        cleanup(&file(7), now + 605).unwrap();
        assert!(!from.exists());
        assert!(matches!(admit(7, ID, "session2"), Ok(Admission::Launch(_))));
    }
    #[test]
    fn command_expiry_and_limits_fail_closed() {
        let folder = tempfile::tempdir().unwrap();
        let key = Key::from_secret("local-fixture").unwrap();
        let now = chrono::Utc::now().timestamp();
        let file = || open(folder.path(), &key, Owner(7), true).unwrap();
        let attempt = |id: &str, at: i64| reserve(file(), id, "session".into(), at, None);
        drop(attempt(ID, now).unwrap());
        assert!(matches!(attempt(ID, now + 700), Err(Error::Unknown)));
        assert!(matches!(attempt(ID, now + 800), Ok(Admission::Launch(_))));
        // The size budget retains an indeterminate marker if a response
        // does not fit, never a partial JSON reply.
        let Admission::Launch(mut job) = attempt("too large", now).unwrap() else {
            panic!()
        };
        job.capacity = OVERDRAFT;
        job.finish(&key, now, REPLY).unwrap();
        assert!(matches!(attempt("too large", now), Err(Error::Unknown)));
        let f = file();
        for n in 2..MAX_ENTRIES {
            save(
                &f,
                &digest(&format!("f{n}")),
                "session".into(),
                now + 900,
                None,
                OVERDRAFT,
            )
            .unwrap();
        }
        assert!(matches!(attempt("unrelated", now), Err(Error::Busy)));
        assert!(matches!(attempt(ID, now + 820), Err(Error::Unknown)));
    }

    #[test]
    fn command_purge_does_not_restore_receipts() {
        let folder = tempfile::tempdir().unwrap();
        let key = Key::from_secret("local-fixture").unwrap();
        let now = chrono::Utc::now().timestamp();
        let file = |n| open(folder.path(), &key, Owner(n), true).unwrap();
        let cancel = crate::Cancellation(Default::default());
        let Admission::Launch(job) = reserve(file(7), ID, "session".into(), now, None).unwrap()
        else {
            panic!()
        };
        assert!(matches!(
            reserve(file(71), ID, "other".into(), now, Some(REPLY)),
            Ok(Admission::Stored)
        ));
        super::super::purge::account(folder.path(), Owner(7), &cancel).unwrap();
        assert!(job.finish(&key, now, REPLY).is_err());
        let (owners, cursor) = owners(folder.path(), None, &cancel).unwrap();
        assert!(cursor.is_none() && owners == [Owner(71)]);
        assert!(matches!(
            open(folder.path(), &key, Owner(7), false),
            Err(Error::Missing)
        ));
        assert_eq!(
            replay(&file(71), ID, "other", now)
                .unwrap()
                .map(|(bytes, _)| bytes)
                .as_deref(),
            Some(REPLY)
        );
        let blocked = folder
            .path()
            .join(".tcymc-ai/conversations/71")
            .join(FOLDER)
            .join(".conversation-unknown");
        std::fs::write(&blocked, b"keep").unwrap();
        assert_eq!(cleanup(&file(71), now), Err(Error::UnsafePath));
        assert_eq!(std::fs::read(&blocked).unwrap(), b"keep");
    }

    #[test]
    fn command_owner_cursor_covers_every_batch() {
        let root = tempfile::tempdir().unwrap();
        let parent = root.path().join(".tcymc-ai/conversations");
        std::fs::create_dir_all(&parent).unwrap();
        for n in 1..=BATCH + 4 {
            std::fs::create_dir(parent.join(n.to_string())).unwrap();
        }
        for invalid in ["07", "0", "-1", "metadata"] {
            std::fs::create_dir(parent.join(invalid)).unwrap();
        }
        let cancel = crate::Cancellation(Default::default());
        let (mut batch, cursor) = owners(root.path(), None, &cancel).unwrap();
        assert!(cursor.is_some() && batch.len() <= BATCH);
        let (last, cursor) = owners(root.path(), cursor, &cancel).unwrap();
        assert!(cursor.is_none() && !last.is_empty());
        batch.extend(last);
        batch.sort_by_key(|owner| owner.0);
        let expected = (1..=BATCH + 4).map(|id| Owner(id as i64));
        assert!(batch.into_iter().eq(expected));
    }
}
