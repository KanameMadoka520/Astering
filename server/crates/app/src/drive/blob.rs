//! Local .81 storage: immutable numeric originals, no user-controlled paths.
//! Numeric file descriptors allow authorization to finish before body I/O.
use super::*;
use axum::{
    body::Body,
    http::{HeaderValue, header},
    response::IntoResponse,
};
use percent_encoding::{NON_ALPHANUMERIC, utf8_percent_encode};
use rustix::{
    fd::OwnedFd,
    fs::{self, AtFlags, FileType, Mode, OFlags},
    io::Errno,
};
use std::{io::Read, os::unix::fs::MetadataExt};
use tokio::io::{AsyncReadExt, AsyncSeekExt, AsyncWriteExt};
use tokio_util::io::ReaderStream;

pub(super) const SIZES: [&str; 4] = ["sm", "md", "lg", "xl"];
pub(super) const DIR: OFlags = OFlags::RDONLY
    .union(OFlags::DIRECTORY)
    .union(OFlags::NOFOLLOW)
    .union(OFlags::CLOEXEC);
const FLAGS: OFlags = OFlags::NOFOLLOW
    .union(OFlags::CLOEXEC)
    .union(OFlags::NONBLOCK);

pub(super) fn valid_name(name: &str) -> bool {
    !matches!(name.trim(), "" | "." | "..")
        && name.chars().count() <= 255
        && !name.contains(['/', '\\'])
        && !name.chars().any(|c| c.is_control())
}

pub(crate) fn mime(sample: &[u8]) -> &'static str {
    if let Some(kind) = infer::get(sample) {
        return kind.mime_type();
    }
    if !sample.contains(&0) && std::str::from_utf8(sample).is_ok() {
        return "text/plain; charset=utf-8";
    }
    "application/octet-stream"
}

pub(super) fn raster(mime: &str) -> bool {
    matches!(
        mime,
        "image/png" | "image/jpeg" | "image/gif" | "image/webp" | "image/bmp" | "image/tiff"
    )
}

pub(super) struct Pending {
    dir: OwnedFd,
    pub(super) id: i64,
    keep: bool,
    uploaded: Option<object::Uploaded>,
    staging: bool,
    file: tokio::fs::File,
}

impl Pending {
    pub(super) async fn create(store: &Store, id: i64) -> Result<Self> {
        if id <= 0 {
            return Err(STORAGE);
        }
        let staging = store.remote.is_some();
        let root = store.root.clone();
        tokio::task::spawn_blocking(move || {
            let dir = fs::open(root, DIR, Mode::empty()).map_err(|_| STORAGE)?;
            let fd = fs::openat(
                &dir,
                id.to_string(),
                FLAGS | OFlags::WRONLY | OFlags::CREATE | OFlags::EXCL,
                Mode::RUSR | Mode::WUSR,
            )
            .map_err(|_| STORAGE)?;
            Ok(Self {
                dir,
                id,
                keep: false,
                staging,
                uploaded: None,
                file: tokio::fs::File::from_std(std::fs::File::from(fd)),
            })
        })
        .await
        .map_err(|_| STORAGE)?
    }
    pub(super) async fn writer(&self) -> Result<std::fs::File> {
        Ok(self
            .file
            .try_clone()
            .await
            .map_err(|_| STORAGE)?
            .into_std()
            .await)
    }
    pub(super) async fn write(&mut self, chunk: &[u8]) -> Result<()> {
        self.file.write_all(chunk).await.map_err(|_| STORAGE)
    }
    pub(super) async fn replace(&mut self, data: &[u8]) -> Result<()> {
        self.file.set_len(0).await.map_err(|_| STORAGE)?;
        self.file.rewind().await.map_err(|_| STORAGE)?;
        self.write(data).await?;
        self.sync().await
    }
    pub(super) async fn sync(&mut self) -> Result<()> {
        self.file.flush().await.map_err(|_| STORAGE)?;
        self.file.sync_all().await.map_err(|_| STORAGE)?;
        let dir = self.dir.try_clone().map_err(|_| STORAGE)?;
        tokio::task::spawn_blocking(move || fs::fsync(dir))
            .await
            .map_err(|_| STORAGE)?
            .map_err(|_| STORAGE)
    }
    pub(super) async fn publish(&mut self, store: &Store) -> Result<()> {
        if let Some(remote) = &store.remote {
            self.uploaded = Some(remote.upload(self.id, &store.root).await?);
        }
        Ok(())
    }
    pub(super) fn transfer(&mut self, target: &mut Vec<object::Uploaded>) {
        target.extend(self.uploaded.take());
        self.commit();
    }
    pub(super) fn commit(&mut self) {
        if let Some(guard) = &mut self.uploaded {
            guard.keep();
        }
        self.keep = true
    }
}

