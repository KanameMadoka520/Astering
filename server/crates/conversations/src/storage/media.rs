//! Numeric drive originals and authenticated legacy chat blobs. A newly
//! allocated drive path may never replace another upload, even on restore.
use super::{AtFlags, DIR_FLAGS, FILE_FLAGS, File, Files, Mode, OFlags, OwnedFd, Stamp, fs};
use crate::{Directory, Error, Inner, Result};
use std::io::{Read, Write};

pub(crate) const MAX_BYTES: usize = 32 * 1024 * 1024;

/// Numeric originals alone use the configured drive. The directory's private
/// records, indexes and legacy encrypted files never leave the account root.
/// These calls run on the directory's bounded blocking workers.
pub trait DriveStorage: Send + Sync {
    fn read(&self, id: i64, size: i64) -> Result<Vec<u8>>;
    fn stage(&self, id: i64, bytes: &[u8]) -> Result<Box<dyn PendingDriveUpload>>;
}

/// Dropping before keep must only undo the object created by this request.
pub trait PendingDriveUpload: Send {
    fn keep(&mut self);
}

impl Directory {
    pub fn drive_storage(&mut self, driver: impl DriveStorage + 'static) -> Result<()> {
        let inner = std::sync::Arc::get_mut(&mut self.0).ok_or(Error::Config)?;
        inner.drive = Some(Box::new(driver));
        Ok(())
    }
}

pub(crate) type PendingUpload = Box<dyn PendingDriveUpload>;

struct LocalUpload {
    base: OwnedFd,
    name: String,
    published: bool,
}

impl Inner {
    pub(crate) fn stage_drive(&self, id: i64, bytes: &[u8]) -> Result<PendingUpload> {
        if id <= 0 || !(1..=MAX_BYTES).contains(&bytes.len()) {
            return Err(Error::InvalidAttachment);
        }
        if let Some(storage) = &self.drive {
            return storage.stage(id, bytes);
        }
        let base = fs::open(&self.base, DIR_FLAGS, Mode::empty())?;
        let name = id.to_string();
        let mut file = File::from(fs::openat(
            &base,
            name.as_str(),
            OFlags::WRONLY | OFlags::CREATE | OFlags::EXCL | FILE_FLAGS,
            Mode::RUSR | Mode::WUSR,
        )?);
        let pending = LocalUpload {
            base,
            name,
            published: false,
        };
        file.write_all(bytes)?;
        file.sync_all()?;
        fs::fsync(&pending.base)?;
        Ok(Box::new(pending))
    }
}

impl PendingDriveUpload for LocalUpload {
    // A commit error does not prove rollback. From the moment commit is sent,
    // a conservative extra blob is safer than a missing file.
    fn keep(&mut self) {
        self.published = true;
    }
}

impl Drop for LocalUpload {
    fn drop(&mut self) {
        if !self.published {
            let _ = fs::unlinkat(&self.base, self.name.as_str(), AtFlags::empty());
            let _ = fs::fsync(&self.base);
        }
    }
}

impl Inner {
    pub(crate) fn read_drive(&self, id: i64, size: i64) -> Result<Vec<u8>> {
        if id <= 0 || !(1..=MAX_BYTES as i64).contains(&size) {
            return Err(Error::Missing);
        }
        if let Some(storage) = &self.drive {
            let bytes = storage.read(id, size)?;
            if bytes.len() as i64 != size {
                return Err(Error::Storage);
            }
            return Ok(bytes);
        }
        let base = fs::open(&self.base, DIR_FLAGS, Mode::empty())?;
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
