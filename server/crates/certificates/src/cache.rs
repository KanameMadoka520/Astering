//! Private, atomic ACME storage, separate from the .81 autocert cache.
//! A rollback can keep using its own original files, unchanged.
use super::{Policy, Result};
use rustix::fs::OFlags;
use std::fs::{self, File, OpenOptions};
use std::io::{Read, Write};
use std::os::unix::fs::{DirBuilderExt, MetadataExt, OpenOptionsExt};
use std::path::{Path, PathBuf};
use zeroize::Zeroizing;

const PRIVATE: &str =
    "Provide a private local AutoTLS directory and regular credential files owned by the service.";
const LIMIT: u64 = 128 * 1024;
pub struct Cache {
    path: PathBuf,
    _lease: File,
}
fn directory(path: &Path) -> Result<()> {
    match fs::DirBuilder::new().mode(0o700).create(path) {
        Ok(()) => {}
        Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => {}
        _ => return Err(PRIVATE),
    }
    let metadata = fs::symlink_metadata(path).map_err(|_| PRIVATE)?;
    if !metadata.is_dir()
        || metadata.mode() & 0o077 != 0
        || metadata.uid() != rustix::process::geteuid().as_raw()
    {
        return Err(PRIVATE);
    }
    Ok(())
}
impl Cache {
    pub fn open(policy: &Policy) -> Result<Self> {
        let root = &policy.files;
        let base = fs::symlink_metadata(root).map_err(|_| PRIVATE)?;
        if !base.is_dir()
            || base.mode() & 0o022 != 0
            || !root.is_absolute()
            || fs::canonicalize(root).map_err(|_| PRIVATE)? != *root
        {
            return Err(PRIVATE);
        }
        let old = root.join(".certs");
        directory(&old)?;
        let current = old.join("astering-v3");
        directory(&current)?;
        let path = current.join(&policy.domain);
        directory(&path)?;
        let lease = File::open(&path).map_err(|_| PRIVATE)?;
        lease
            .try_lock()
            .map_err(|_| "AutoTLS storage is locked or unavailable.")?;
        Ok(Self {
            path,
            _lease: lease,
        })
    }
    pub fn read(&self, name: &str) -> Result<Option<Zeroizing<Vec<u8>>>> {
        Self::read_path(&self.path.join(name))
    }
    pub fn legacy(&self, name: &str) -> Result<Option<Zeroizing<Vec<u8>>>> {
        Self::read_path(
            &self
                .path
                .parent()
                .and_then(Path::parent)
                .ok_or(PRIVATE)?
                .join(name),
        )
    }
    fn read_path(path: &Path) -> Result<Option<Zeroizing<Vec<u8>>>> {
        let f = match OpenOptions::new()
            .read(true)
            .custom_flags((OFlags::NOFOLLOW | OFlags::NONBLOCK).bits() as i32)
            .open(path)
        {
            Ok(f) => f,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
            Err(_) => return Err(PRIVATE),
        };
        let m = f.metadata().map_err(|_| PRIVATE)?;
        if !m.is_file()
            || m.nlink() != 1
            || m.mode() & 0o077 != 0
            || m.uid() != rustix::process::geteuid().as_raw()
            || m.len() > LIMIT
        {
            return Err(PRIVATE);
        }
        let mut bytes = Zeroizing::new(Vec::new());
        f.take(LIMIT + 1)
            .read_to_end(&mut bytes)
            .map_err(|_| PRIVATE)?;
        if bytes.len() as u64 > LIMIT {
            return Err(PRIVATE);
        }
        Ok(Some(bytes))
    }
    pub fn store(&self, name: &str, bytes: &[u8]) -> Result<()> {
        if bytes.is_empty() || bytes.len() as u64 > LIMIT {
            return Err(PRIVATE);
        }
        let mut tmp = tempfile::NamedTempFile::new_in(&self.path).map_err(|_| PRIVATE)?;
        tmp.write_all(bytes).map_err(|_| PRIVATE)?;
        tmp.as_file().sync_all().map_err(|_| PRIVATE)?;
        tmp.persist(self.path.join(name)).map_err(|_| PRIVATE)?;
        self._lease.sync_all().map_err(|_| PRIVATE)
    }
}