/// Run before publishing a directory or dropping any rollback guard. PostgreSQL
/// can still reject a whole batch here, with every original still recoverable.
pub(crate) async fn check_files(db: &mut PgConnection) -> sqlx::Result<()> {
    sqlx::query("SET CONSTRAINTS ALL IMMEDIATE")
        .execute(db)
        .await?;
    Ok(())
}

/// Hold all rollback guards through constraint checking. Once COMMIT starts,
/// even cancellation or a lost response may follow durable metadata. Disarm
/// synchronously with no intervening await, and never retry the write here.
pub(super) async fn commit_files(mut tx: crate::access::Tx, keep: impl FnOnce()) -> Result<()> {
    check_files(&mut tx).await?;
    keep();
    tx.commit().await?;
    Ok(())
}
impl Drop for Pending {
    fn drop(&mut self) {
        if self.staging || !self.keep {
            // The path comes from PostgreSQL's sequence and was opened O_EXCL.
            let _ = fs::unlinkat(&self.dir, self.id.to_string(), AtFlags::empty());
        }
    }
}

pub(super) struct Removal {
    pub bytes: i64,
    pub complete: bool,
}

pub(super) async fn purge(store: &Store, id: i64) -> Result<Removal> {
    // Maintenance has already committed removal of the metadata. These IDs
    // are from a durable work list, not supplied by an HTTP client.
    purge_checked(store, id, None).await
}

pub(super) async fn purge_checked(
    store: &Store,
    id: i64,
    expected: Option<i64>,
) -> Result<Removal> {
    if let Some(remote) = &store.remote {
        // Keep the ownership row locked across conditional deletion but
        // bound the hold even if a storage endpoint stops responding.
        let result = tokio::time::timeout(
            std::time::Duration::from_secs(10),
            remote.remove(id, expected),
        )
        .await
        .map_err(|_| PURGE_FAILED)??;
        store.previews.evict(id);
        return Ok(result);
    }
    unlink(store, id, true, expected).await
}

pub(super) async fn clear_previews(store: &Store, id: i64) -> Result<Removal> {
    if let Some(remote) = &store.remote {
        let bytes = remote.clear_previews(id).await?;
        store.previews.evict(id);
        return Ok(Removal {
            bytes,
            complete: true,
        });
    }
    unlink(store, id, false, None).await
}

