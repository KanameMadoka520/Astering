//! Wire-compatible .81 SMTP file. Readers reopen the atomic record so a
//! second worker never uses a stale policy to activate unconfirmed accounts.
use super::mail::{
    Message::{self, Unavailable},
    Runtime, Update,
};
use ring::{
    aead::{AES_256_GCM, Aad, LessSafeKey, Nonce, UnboundKey},
    rand::{SecureRandom, SystemRandom},
};
use rustix::{
    fd::OwnedFd,
    fs::{self, AtFlags, FlockOperation, Mode, OFlags},
    io::Errno,
};
use sha2::{Digest, Sha256};
use std::{
    fs::File,
    io::{Read, Write},
    os::unix::fs::MetadataExt,
    path::{Path, PathBuf},
    sync::atomic::{AtomicI64, Ordering},
    time::{Duration, Instant},
};
use uuid::Uuid;
use zeroize::Zeroizing;

const NAME: &str = ".tcymc-smtp.enc";
const LIMIT: u64 = 64 * 1024;
const FLAGS: OFlags = OFlags::CLOEXEC
    .union(OFlags::NOFOLLOW)
    .union(OFlags::NONBLOCK);
const PRIVATE: Mode = Mode::RUSR.union(Mode::WUSR);

pub(super) struct Store {
    path: PathBuf,
    key: LessSafeKey,
    initial: Runtime,
    seen: AtomicI64,
}
impl Store {
    pub fn new(path: &Path, secret: &str, initial: Runtime) -> Result<Self, &'static str> {
        let key = Zeroizing::new(<[u8; 32]>::from(
            Sha256::new()
                .chain_update(b"tcymc-smtp-v1:")
                .chain_update(secret)
                .finalize(),
        ));
        let store = Self {
            path: path.to_path_buf(),
            key: LessSafeKey::new(
                UnboundKey::new(&AES_256_GCM, &key[..]).map_err(|_| "Invalid mail settings key")?,
            ),
            initial,
            seen: AtomicI64::new(0),
        };
        store
            .read()
            .map_err(|_| "Cannot verify encrypted mail settings")?;
        Ok(store)
    }

    fn directory(&self) -> Result<OwnedFd, Message> {
        fs::open(
            &self.path,
            FLAGS | OFlags::RDONLY | OFlags::DIRECTORY,
            Mode::empty(),
        )
        .map_err(|_| Unavailable)
    }
    pub fn read(&self) -> Result<Runtime, Message> {
        self.current(&self.directory()?)
    }
    fn current(&self, root: &OwnedFd) -> Result<Runtime, Message> {
        let file = match fs::openat(root, NAME, FLAGS | OFlags::RDONLY, Mode::empty()) {
            Ok(fd) => File::from(fd),
            Err(Errno::NOENT) if self.seen.load(Ordering::Acquire) == 0 => {
                return Ok(self.initial.clone());
            }
            Err(_) => return Err(Unavailable),
        };
        let metadata = file.metadata().map_err(|_| Unavailable)?;
        if !metadata.is_file() || metadata.nlink() != 1 || !(28..=LIMIT).contains(&metadata.len()) {
            return Err(Unavailable);
        }
        let mut bytes = Zeroizing::new(Vec::new());
        file.take(LIMIT + 1)
            .read_to_end(&mut bytes)
            .map_err(|_| Unavailable)?;
        if bytes.len() as u64 != metadata.len() {
            return Err(Unavailable);
        }
        let (prefix, data) = bytes.split_at_mut(12);
        let nonce = Nonce::try_assume_unique_for_key(prefix).map_err(|_| Unavailable)?;
        let plain = self
            .key
            .open_in_place(nonce, Aad::empty(), data)
            .map_err(|_| Unavailable)?;
        let current: Runtime = serde_json::from_slice(plain).map_err(|_| Unavailable)?;
        if current.revision < 1
            || self.seen.fetch_max(current.revision, Ordering::AcqRel) > current.revision
        {
            return Err(Unavailable);
        }
        Ok(current)
    }

    pub fn save(&self, update: Update) -> Result<Runtime, Message> {
        let dir = self.directory()?;
        let lock = File::from(
            fs::openat(
                &dir,
                ".smtp.lock",
                FLAGS | OFlags::RDWR | OFlags::CREATE,
                PRIVATE,
            )
            .map_err(|_| Unavailable)?,
        );
        if !lock.metadata().is_ok_and(|m| m.is_file() && m.nlink() == 1) {
            return Err(Unavailable);
        }
        let deadline = Instant::now() + Duration::from_secs(2);
        loop {
            match fs::flock(&lock, FlockOperation::NonBlockingLockExclusive) {
                Ok(()) => break,
                Err(Errno::AGAIN | Errno::INTR) if Instant::now() < deadline => {
                    std::thread::sleep(Duration::from_millis(12))
                }
                Err(_) => return Err(Unavailable),
            }
        }
        let next = update.apply(self.current(&dir)?)?;
        let mut bytes = Zeroizing::new(serde_json::to_vec(&next).map_err(|_| Unavailable)?);
        let mut prefix = [0u8; 12];
        SystemRandom::new()
            .fill(&mut prefix)
            .map_err(|_| Unavailable)?;
        self.key
            .seal_in_place_append_tag(
                Nonce::assume_unique_for_key(prefix),
                Aad::empty(),
                &mut *bytes,
            )
            .map_err(|_| Unavailable)?;
        if (bytes.len() + prefix.len()) as u64 > LIMIT {
            return Err(Unavailable);
        }
        let name = format!(".smtp-{}.tmp", Uuid::new_v4().simple());
        let mut file = File::from(
            fs::openat(
                &dir,
                name.as_str(),
                FLAGS | OFlags::WRONLY | OFlags::CREATE | OFlags::EXCL,
                PRIVATE,
            )
            .map_err(|_| Unavailable)?,
        );
        let result = file
            .write_all(&prefix)
            .and_then(|_| file.write_all(&bytes))
            .and_then(|_| file.sync_all());
        drop(file);
        if result.is_err() || fs::renameat(&dir, name.as_str(), &dir, NAME).is_err() {
            let _ = fs::unlinkat(&dir, name.as_str(), AtFlags::empty());
            return Err(Unavailable);
        }
        self.seen.fetch_max(next.revision, Ordering::AcqRel);
        fs::fsync(&dir).map_err(|_| Unavailable)?;
        Ok(next)
    }
}
