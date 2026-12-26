//! Offline local file transfer. Both roots must be quiescent and owned by
//! the operator. Names, digests and file contents stay out of progress logs.
use crate::{Issue, Result};
use futures_util::TryStreamExt;
use rustix::fs::{Mode, OFlags, open};
use sha2::{Digest, Sha256};
use sqlx::PgConnection;
use std::fs::{self, File};
use std::io::{self, Read, Write};
use std::os::unix::fs::{DirBuilderExt, MetadataExt};
use std::path::{Path, PathBuf};
use tempfile::NamedTempFile;

const MARKER: &[u8] = b"astering-private-transfer-v1\n";

impl From<io::Error> for Issue {
    fn from(e: io::Error) -> Self {
        if e.kind() == io::ErrorKind::StorageFull {
            Issue("storage full; retry with space available")
        } else {
            Issue("local file access failed")
        }
    }
}

fn file(path: &Path) -> Result<File> {
    let f = File::from(
        open(
            path,
            OFlags::RDONLY | OFlags::NOFOLLOW | OFlags::NONBLOCK | OFlags::CLOEXEC,
            Mode::empty(),
        )
        .map_err(|_| Issue("unable to open regular file"))?,
    );
    if !f.metadata()?.is_file() {
        return Err(Issue("expected regular file"));
    }
    Ok(f)
}

fn digest(mut f: File, mut output: Option<&mut File>) -> Result<(u64, [u8; 32])> {
    let before = f.metadata()?;
    let mut sha = Sha256::new();
    let mut buf = vec![0u8; 128 * 1024];
    let mut n = 0u64;
    loop {
        let size = f.read(&mut buf)?;
        if size == 0 {
            break;
        }
        if let Some(ref mut dest) = output {
            dest.write_all(&buf[..size])?
        }
        sha.update(&buf[..size]);
        n += size as u64;
    }
    let after = f.metadata()?;
    if before.len() != n || after.len() != n || before.modified()? != after.modified()? {
        return Err(Issue("file changed while reading"));
    }
    Ok((n, sha.finalize().into()))
}

fn mkdir(path: &Path) -> Result<()> {
    fs::DirBuilder::new().mode(0o700).create(path)?;
    File::open(path.parent().ok_or(Issue("invalid stage path"))?)?.sync_all()?;
    Ok(())
}

pub struct Trees {
    source: PathBuf,
    stage: PathBuf,
}
impl Trees {
    pub fn from_env() -> Result<Self> {
        let path = |key| {
            std::env::var_os(key).map(PathBuf::from).ok_or(Issue(
                "TRANSFER_SOURCE_FILES and TRANSFER_STAGE are required",
            ))
        };
        Self::new(path("TRANSFER_SOURCE_FILES")?, path("TRANSFER_STAGE")?)
    }
    fn new(source: PathBuf, stage: PathBuf) -> Result<Self> {
        if !source.is_absolute()
            || !stage.is_absolute()
            || source.parent().is_none()
            || stage.parent().is_none()
            || source.canonicalize()? != source
            || !source.is_dir()
            || stage.parent().unwrap().canonicalize()? != stage.parent().unwrap()
            || stage.starts_with(&source)
            || source.starts_with(&stage)
            || stage.file_name().is_none()
        {
            return Err(Issue("require disjoint absolute local roots without links"));
        }
        Ok(Self { source, stage })
    }

    pub fn inspect(&self, write: bool) -> Result<PathBuf> {
        let marker = self.stage.join("format");
        let files = self.stage.join("files");
        if !self.stage.try_exists()? && write {
            mkdir(&self.stage)?;
            let mut handle = File::create_new(&marker)?;
            handle.write_all(MARKER)?;
            handle.sync_all()?;
            File::open(&self.stage)?.sync_all()?;
        }
        let info = fs::symlink_metadata(&self.stage)?;
        let mut bytes = Vec::new();
        if !info.is_dir() || info.mode() & 0o077 != 0 {
            return Err(Issue("require a private staging directory"));
        }
        file(&marker)?.take(100).read_to_end(&mut bytes)?;
        if bytes != MARKER {
            return Err(Issue("unrecognized transfer directory"));
        }
        let mut progress = Progress::default();
        progress.walk(&self.source, &files, &self.stage, write, 0)?;
        println!(
            "verified {} files, {} bytes, {} resumed",
            progress.files, progress.bytes, progress.resumed
        );
        Ok(files)
    }
}