async fn unlink(store: &Store, id: i64, original: bool, expected: Option<i64>) -> Result<Removal> {
    if id <= 0 {
        return Err(PURGE_FAILED);
    }
    let root = store.root.clone();
    let result = tokio::task::spawn_blocking(move || {
        // Count only canonical files successfully unlinked by this operation.
        fn remove(
            dir: &OwnedFd,
            name: String,
            total: &mut i64,
            expected: Option<i64>,
        ) -> Result<bool> {
            let bytes = match fs::statat(dir, &name, AtFlags::SYMLINK_NOFOLLOW) {
                Ok(meta)
                    if FileType::from_raw_mode(meta.st_mode) == FileType::RegularFile
                        && meta.st_nlink == 1
                        && meta.st_size >= 0
                        && expected.is_none_or(|v| v == meta.st_size) =>
                {
                    meta.st_size
                }
                Err(Errno::NOENT) => return Ok(false),
                _ => return Err(PURGE_FAILED),
            };
            let next = total.checked_add(bytes).ok_or(PURGE_FAILED)?;
            fs::unlinkat(dir, name, AtFlags::empty()).map_err(|_| PURGE_FAILED)?;
            *total = next;
            Ok(true)
        }
        let mut bytes = 0;
        let dir = fs::open(root, DIR, Mode::empty()).map_err(|_| PURGE_FAILED)?;
        match fs::openat(&dir, "previews", DIR, Mode::empty()) {
            Ok(previews) => {
                for size in SIZES {
                    remove(&previews, format!("{id}_{size}"), &mut bytes, None)?;
                }
                fs::fsync(previews).map_err(|_| PURGE_FAILED)?;
            }
            Err(Errno::NOENT) => (),
            Err(_) => return Err(PURGE_FAILED),
        }
        let complete = !original || remove(&dir, id.to_string(), &mut bytes, expected)?;
        if original {
            fs::fsync(dir).map_err(|_| PURGE_FAILED)?;
        }
        Ok(Removal { bytes, complete })
    })
    .await
    .map_err(|_| PURGE_FAILED)??;
    store.previews.evict(id);
    Ok(result)
}

pub(super) struct Opened {
    pub(super) file: std::fs::File,
    pub(super) etag: String,
    pub(super) image: Option<&'static str>,
}

// Keep the same checks for the MIME repair command and HTTP downloads.
pub(crate) fn original(
    root: &std::path::Path,
    id: i64,
    size: i64,
) -> Result<(std::fs::File, std::fs::Metadata)> {
    if id <= 0 || size < 0 {
        return Err(MISSING);
    }
    let dir = fs::open(root, DIR, Mode::empty()).map_err(|_| MISSING)?;
    let fd = fs::openat(&dir, id.to_string(), FLAGS | OFlags::RDONLY, Mode::empty())
        .map_err(|_| MISSING)?;
    let file = std::fs::File::from(fd);
    let m = file.metadata().map_err(|_| MISSING)?;
    if !m.is_file() || m.nlink() != 1 || m.len() != size as u64 {
        return Err(MISSING);
    }

    Ok((file, m))
}

pub(super) async fn open(store: &Store, metadata: &File) -> Result<Opened> {
    if let Some(remote) = &store.remote {
        return remote.open(metadata).await;
    }
    local(store, metadata).await
}

pub(super) async fn local(store: &Store, metadata: &File) -> Result<Opened> {
    let root = store.root.clone();
    let (id, size) = (metadata.id, metadata.size);
    tokio::task::spawn_blocking(move || {
        let (mut file, m) = original(&root, id, size)?;
        let mut sample = [0u8; 64];
        let n = file.read(&mut sample).map_err(|_| MISSING)?;
        std::io::Seek::rewind(&mut file).map_err(|_| MISSING)?;
        let detected = mime(&sample[..n]);
        // Original IDs are immutable. Include file identity and ctime so disk
        // repair or a copy restored over the same ID cannot reuse an old ETag.
        let etag = format!(
            "file-v1-{id}-{:x}-{:x}-{:x}-{:x}",
            m.ino(),
            size,
            m.ctime(),
            m.ctime_nsec()
        );
        Ok(Opened {
            file,
            etag,
            image: raster(detected).then_some(detected),
        })
    })
    .await
    .map_err(|_| MISSING)?
}

pub(super) fn matches_tag(headers: &HeaderMap, tag: &str) -> bool {
    headers
        .get_all(header::IF_NONE_MATCH)
        .iter()
        .filter_map(|v| v.to_str().ok())
        .flat_map(|v| v.split(','))
        .any(|v| matches!(v.trim(), "*") || v.trim().trim_start_matches("W/") == tag)
}

