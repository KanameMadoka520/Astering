//! Compatibility boundary for .tcymc-ai/conversations/<uid>/<id>.enc.
//! All descendant paths are single components, opened relative to directory
//! descriptors so a replaced symlink cannot redirect a read, write or repair.
#[cfg(feature = "http")]
pub(crate) mod audit;
#[cfg(feature = "http")]
pub(crate) mod automations;
#[cfg(feature = "http")]
pub(crate) mod commands;
#[cfg(feature = "http")]
pub(crate) mod inventory;
#[cfg(feature = "http")]
pub(crate) mod media;
#[cfg(feature = "http")]
pub(crate) mod purge;
#[cfg(feature = "http")]
mod push;
use crate::{Error, Owner, Result};
use ring::{
    aead::{AES_256_GCM, Aad, LessSafeKey, Nonce, UnboundKey},
    digest::{Context, SHA256},
    rand::{SecureRandom, SystemRandom},
};
use rustix::{
    fd::OwnedFd,
    fs::{self, AtFlags, Dir, Mode, OFlags},
    io::Errno,
};
use serde::{Deserialize, Serialize};
use std::{
    fs::File,
    io::{Read, Write},
    os::unix::fs::MetadataExt,
    path::Path,
};
use uuid::Uuid;

const DIR_FLAGS: OFlags = OFlags::RDONLY
    .union(OFlags::DIRECTORY)
    .union(OFlags::NOFOLLOW)
    .union(OFlags::CLOEXEC);
const FILE_FLAGS: OFlags = OFlags::NOFOLLOW
    .union(OFlags::CLOEXEC)
    .union(OFlags::NONBLOCK);
const NONCE_LEN: usize = 12;
pub(crate) const OVERHEAD: usize = NONCE_LEN + 16;
const CACHE: &str = ".directory-v1";
const CACHE_LIMIT: usize = 64 * 1024 * 1024;
const RECORD_LIMIT: usize = 256 * 1024 * 1024;

impl From<Errno> for Error {
    fn from(e: Errno) -> Self {
        match e {
            Errno::NOENT => Self::Missing,
            Errno::LOOP | Errno::NOTDIR => Self::UnsafePath,
            _ => Self::Storage,
        }
    }
}

impl From<std::io::Error> for Error {
    fn from(_: std::io::Error) -> Self {
        Self::Storage
    }
}

#[cfg(feature = "http")]
pub(crate) fn fingerprint(bytes: &[u8]) -> String {
    use std::fmt::Write as _;
    let mut text = String::with_capacity(64);
    for b in ring::digest::digest(&SHA256, bytes).as_ref() {
        write!(text, "{b:02x}").expect("fixed size string");
    }
    text
}

pub(crate) struct Key(LessSafeKey);

impl Key {
    pub fn from_secret(secret: &str) -> Result<Self> {
        Self::domain(b"tcymc-ai-settings-v1:", secret)
    }
    pub(super) fn domain(domain: &[u8], secret: &str) -> Result<Self> {
        if secret.is_empty() {
            return Err(Error::Config);
        }
        let mut hash = Context::new(&SHA256);
        hash.update(domain);
        hash.update(secret.as_bytes());
        let key =
            UnboundKey::new(&AES_256_GCM, hash.finish().as_ref()).map_err(|_| Error::Config)?;
        Ok(Self(LessSafeKey::new(key)))
    }

    fn open(&self, mut data: Vec<u8>, aad: &str) -> Result<Vec<u8>> {
        let nonce: [u8; NONCE_LEN] = data
            .get(..NONCE_LEN)
            .and_then(|b| b.try_into().ok())
            .ok_or(Error::InvalidRecord)?;
        let plain = self
            .0
            .open_within(
                Nonce::assume_unique_for_key(nonce),
                Aad::from(aad.as_bytes()),
                &mut data,
                NONCE_LEN..,
            )
            .map_err(|_| Error::InvalidRecord)?;
        let len = plain.len();
        data.truncate(len);
        Ok(data)
    }

    fn seal(&self, mut data: Vec<u8>, aad: &str) -> Result<([u8; NONCE_LEN], Vec<u8>)> {
        let mut nonce = [0; NONCE_LEN];
        SystemRandom::new()
            .fill(&mut nonce)
            .map_err(|_| Error::Storage)?;
        self.0
            .seal_in_place_append_tag(
                Nonce::assume_unique_for_key(nonce),
                Aad::from(aad.as_bytes()),
                &mut data,
            )
            .map_err(|_| Error::Storage)?;
        Ok((nonce, data))
    }
}

