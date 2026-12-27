//! Original lengths for display come from the DB. Estimates and confirmed
//! receipts use only measured regular files beneath pinned directory handles.
use super::*;
use rustix::{
    fd::OwnedFd,
    fs::{self, AtFlags, Dir, FileType, Mode},
    io::Errno,
};
use std::collections::{HashMap, HashSet};

#[derive(Default, Clone, Copy)]
pub(super) struct Sizes {
    pub original: i64,
    pub previews: i64,
    pub count: i64,
    pub complete: bool,
}

fn stat(dir: &OwnedFd, name: &str) -> std::result::Result<Option<i64>, Errno> {
    match fs::statat(dir, name, AtFlags::SYMLINK_NOFOLLOW) {
        Ok(st)
            if FileType::from_raw_mode(st.st_mode) == FileType::RegularFile
                && st.st_nlink == 1
                && st.st_size >= 0 =>
        {
            Ok(Some(st.st_size))
        }
        Err(Errno::NOENT) => Ok(None),
        _ => Err(Errno::INVAL),
    }
}
fn preview_dir(base: &OwnedFd) -> std::result::Result<Option<OwnedFd>, Errno> {
    match fs::openat(base, "previews", blob::DIR, Mode::empty()) {
        Ok(d) => Ok(Some(d)),
        Err(Errno::NOENT) => Ok(None),
        Err(e) => Err(e),
    }
}
fn add(out: &mut Sizes, p: &OwnedFd, name: &str) {
    match stat(p, name) {
        Ok(Some(bytes)) => {
            if let Some(sum) = out.previews.checked_add(bytes) {
                out.previews = sum;
                out.count += 1
            } else {
                out.complete = false
            }
        }
        Ok(None) => (),
        Err(_) => out.complete = false,
    }
}
fn one(base: &OwnedFd, id: i64, with_original: bool) -> Sizes {
    let mut m = Sizes {
        complete: true,
        ..Sizes::default()
    };
    if with_original {
        match stat(base, &id.to_string()) {
            Ok(Some(bytes)) => m.original = bytes,
            _ => m.complete = false,
        }
    }
    match preview_dir(base) {
        Ok(Some(p)) => {
            for size in blob::SIZES {
                add(&mut m, &p, &format!("{id}_{size}"));
            }
        }
        Ok(None) => (),
        Err(_) => m.complete = false,
    }
    m
}
pub(super) async fn measure(store: &Store, ids: Vec<i64>) -> Result<Vec<Sizes>> {
    if let Some(remote) = &store.remote {
        use futures_util::{StreamExt, stream};
        return Ok(stream::iter(ids)
            .map(|id| async move {
                match remote.stat(id).await {
                    Ok(Some(size)) => Sizes {
                        original: size,
                        complete: true,
                        ..Sizes::default()
                    },
                    _ => Sizes::default(),
                }
            })
            .buffered(4)
            .collect()
            .await);
    }
    let path = store.root.clone();
    tokio::task::spawn_blocking(move || {
        let base = fs::open(path, blob::DIR, Mode::empty()).map_err(|_| UNAVAILABLE)?;
        Ok(ids.into_iter().map(|id| one(&base, id, true)).collect())
    })
    .await
    .map_err(|_| UNAVAILABLE)?
}

pub(super) struct Scan {
    pub total: Sizes,
    pub sizes: HashMap<i64, Sizes>,
    pub ai: Option<AiUsage>,
}

impl Scan {
    // Do not stat every possible size of every original. For large libraries
    // walk legacy previews once, excluding unowned or non-canonical entries.
    fn large(
        &mut self,
        base: &OwnedFd,
        ids: Vec<i64>,
        until: Instant,
    ) -> std::result::Result<(), Errno> {
        let Some(p) = preview_dir(base)? else {
            return Ok(());
        };
        let owned: HashSet<_> = ids.into_iter().collect();
        for (i, entry) in Dir::read_from(&p)?.enumerate() {
            if i >= 250_000 || Instant::now() >= until {
                return Err(Errno::TIMEDOUT);
            }
            let entry = entry?;
            let Ok(name) = entry.file_name().to_str() else {
                continue;
            };
            let Some((id, size)) = name.split_once('_') else {
                continue;
            };
            let Ok(n) = id.parse::<i64>() else { continue };
            if n > 0 && owned.contains(&n) && blob::SIZES.contains(&size) && n.to_string() == id {
                let v = self.sizes.entry(n).or_insert(Sizes {
                    complete: true,
                    ..Sizes::default()
                });
                add(v, &p, name)
            }
        }
        Ok(())
    }
}

pub(super) async fn scan(store: &Store, ids: Vec<i64>, owner: Option<i64>) -> Result<Scan> {
    let private = store.private_root.clone();
    let path = store.root.clone();
    let permit = store
        .storage
        .scans
        .clone()
        .try_acquire_owned()
        .map_err(|_| UNAVAILABLE)?;
    tokio::task::spawn_blocking(move || {
        let _permit = permit;
        let until = Instant::now() + BUDGET;
        let base = fs::open(&path, blob::DIR, Mode::empty()).map_err(|_| UNAVAILABLE)?;
        let mut out = Scan {
            total: Sizes {
                complete: true,
                ..Sizes::default()
            },
            sizes: HashMap::new(),
            ai: None,
        };
        if ids.len() > 128 {
            out.total.complete = out.large(&base, ids, until).is_ok();
        } else {
            for id in ids {
                out.sizes.insert(id, one(&base, id, false));
            }
        }
        for item in out.sizes.values() {
            out.total.previews = out
                .total
                .previews
                .checked_add(item.previews)
                .ok_or(UNAVAILABLE)?;
            out.total.count += item.count;
            out.total.complete &= item.complete;
        }
        out.ai = owner.map(|uid| AiUsage::personal(&private, uid, until));
        Ok(out)
    })
    .await
    .map_err(|_| UNAVAILABLE)?
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn large_scan_filters_paths_and_other_owners() {
        use std::{fs as io, os::unix::fs::symlink};
        let dir = std::env::temp_dir().join(format!("astering-preview-{}", uuid::Uuid::new_v4()));
        io::create_dir(&dir).unwrap();
        let previews = dir.join("previews");
        io::create_dir(&previews).unwrap();
        for id in ["2_sm", "2_xl", "02_md", "3_sm", "2_other", "2_md_backup"] {
            io::write(previews.join(id), b"data").unwrap();
        }
        symlink(previews.join("3_sm"), previews.join("2_lg")).unwrap();
        let fd = fs::open(
            &dir,
            fs::OFlags::RDONLY | fs::OFlags::DIRECTORY,
            Mode::empty(),
        )
        .unwrap();
        let mut scan = Scan {
            total: Sizes::default(),
            sizes: HashMap::new(),
            ai: None,
        };
        scan.large(&fd, vec![2], Instant::now() + BUDGET).unwrap();
        assert_eq!(scan.sizes.len(), 1);
        assert_eq!((scan.sizes[&2].previews, scan.sizes[&2].count), (8, 2));
        assert!(!scan.sizes[&2].complete);
        io::remove_dir_all(dir).unwrap();
    }
}
