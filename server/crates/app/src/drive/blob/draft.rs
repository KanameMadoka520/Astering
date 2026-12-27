//! An incomplete export must disappear even if the worker is killed. Keep
//! its inode open without a name until a complete ZIP has been produced.
use super::{DIR, FLAGS, Pending, STORAGE, Store};
use rustix::{
    fd::OwnedFd,
    fs::{self, AtFlags, Mode, OFlags},
    io::Errno,
};
use std::{
    fs::File,
    io::{self, Seek},
    path::Path,
};

const PRIVATE: Mode = Mode::RUSR.union(Mode::WUSR);
const EXCLUSIVE: OFlags = FLAGS.union(OFlags::CREATE).union(OFlags::EXCL);

pub(in crate::drive) struct Draft {
    dir: OwnedFd,
    file: File,
    linkable: bool,
}

impl Draft {
    pub(in crate::drive) fn new(root: &Path) -> io::Result<Self> {
        let dir = fs::open(root, DIR, Mode::empty())?;
        #[cfg(target_os = "linux")]
        match fs::openat(&dir, ".", FLAGS | OFlags::RDWR | OFlags::TMPFILE, PRIVATE) {
            Ok(fd) => {
                return Ok(Self {
                    dir,
                    file: fd.into(),
                    linkable: true,
                });
            }
            Err(Errno::OPNOTSUPP | Errno::ISDIR | Errno::INVAL | Errno::NOENT) => {}
            Err(e) => return Err(e.into()),
        }
        Self::unlinked(dir)
    }

    fn unlinked(dir: OwnedFd) -> io::Result<Self> {
        // On filesystems without O_TMPFILE, remove our own exclusive name
        // before writing a single byte. Never enumerate or sweep the folder.
        let name = format!(".export-{}.tmp", uuid::Uuid::new_v4());
        let fd = fs::openat(&dir, &name, EXCLUSIVE | OFlags::RDWR, PRIVATE)?;
        fs::unlinkat(&dir, &name, AtFlags::empty())?;
        Ok(Self {
            dir,
            file: fd.into(),
            linkable: false,
        })
    }

    pub(in crate::drive) fn writer(&mut self) -> &mut File {
        &mut self.file
    }

    fn link(&self, id: i64) -> io::Result<bool> {
        #[cfg(target_os = "linux")]
        if self.linkable {
            use std::os::fd::AsRawFd;
            // An owned descriptor under /proc works without CAP_DAC_READ_SEARCH.
            let source = format!("/proc/self/fd/{}", self.file.as_raw_fd());
            match fs::linkat(
                fs::CWD,
                source,
                &self.dir,
                id.to_string(),
                AtFlags::SYMLINK_FOLLOW,
            ) {
                Ok(()) => return Ok(true),
                // A restricted or absent procfs can still use the copy path.
                Err(
                    Errno::NOENT | Errno::XDEV | Errno::PERM | Errno::ACCESS | Errno::OPNOTSUPP,
                ) => {}
                Err(e) => return Err(e.into()),
            }
        }
        Ok(false)
    }

    fn attach(mut self, id: i64, staging: bool) -> io::Result<(Pending, Option<File>, u64)> {
        if id <= 0 {
            return Err(io::ErrorKind::InvalidInput.into());
        }
        let size = self.file.metadata()?.len();
        let (file, copy) = if self.link(id)? {
            (self.file, None)
        } else {
            self.file.rewind()?;
            let fd = fs::openat(
                &self.dir,
                id.to_string(),
                EXCLUSIVE | OFlags::WRONLY,
                PRIVATE,
            )?;
            (fd.into(), Some(self.file))
        };
        // Both operations acquire the destination exclusively. Install the
        // ordinary rollback guard before any fallible operation or await.
        let pending = Pending {
            dir: self.dir,
            id,
            keep: false,
            staging,
            uploaded: None,
            file: tokio::fs::File::from_std(file),
        };
        Ok((pending, copy, size))
    }

    pub(in crate::drive) async fn finish(
        self,
        store: &Store,
        id: i64,
    ) -> crate::Result<(Pending, i64)> {
        self.materialize(id, store.remote.is_some()).await
    }

    async fn materialize(self, id: i64, staging: bool) -> crate::Result<(Pending, i64)> {
        let (mut pending, source, size) =
            tokio::task::spawn_blocking(move || self.attach(id, staging))
                .await
                .map_err(|_| STORAGE)?
                .map_err(|_| STORAGE)?;
        if let Some(source) = source {
            let mut input = tokio::fs::File::from_std(source);
            if tokio::io::copy(&mut input, &mut pending.file)
                .await
                .map_err(|_| STORAGE)?
                != size
            {
                return Err(STORAGE);
            }
        }
        pending.sync().await?;
        Ok((pending, i64::try_from(size).map_err(|_| super::LARGE)?))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{io::Write, os::unix::fs::PermissionsExt};

    #[tokio::test]
    async fn anonymous_and_fallback_publication_are_exclusive_and_reversible() {
        for fallback in [false, true] {
            let folder = tempfile::tempdir().unwrap();
            let root = folder.path();
            let draft = || {
                if fallback {
                    Draft::unlinked(fs::open(root, DIR, Mode::empty()).unwrap()).unwrap()
                } else {
                    Draft::new(root).unwrap()
                }
            };
            let mut first = draft();
            first.writer().write_all(b"private").unwrap();
            assert!(root.read_dir().unwrap().next().is_none());
            let (pending, n) = first.materialize(43, false).await.unwrap();
            assert_eq!(n, 7);
            let name = root.join("43");
            assert_eq!(std::fs::read(&name).unwrap(), b"private");
            assert_eq!(name.metadata().unwrap().permissions().mode() & 0o077, 0);
            assert!(draft().materialize(43, false).await.is_err());
            assert_eq!(std::fs::read(&name).unwrap(), b"private");
            drop(pending);
            assert!(!name.exists());
        }
    }

    #[tokio::test]
    async fn never_follows_an_existing_export_link() {
        let folder = tempfile::tempdir().unwrap();
        let root = folder.path();
        let target = root.join("unrelated");
        std::fs::write(&target, b"preserve").unwrap();
        std::os::unix::fs::symlink(&target, root.join("17")).unwrap();
        assert!(
            Draft::new(root)
                .unwrap()
                .materialize(17, false)
                .await
                .is_err()
        );
        assert_eq!(std::fs::read(target).unwrap(), b"preserve");
        assert!(root.join("17").is_symlink());
    }
}
