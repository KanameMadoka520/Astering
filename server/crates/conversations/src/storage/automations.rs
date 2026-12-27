//! The account and process leases use the same paths and flock semantics as .81.
use super::*;
const LIMIT: usize = 16 * 1024 * 1024;
pub(super) const NAME: &str = ".automations.enc";
pub(super) fn lock(at: &OwnedFd, name: &str, wait: bool) -> Result<OwnedFd> {
    let fd = fs::openat(
        at,
        name,
        OFlags::RDWR | OFlags::CREATE | FILE_FLAGS,
        Mode::RUSR | Mode::WUSR,
    )?;
    let st = fs::fstat(&fd)?;
    if fs::FileType::from_raw_mode(st.st_mode) != fs::FileType::RegularFile || st.st_nlink != 1 {
        return Err(Error::Storage);
    }
    let kind = if wait {
        fs::FlockOperation::LockExclusive
    } else {
        fs::FlockOperation::NonBlockingLockExclusive
    };
    fs::flock(&fd, kind).map_err(|e| {
        if e == Errno::AGAIN {
            Error::Busy
        } else {
            e.into()
        }
    })?;
    Ok(fd)
}
impl Files<'_> {
    pub fn lock_book(&self) -> Result<OwnedFd> {
        lock(&self.dir, ".automations.lock", true)
    }
    pub fn load_book(&self) -> Result<Vec<u8>> {
        Ok(self
            .load(NAME, &format!("automations:{}", self.owner.0), LIMIT)?
            .1)
    }
    pub fn save_book<G>(&self, plain: Vec<u8>, guard: impl FnOnce() -> Result<G>) -> Result<()> {
        self.save(
            NAME,
            &format!("automations:{}", self.owner.0),
            plain,
            LIMIT - OVERHEAD,
            guard,
        )
    }
}
pub(crate) fn lease(root: &Path) -> Result<OwnedFd> {
    let base = fs::open(root, DIR_FLAGS, Mode::empty())?;
    match fs::mkdirat(&base, ".tcymc-ai", Mode::RWXU) {
        Ok(()) => fs::fsync(&base)?,
        Err(Errno::EXIST) => (),
        Err(e) => return Err(e.into()),
    }
    let dir = fs::openat(&base, ".tcymc-ai", DIR_FLAGS, Mode::empty())?;
    lock(&dir, ".automation-scheduler.lock", false)
}

pub(crate) fn books(root: &Path) -> Result<Vec<(i64, Stamp)>> {
    let base = fs::open(root, DIR_FLAGS, Mode::empty())?;
    let ai = fs::openat(base, ".tcymc-ai", DIR_FLAGS, Mode::empty())?;
    let parent = match fs::openat(ai, "conversations", DIR_FLAGS, Mode::empty()) {
        Err(Errno::NOENT) => return Ok(vec![]),
        result => result?,
    };
    let mut records = vec![];
    for entry in Dir::read_from(&parent)? {
        let entry = entry?;
        let Some(name) = entry.file_name().to_str().ok() else {
            continue;
        };
        let Ok(uid) = name.parse::<i64>() else {
            continue;
        };
        if uid <= 0 || uid.to_string() != name {
            continue;
        }
        let Ok(dir) = fs::openat(&parent, name, DIR_FLAGS, Mode::empty()) else {
            continue;
        };
        let Ok(file) = fs::openat(dir, NAME, OFlags::RDONLY | FILE_FLAGS, Mode::empty()) else {
            continue;
        };
        if let Ok(stamp) = Stamp::for_file(&File::from(file)) {
            records.push((uid, stamp))
        }
    }
    records.sort_unstable_by_key(|r| r.0);
    Ok(records)
}