#[derive(Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub(crate) struct Stamp {
    dev: u64,
    inode: u64,
    size: u64,
    changed: (i64, i64),
    modified: (i64, i64),
}

impl Stamp {
    fn for_file(file: &File) -> Result<Self> {
        let md = file.metadata()?;
        // An atomic checkpoint may have replaced this path since openat.
        // Never consume an unlinked old descriptor. Let the reader retry
        // under the writer lock like every other changed snapshot.
        if md.is_file() && md.nlink() == 0 {
            return Err(Error::Changed);
        }
        if !md.is_file() || md.nlink() != 1 {
            return Err(Error::UnsafePath);
        }
        Ok(Self {
            dev: md.dev(),
            inode: md.ino(),
            size: md.len(),
            changed: (md.ctime(), md.ctime_nsec()),
            modified: (md.mtime(), md.mtime_nsec()),
        })
    }

    pub fn size(self) -> u64 {
        self.size
    }
}

pub(crate) struct Files<'a> {
    dir: OwnedFd,
    key: &'a Key,
    owner: Owner,
}

impl<'a> Files<'a> {
    pub fn at(base: &Path, key: &'a Key, owner: Owner, create: bool) -> Result<Self> {
        Self::under(
            base,
            key,
            owner,
            create,
            &[".tcymc-ai", "conversations", &owner.0.to_string()],
        )
    }

    fn under(
        base: &Path,
        key: &'a Key,
        owner: Owner,
        create: bool,
        components: &[&str],
    ) -> Result<Self> {
        let mut dir = fs::open(base, DIR_FLAGS, Mode::empty())?;
        for &component in components {
            if create {
                match fs::mkdirat(&dir, component, Mode::RWXU) {
                    Ok(_) => fs::fsync(&dir)?,
                    Err(Errno::EXIST) => (),
                    Err(other) => return Err(other.into()),
                }
            }
            dir = fs::openat(&dir, component, DIR_FLAGS, Mode::empty())?;
        }
        Ok(Self { dir, key, owner })
    }

    pub fn visit(&self, mut visit: impl FnMut(Uuid, Stamp) -> Result<()>) -> Result<()> {
        self.visit_stamps(|id, stamp| visit(id, stamp?))
    }

    /// The personal inventory skips unreadable entries and marks its totals
    /// incomplete. Other callers continue to fail closed through visit().
    pub fn visit_stamps(
        &self,
        mut visit: impl FnMut(Uuid, Result<Stamp>) -> Result<()>,
    ) -> Result<()> {
        for (i, entry) in Dir::read_from(&self.dir)?.enumerate() {
            if i >= 100_000 {
                return Err(Error::Limit);
            }
            let entry = entry?;
            let Some(name) = entry
                .file_name()
                .to_str()
                .ok()
                .and_then(|s| s.strip_suffix(".enc"))
            else {
                continue;
            };
            if let Ok(id) = Uuid::parse_str(name)
                && id.to_string() == name
            {
                visit(id, self.stamp(id))?;
            }
        }
        Ok(())
    }

    fn file(&self, name: &str) -> Result<File> {
        Ok(File::from(fs::openat(
            &self.dir,
            name,
            OFlags::RDONLY | FILE_FLAGS,
            Mode::empty(),
        )?))
    }

    fn sealed(&self, name: &str, limit: usize) -> Result<(Stamp, Vec<u8>)> {
        let mut file = self.file(name)?;
        let stamp = Stamp::for_file(&file)?;
        if stamp.size > (limit + OVERHEAD) as u64 {
            return Err(Error::Limit);
        }
        let mut data = vec![0; stamp.size as usize];
        file.read_exact(&mut data)?;
        if stamp != Stamp::for_file(&file)? {
            return Err(Error::Changed);
        }
        Ok((stamp, data))
    }

    fn load(&self, name: &str, aad: &str, limit: usize) -> Result<(Stamp, Vec<u8>)> {
        let (stamp, data) = self.sealed(name, limit)?;
        Ok((stamp, self.key.open(data, aad)?))
    }

    /// Hash precisely the bytes authenticated below, without a second path
    /// lookup or copy. No record body leaves the conversations crate.
    #[cfg(feature = "http")]
    pub fn reviewed(&self, id: Uuid) -> Result<(Stamp, Vec<u8>, String)> {
        let (stamp, data) = self.sealed(&format!("{id}.enc"), RECORD_LIMIT)?;
        let revision = fingerprint(&data);
        Ok((stamp, self.key.open(data, &self.aad(id))?, revision))
    }