pub(super) fn image_response(
    headers: &HeaderMap,
    tag: &str,
    mime: &'static str,
    mut reply: Response,
) -> Response {
    let tag = format!("\"{tag}\"");
    let matches = matches_tag(headers, &tag);
    if matches {
        reply = StatusCode::NOT_MODIFIED.into_response()
    }
    let h = reply.headers_mut();
    h.insert(header::CONTENT_TYPE, HeaderValue::from_static(mime));
    h.insert(
        header::CACHE_CONTROL,
        HeaderValue::from_static("private, no-cache"),
    );
    h.insert(
        header::VARY,
        HeaderValue::from_static("Authorization, Cookie"),
    );
    if let Ok(value) = HeaderValue::from_str(&tag) {
        h.insert(header::ETAG, value);
    }
    reply
}

fn range(value: &str, size: u64) -> Option<(u64, u64)> {
    let (start, end) = value.strip_prefix("bytes=")?.split_once('-')?;
    if size == 0 {
        return None;
    }
    let start = if start.is_empty() {
        size.saturating_sub(end.parse().ok()?)
    } else {
        start.parse().ok()?
    };
    let end = if value.starts_with("bytes=-") || end.is_empty() {
        size - 1
    } else {
        end.parse::<u64>().ok()?.min(size - 1)
    };
    (start <= end).then_some((start, end))
}

pub(super) async fn download(store: &Store, item: File, headers: HeaderMap) -> Result<Response> {
    let size = u64::try_from(item.size).map_err(|_| MISSING)?;
    let mut span = None;
    let mut length = size;
    let mut response = Response::builder().header(header::ACCEPT_RANGES, "bytes");
    let range_header = headers.get(header::RANGE).and_then(|h| h.to_str().ok());
    if let Some(request) = range_header
        && !headers.contains_key(header::IF_RANGE)
    {
        let Some((start, end)) = range(request, size) else {
            return Ok((
                StatusCode::RANGE_NOT_SATISFIABLE,
                [(header::CONTENT_RANGE, format!("bytes */{size}"))],
            )
                .into_response());
        };
        span = Some((start, end));
        length = end - start + 1;
        response = response
            .status(StatusCode::PARTIAL_CONTENT)
            .header(header::CONTENT_RANGE, format!("bytes {start}-{end}/{size}"));
    }
    let (body, image, etag) = if let Some(remote) = &store.remote {
        remote.stream(&item, &headers, span).await?
    } else {
        let original = local(store, &item).await?;
        let mut file = tokio::fs::File::from_std(original.file);
        if let Some((start, _)) = span {
            file.seek(std::io::SeekFrom::Start(start))
                .await
                .map_err(|_| MISSING)?;
        }
        (
            Body::from_stream(ReaderStream::with_capacity(file.take(length), 64 * 1024)),
            original.image,
            original.etag,
        )
    };
    let filename = utf8_percent_encode(&item.name, NON_ALPHANUMERIC);
    let disposition = if image.is_some() {
        "inline"
    } else {
        "attachment"
    };
    let reply = response
        .header(header::CONTENT_LENGTH, length)
        .header(
            header::CONTENT_DISPOSITION,
            format!("{disposition}; filename*=UTF-8''{filename}"),
        )
        .header(
            header::CONTENT_SECURITY_POLICY,
            "default-src 'none'; sandbox",
        )
        .header(
            header::CONTENT_TYPE,
            if item.mime.starts_with("text/plain") {
                "text/plain; charset=utf-8"
            } else {
                "application/octet-stream"
            },
        )
        .body(body)
        .map_err(|_| STORAGE)?;
    Ok(match image {
        Some(mime) => image_response(&headers, &etag, mime, reply),
        None => reply,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn bounded_ranges() {
        assert_eq!(range("bytes=2-8", 5), Some((2, 4)));
        assert_eq!(range("bytes=-3", 5), Some((2, 4)));
        assert_eq!(range("bytes=1-", 5), Some((1, 4)));
        assert_eq!(range("bytes=2-1", 5), None);
        assert_eq!(range("bytes=0-1,4-5", 5), None);
        assert_eq!(range("bytes=-0", 5), None);
    }
}
