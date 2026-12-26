//! Numeric local-drive files and authenticated legacy chat blobs. A newly
//! allocated drive path may never replace another upload, even on restore.
use super::{AtFlags, DIR_FLAGS, FILE_FLAGS, File, Files, Mode, OFlags, OwnedFd, Path, Stamp, fs};
use crate::{Error, Result};
use std::io::{Read, Write};

pub(crate) const MAX_BYTES: usize = 32 * 1024 * 1024;

pub(crate) struct PendingUpload {
    base: OwnedFd,
    name: String,
    published: bool,
}

impl PendingUpload {
    pub fn stage(path: &Path, id: i64, bytes: &[u8]) -> Result<Self> {
        if id <= 0 || !(1..=MAX_BYTES).contains(&bytes.len()) {
            return Err(Error::InvalidAttachment);
        }
        let base = fs::open(path, DIR_FLAGS, Mode::empty())?;
        let name = id.to_string();
        let mut file = File::from(fs::openat(
            &base,
            name.as_str(),
            OFlags::WRONLY | OFlags::CREATE | OFlags::EXCL | FILE_FLAGS,
            Mode::RUSR | Mode::WUSR,
        )?);
        let pending = Self {
            base,
            name,
            published: false,
        };
        file.write_all(bytes)?;
        file.sync_all()?;
        fs::fsync(&pending.base)?;
        Ok(pending)
    }
    // A commit error does not prove rollback. From the moment commit is sent,
    // a conservative extra blob is safer than a missing file.
    pub fn keep(&mut self) {
        self.published = true;
    }
}

impl Drop for PendingUpload {
    fn drop(&mut self) {
        if !self.published {
            let _ = fs::unlinkat(&self.base, self.name.as_str(), AtFlags::empty());
            let _ = fs::fsync(&self.base);
        }
    }
}

pub(crate) fn read_drive(path: &Path, id: i64, size: i64) -> Result<Vec<u8>> {
    if id <= 0 || !(1..=MAX_BYTES as i64).contains(&size) {
        return Err(Error::Missing);
    }
    let base = fs::open(path, DIR_FLAGS, Mode::empty())?;
    let mut file = File::from(fs::openat(
        &base,
        id.to_string(),
        OFlags::RDONLY | FILE_FLAGS,
        Mode::empty(),
    )?);
    let stamp = Stamp::for_file(&file)?;
    if stamp.size != size as u64 {
        return Err(Error::Missing);
    }
    let mut bytes = vec![0; size as usize];
    file.read_exact(&mut bytes)?;
    if stamp != Stamp::for_file(&file)? {
        return Err(Error::Changed);
    }
    Ok(bytes)
}

impl Files<'_> {
    pub fn legacy(&self, hash: &str) -> Result<Vec<u8>> {
        let nested = Files {
            dir: self.attachment_dir(hash)?,
            key: self.key,
            owner: self.owner,
        };
        let aad = format!("attachment:{}:{hash}", self.owner.0);
        Ok(nested.load(&format!("{hash}.enc"), &aad, MAX_BYTES)?.1)
    }
    #[cfg(test)]
    pub(crate) fn put_legacy_fixture(&self, hash: &str, bytes: &[u8]) -> Result<()> {
        let nested = Files {
            dir: self.attachment_dir(hash)?,
            key: self.key,
            owner: self.owner,
        };
        let aad = format!("attachment:{}:{hash}", self.owner.0);
        nested.save(
            &format!("{hash}.enc"),
            &aad,
            bytes.to_owned(),
            MAX_BYTES,
            || Ok(()),
        )
    }
}