    fn save<G>(
        &self,
        name: &str,
        aad: &str,
        plain: Vec<u8>,
        limit: usize,
        validate: impl FnOnce() -> Result<G>,
    ) -> Result<()> {
        if plain.len() > limit {
            return Err(Error::Limit);
        }
        let (nonce, encrypted) = self.key.seal(plain, aad)?;
        let tmp = if name == format!("{}.enc", self.owner.0) {
            format!(".push-{}-{}", self.owner.0, Uuid::new_v4())
        } else {
            format!(".conversation-{}", Uuid::new_v4())
        };
        let fd = fs::openat(
            &self.dir,
            tmp.as_str(),
            OFlags::WRONLY | OFlags::CREATE | OFlags::EXCL | FILE_FLAGS,
            Mode::RUSR | Mode::WUSR,
        )?;
        let mut file = File::from(fd);
        let stage = || -> Result<G> {
            file.write_all(&nonce)?;
            file.write_all(&encrypted)?;
            file.sync_all()?;
            let grant = validate()?;
            fs::renameat(&self.dir, tmp.as_str(), &self.dir, name)?;
            Ok(grant)
        };
        let _grant = stage().inspect_err(|_| {
            let _ = fs::unlinkat(&self.dir, tmp.as_str(), AtFlags::empty());
        })?;
        fs::fsync(&self.dir).map_err(|_| Error::Unknown)?;
        Ok(())
    }

    pub fn stamp(&self, id: Uuid) -> Result<Stamp> {
        Stamp::for_file(&self.file(&format!("{id}.enc"))?)
    }

    fn aad(&self, id: Uuid) -> String {
        format!("conversation:{}:{id}", self.owner.0)
    }

    pub fn load_record(&self, id: Uuid) -> Result<(Stamp, Vec<u8>)> {
        self.load(&format!("{id}.enc"), &self.aad(id), RECORD_LIMIT)
    }

    pub fn save_record<G>(
        &self,
        id: Uuid,
        plain: Vec<u8>,
        validate: impl FnOnce() -> Result<G>,
    ) -> Result<Stamp> {
        self.save(
            &format!("{id}.enc"),
            &self.aad(id),
            plain,
            RECORD_LIMIT,
            validate,
        )?;
        self.stamp(id).map_err(|_| Error::Unknown)
    }

    #[cfg(feature = "http")]
    pub fn attachment_size(&self, hash: &str) -> Result<u64> {
        let root = self.attachment_dir(hash)?;
        let file = File::from(fs::openat(
            &root,
            format!("{hash}.enc"),
            OFlags::RDONLY | FILE_FLAGS,
            Mode::empty(),
        )?);
        Ok(Stamp::for_file(&file)?.size)
    }

    #[cfg(feature = "http")]
    fn legacy_id(hash: &str) -> bool {
        hash.len() == 64
            && hash
                .bytes()
                .all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
    }

    /// Only discover file names when explicitly requested by the owner.
    /// A name by itself never grants permission to display or download a file.
    #[cfg(feature = "http")]
    pub fn visit_legacy(&self, mut visit: impl FnMut(&str)) -> Result<usize> {
        let root = match fs::openat(&self.dir, "attachments", DIR_FLAGS, Mode::empty()) {
            Ok(dir) => dir,
            Err(Errno::NOENT) => return Ok(0),
            Err(e) => return Err(e.into()),
        };
        let mut count = 0;
        for (index, item) in Dir::read_from(root)?.enumerate() {
            if index >= 100_000 {
                return Err(Error::Limit);
            }
            let item = item?;
            if let Some(id) = item
                .file_name()
                .to_str()
                .ok()
                .and_then(|name| name.strip_suffix(".enc"))
                .filter(|hash| Self::legacy_id(hash))
            {
                visit(id);
                count += 1;
            }
        }
        Ok(count)
    }

    #[cfg(feature = "http")]
    fn attachment_dir(&self, hash: &str) -> Result<OwnedFd> {
        if !Self::legacy_id(hash) {
            return Err(Error::InvalidRecord);
        }
        Ok(fs::openat(
            &self.dir,
            "attachments",
            DIR_FLAGS,
            Mode::empty(),
        )?)
    }

    #[cfg(feature = "http")]
    pub fn remove_attachment(&self, hash: &str) -> Result<()> {
        let root = self.attachment_dir(hash)?;
        fs::unlinkat(&root, format!("{hash}.enc"), AtFlags::empty())?;
        fs::fsync(&root)?;
        Ok(())
    }