#[derive(Default)]
struct Progress {
    files: u64,
    bytes: u64,
    resumed: u64,
}
impl Progress {
    fn walk(
        &mut self,
        src: &Path,
        dst: &Path,
        stage: &Path,
        write: bool,
        depth: u16,
    ) -> Result<()> {
        if depth > 64 {
            return Err(Issue("directory depth exceeds limit"));
        }
        if !dst.try_exists()? && write {
            mkdir(dst)?
        }
        if !fs::symlink_metadata(dst)?.is_dir() {
            return Err(Issue("unexpected output object"));
        }
        let mut count = 0usize;
        for entry in fs::read_dir(src)? {
            let entry = entry?;
            let ty = entry.file_type()?;
            let d = dst.join(entry.file_name());
            if ty.is_dir() {
                self.walk(&entry.path(), &d, stage, write, depth + 1)?;
            } else if ty.is_file() {
                let original = file(&entry.path())?;
                let expected = if !d.try_exists()? && write {
                    let mut temp = NamedTempFile::new_in(stage)?;
                    let expected = digest(original, Some(temp.as_file_mut()))?;
                    temp.as_file_mut().sync_all()?;
                    temp.persist_noclobber(&d).map_err(|e| e.error)?;
                    File::open(dst)?.sync_all()?;
                    expected
                } else {
                    self.resumed += 1;
                    digest(original, None)?
                };
                let saved = file(&d)?;
                if saved.metadata()?.nlink() != 1 || expected != digest(saved, None)? {
                    return Err(Issue("file content mismatch or output has extra links"));
                }
                self.files += 1;
                self.bytes += expected.0;
            } else {
                return Err(Issue("symbolic links and special files cannot be staged"));
            }
            count += 1;
        }
        if fs::read_dir(dst)?.try_fold(0usize, |n, entry| entry.map(|_| n + 1))? != count {
            return Err(Issue("unexpected files in destination"));
        }
        Ok(())
    }
}

pub async fn verify_records(db: &mut PgConnection, files: &Path) -> Result<()> {
    let mut rows =
        sqlx::query_as::<_, (i64, i64)>("SELECT id,size FROM public.files").fetch(&mut *db);
    while let Some((id, size)) = rows.try_next().await? {
        if id <= 0
            || size < 0
            || file(&files.join(id.to_string()))?.metadata()?.len() != size as u64
        {
            return Err(Issue("file missing or different length from database"));
        }
    }
    drop(rows);
    let broken:bool=sqlx::query_scalar(
      "SELECT EXISTS(SELECT FROM task_attachments a LEFT JOIN files f ON f.id=a.file_id WHERE f.id IS NULL)
       OR EXISTS(SELECT FROM drive_files d LEFT JOIN files f ON f.id=d.file_id WHERE f.id IS NULL)"
    ).fetch_one(db).await?;
    if broken {
        return Err(Issue("attachment or drive entry has no original"));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::fs::symlink;
    #[test]
    fn private_restarts_and_damaged_targets() {
        let dir = tempfile::tempdir().unwrap();
        let source = dir.path().join("input");
        mkdir(&source).unwrap();
        let dest = dir.path().join("output");
        let trees = Trees::new(source.clone(), dest.clone()).unwrap();
        assert!(Trees::new(source.clone(), source.join("child")).is_err());
        fs::write(source.join("1"), "opaque").unwrap();
        let files = trees.inspect(true).unwrap();
        fs::write(source.join("2"), "new").unwrap();
        assert!(trees.inspect(false).is_err());
        trees.inspect(true).unwrap();
        trees.inspect(false).unwrap();
        fs::write(files.join("1"), "broken").unwrap();
        assert!(trees.inspect(true).is_err());
        assert_eq!(fs::read(files.join("1")).unwrap(), b"broken");
        fs::remove_file(files.join("1")).unwrap();
        symlink(source.join("1"), files.join("1")).unwrap();
        assert!(trees.inspect(true).is_err());
        fs::remove_file(files.join("1")).unwrap();
        symlink(source.join("2"), source.join("3")).unwrap();
        assert!(trees.inspect(true).is_err());
    }
}
