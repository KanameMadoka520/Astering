//! No recursive deletion of caller-provided paths. Only generated components
//! relative to the data root, no symlinks, hardlinks or mount-point traversal.
use super::*;
use crate::index::Cancellation;
use rustix::fs::FileType;
use std::ffi::CStr;

fn child(dir: &OwnedFd, name: &CStr) -> Result<Option<OwnedFd>> {
    let fd = match fs::openat(dir, name, DIR_FLAGS, Mode::empty()) {
        Ok(fd) => fd,
        Err(Errno::NOENT) => return Ok(None),
        Err(e) => return Err(e.into()),
    };
    if fs::fstat(&fd)?.st_dev != fs::fstat(dir)?.st_dev {
        return Err(Error::UnsafePath);
    }
    Ok(Some(fd))
}

fn one(dir: &OwnedFd, name: &CStr) -> Result<()> {
    match fs::statat(dir, name, AtFlags::SYMLINK_NOFOLLOW) {
        Ok(st)
            if FileType::from_raw_mode(st.st_mode) == FileType::RegularFile && st.st_nlink == 1 =>
        {
            fs::unlinkat(dir, name, AtFlags::empty())?;
            Ok(())
        }
        Err(Errno::NOENT) => Ok(()),
        _ => Err(Error::UnsafePath),
    }
}

fn subtree(
    dir: &OwnedFd,
    name: &CStr,
    level: u8,
    limit: &mut usize,
    cancel: &Cancellation,
) -> Result<()> {
    let Some(sub) = child(dir, name)? else {
        return Ok(());
    };
    for entry in Dir::read_from(&sub)? {
        cancel.check()?;
        let entry = entry?;
        let leaf = entry.file_name();
        if matches!(leaf.to_bytes(), b"." | b"..") {
            continue;
        }
        *limit = limit.checked_sub(1).ok_or(Error::Limit)?;
        if entry.file_type() == FileType::Directory && level > 0 {
            subtree(&sub, leaf, level - 1, limit, cancel)?;
        } else {
            one(&sub, leaf)?;
        }
    }
    fs::fsync(&sub)?;
    fs::unlinkat(dir, name, AtFlags::REMOVEDIR)?;
    fs::fsync(dir)?;
    Ok(())
}

pub(crate) fn account(root: &Path, owner: Owner, cancel: &Cancellation) -> Result<()> {
    let base = fs::open(root, DIR_FLAGS, Mode::empty())?;
    let uid = std::ffi::CString::new(owner.0.to_string()).map_err(|_| Error::Config)?;
    let name = std::ffi::CString::new(format!("{}.enc", owner.0)).map_err(|_| Error::Config)?;
    let mut limit = 100_000usize;
    for (folder, prefix) in [(c".tcymc-ai", "settings"), (c".tcymc-bark", "push")] {
        let Some(dir) = child(&base, folder)? else {
            continue;
        };
        if prefix == "settings" {
            for sub in [c"conversations", c"attachments"] {
                if let Some(parent) = child(&dir, sub)? {
                    subtree(&parent, &uid, 4, &mut limit, cancel)?;
                }
            }
        }
        let temp = format!(".{prefix}-{}-", owner.0);
        one(&dir, &name)?;
        for entry in Dir::read_from(&dir)? {
            cancel.check()?;
            let entry = entry?;
            let leaf = entry.file_name();
            if leaf.to_bytes().starts_with(temp.as_bytes()) {
                limit = limit.checked_sub(1).ok_or(Error::Limit)?;
                one(&dir, leaf)?;
            }
        }
        fs::fsync(&dir)?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{fs, os::unix::fs::symlink, sync::Arc};
    #[test]
    fn exact_owner_only_and_retry_after_invalid_entry() {
        let folder = tempfile::tempdir().unwrap();
        let base = folder.path();
        let ai = base.join(".tcymc-ai");
        let bark = base.join(".tcymc-bark");
        let good = ai.join("conversations/71");
        let gone = ai.join("conversations/7");
        fs::create_dir_all(&good).unwrap();
        fs::create_dir_all(&gone).unwrap();
        fs::create_dir(&bark).unwrap();
        for path in [
            ai.join("7.enc"),
            ai.join("71.enc"),
            bark.join("7.enc"),
            ai.join(".settings-7-abc"),
            ai.join(".settings-71-abc"),
            bark.join(".push-7-temp"),
            good.join("message.enc"),
            gone.join("mine.enc"),
        ] {
            fs::write(path, b"x").unwrap();
        }
        let owner = Owner::new(7).unwrap();
        let cancel = Cancellation(Arc::default());
        symlink(&good, gone.join("unsafe")).unwrap();
        assert_eq!(account(base, owner, &cancel), Err(Error::UnsafePath));
        assert!(good.join("message.enc").exists());
        fs::remove_file(gone.join("unsafe")).unwrap();
        account(base, owner, &cancel).unwrap();
        account(base, owner, &cancel).unwrap();
        assert!(!gone.exists() && !ai.join("7.enc").exists());
        assert!(!ai.join(".settings-7-abc").exists() && !bark.join(".push-7-temp").exists());
        assert!(!bark.join("7.enc").exists());
        assert!(
            ai.join("71.enc").exists()
                && ai.join(".settings-71-abc").exists()
                && good.join("message.enc").exists()
        );
    }
}