    #[cfg(feature = "http")]
    pub fn remove_record(&self, id: Uuid) -> Result<()> {
        self.discard_cache()?;
        fs::unlinkat(&self.dir, format!("{id}.enc"), AtFlags::empty())?;
        fs::fsync(&self.dir).map_err(|_| Error::Unknown)?;
        Ok(())
    }

    #[cfg(feature = "http")]
    pub fn discard_cache(&self) -> Result<()> {
        match fs::unlinkat(&self.dir, CACHE, AtFlags::empty()) {
            Ok(()) | Err(Errno::NOENT) => Ok(()),
            Err(e) => Err(e.into()),
        }
    }

    fn cache_aad(&self) -> String {
        format!("astering:conversation-index:v1:{}", self.owner.0)
    }

    pub fn cache(&self) -> Result<Vec<u8>> {
        Ok(self.load(CACHE, &self.cache_aad(), CACHE_LIMIT)?.1)
    }

    pub fn save_cache(&self, plain: Vec<u8>) -> Result<()> {
        self.save(CACHE, &self.cache_aad(), plain, CACHE_LIMIT, || Ok(()))
    }
}

#[cfg(feature = "http")]
impl crate::Inner {
    /// All changes to the two private settings files must take this lease
    /// after the local settings mutex, before reading the optimistic version
    /// or opening a database transaction. A file being atomically replaced
    /// cannot itself be the lock target. The owner directory is never renamed
    /// during publication and changing one user cannot block another.
    pub(crate) fn settings_lease(&self, owner: Owner) -> Result<OwnedFd> {
        use std::time::{Duration, Instant};
        let fd = Files::at(&self.base, &self.key, owner, true)?.dir;
        let started = Instant::now();
        let mut backoff = 1;
        loop {
            match fs::flock(&fd, fs::FlockOperation::NonBlockingLockExclusive) {
                Ok(()) => return Ok(fd),
                Err(Errno::AGAIN | Errno::INTR) => {
                    if started.elapsed() >= Duration::from_secs(2) {
                        return Err(Error::Busy);
                    }
                    std::thread::sleep(Duration::from_millis(backoff));
                    backoff = (2 * backoff).min(16);
                }
                Err(other) => return Err(other.into()),
            }
        }
    }
}

#[cfg(feature = "http")]
impl<'a> Files<'a> {
    pub fn settings(base: &Path, key: &'a Key, owner: Owner, create: bool) -> Result<Self> {
        Self::under(base, key, owner, create, &[".tcymc-ai"])
    }
    pub fn load_mcp(&self) -> Result<Vec<u8>> {
        Ok(self
            .load(
                ".mcp-settings",
                &format!("mcp:{}", self.owner.0),
                512 * 1024,
            )?
            .1)
    }
    pub fn save_mcp<G>(&self, plain: Vec<u8>, validate: impl FnOnce() -> Result<G>) -> Result<()> {
        self.save(
            ".mcp-settings",
            &format!("mcp:{}", self.owner.0),
            plain,
            512 * 1024 - OVERHEAD,
            validate,
        )
    }
    pub fn load_settings(&self) -> Result<Vec<u8>> {
        let uid = self.owner.0.to_string();
        Ok(self.load(&format!("{uid}.enc"), &uid, 24 * 1024 * 1024)?.1)
    }
    pub fn save_settings<G>(
        &self,
        plain: Vec<u8>,
        validate: impl FnOnce() -> Result<G>,
    ) -> Result<()> {
        let uid = self.owner.0.to_string();
        self.save(
            &format!("{uid}.enc"),
            &uid,
            plain,
            24 * 1024 * 1024,
            validate,
        )
    }
}

#[test]
fn replacing_a_snapshot_is_retryable_but_hardlinks_are_unsafe() {
    let lab = tempfile::tempdir().unwrap();
    let path = lab.path().join("record");
    let fd = File::create(&path).unwrap();
    assert!(Stamp::for_file(&fd).is_ok());
    let pending = lab.path().join("next");
    let fresh = File::create(&pending).unwrap();
    std::fs::rename(pending, &path).unwrap();
    assert!(matches!(Stamp::for_file(&fd), Err(Error::Changed)));
    std::fs::hard_link(path, lab.path().join("link")).unwrap();
    assert!(matches!(Stamp::for_file(&fresh), Err(Error::UnsafePath)));
}
