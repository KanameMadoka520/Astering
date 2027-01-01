//! The compatibility S3 store owns numeric originals and .81 previews. Private
//! account state, job logs and encryption keys never go to an object service.
mod conversations;
mod doctor;
mod legacy_previews;
pub(crate) mod maintenance;
mod stream;
mod transport;
use super::{File, MISSING, PURGE_FAILED, Result, STORAGE, blob, setting};
use crate::config::setting as value;
use aws_credential_types::Credentials;
use reqwest::{Client, Method, StatusCode, header};
use sha2::{Digest, Sha256};
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;
use tempfile::TempDir;
use tokio::io::{AsyncReadExt, AsyncSeekExt, AsyncWriteExt};
use url::Url;

const BAD: &str = "Invalid S3 file configuration";
const BUSY: super::Problem = super::Problem::Request(
    StatusCode::SERVICE_UNAVAILABLE,
    0,
    "drive_storage_unavailable",
);
pub(super) struct Bucket {
    client: Client,
    credentials: Credentials,
    region: String,
    base: Url,
    bucket_url: Url,
    preview_root: String,
    unsigned: bool,
    staging: TempDir,
    transfers: Arc<tokio::sync::Semaphore>,
}

// Keep the Go path.Join prefix, including a leading slash if present.
// Reject traversal and components which a URL parser could silently rewrite.
fn endpoint(
    raw: &str,
    bucket: &str,
    root: &str,
    style: bool,
) -> std::result::Result<Url, &'static str> {
    let mut url = Url::parse(raw).map_err(|_| BAD)?;
    if !matches!(url.scheme(), "http" | "https")
        || !url.username().is_empty()
        || url.password().is_some()
        || url.query().is_some()
        || url.fragment().is_some()
        || url.host().is_none()
        || bucket.is_empty()
        || bucket.len() > 255
        || bucket.contains("..")
        || !bucket
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || b".-_".contains(&c))
        || bucket.starts_with(['.', '-'])
        || root.contains('\\')
        || root.chars().any(|c| c.is_control())
    {
        return Err(BAD);
    }
    let path_style = style
        || !matches!(url.host(), Some(url::Host::Domain(_)))
        || (url.scheme() == "https" && bucket.contains('.'));
    if !path_style {
        let host = format!("{}.{}", bucket, url.host_str().ok_or(BAD)?);
        url.set_host(Some(&host)).map_err(|_| BAD)?;
    }
    {
        let mut path = url.path_segments_mut().map_err(|_| BAD)?;
        path.pop_if_empty();
        if path_style {
            path.push(bucket);
        }
        if root.starts_with('/') {
            path.push("");
        }
        for part in root.split('/') {
            match part {
                "" | "." => (),
                ".." => return Err(BAD),
                v => {
                    path.push(v);
                }
            }
        }
        path.push("");
    }
    Ok(url)
}

// A gateway or a missing bucket can return 404 too. Only an explicit
// NoSuchKey permits treating an original as absent during restore or purge.
fn missing_object(xml: &[u8]) -> bool {
    let Some(doc) = std::str::from_utf8(xml)
        .ok()
        .and_then(|s| roxmltree::Document::parse(s).ok())
    else {
        return false;
    };
    let root = doc.root_element();
    root.tag_name().name() == "Error"
        && root
            .children()
            .find(|c| c.is_element() && c.tag_name().name() == "Code")
            .and_then(|c| c.text())
            == Some("NoSuchKey")
}
async fn verify_missing(mut res: reqwest::Response) -> Result<()> {
    if res.status() != StatusCode::NOT_FOUND {
        return Err(BUSY);
    }
    let mut xml = Vec::new();
    while let Some(bytes) = res.chunk().await.map_err(|_| BUSY)? {
        if xml.len() + bytes.len() > 16384 {
            return Err(BUSY);
        }
        xml.extend_from_slice(&bytes);
    }
    missing_object(&xml).then_some(()).ok_or(BUSY)
}

impl Bucket {
    pub(super) fn configure(
        local: PathBuf,
    ) -> std::result::Result<(PathBuf, Option<Arc<Self>>), &'static str> {
        match value("FILES_TYPE", "local").as_str() {
            "local" => return Ok((local, None)),
            "s3" => {}
            _ => return Err(BAD),
        }
        let flag = |name| value(name, "false").parse::<bool>().map_err(|_| BAD);
        let required = |name| setting(name).filter(|s| !s.trim().is_empty()).ok_or(BAD);
        let access = required("FILES_S3_ACCESSKEY")?;
        let secret = required("FILES_S3_SECRETKEY")?;
        let bucket = required("FILES_S3_BUCKET")?;
        let prefix = crate::config::object_prefix();
        let raw = required("FILES_S3_ENDPOINT")?;
        let style = flag("FILES_S3_USEPATHSTYLE")?;
        let base = endpoint(&raw, &bucket, &prefix, style)?;
        let bucket_url = endpoint(&raw, &bucket, "", style)?;
        let region = setting("FILES_S3_REGION")
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| "us-east-1".into());
        if !region
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-')
        {
            return Err(BAD);
        }
        let temp = setting("FILES_S3_TEMPDIR")
            .filter(|s| !s.is_empty())
            .map(PathBuf::from)
            .unwrap_or_else(std::env::temp_dir);
        let staging = tempfile::Builder::new()
            .prefix("astering-objects-")
            .permissions(std::fs::Permissions::from_mode(0o700))
            .tempdir_in(temp)
            .map_err(|_| "Cannot create S3 staging directory")?;
        let client = Client::builder()
            .no_proxy()
            .redirect(reqwest::redirect::Policy::none())
            .connect_timeout(Duration::from_secs(5))
            .read_timeout(Duration::from_secs(30))
            .timeout(Duration::from_secs(600))
            .build()
            .map_err(|_| BAD)?;
        let store = Self {
            client,
            credentials: Credentials::new(access, secret, None, None, "Astering storage"),
            region,
            base,
            bucket_url,
            preview_root: legacy_previews::prefix(&prefix),
            unsigned: flag("FILES_S3_DISABLESIGNING")?,
            staging,
            transfers: Arc::new(tokio::sync::Semaphore::new(8)),
        };
        Ok((store.staging.path().to_owned(), Some(Arc::new(store))))
    }

    pub(super) async fn stat(&self, id: i64) -> Result<Option<i64>> {
        Ok(self.describe(id).await?.map(|(bytes, _)| bytes))
    }
    async fn describe(&self, id: i64) -> Result<Option<(i64, header::HeaderValue)>> {
        let _slot = self.transfers.acquire().await.map_err(|_| BUSY)?;
        let res = self.request(id, Method::HEAD, None, None, None).await?;
        if res.status() == StatusCode::NOT_FOUND {
            verify_missing(
                self.request(id, Method::GET, None, None, Some((0, 0)))
                    .await?,
            )
            .await?;
            return Ok(None);
        }
        if res.status() != StatusCode::OK {
            return Err(BUSY);
        }
        let bytes = res
            .headers()
            .get(header::CONTENT_LENGTH)
            .and_then(|h| h.to_str().ok())
            .and_then(|s| s.parse::<i64>().ok())
            .filter(|n| *n >= 0)
            .ok_or(BUSY)?;
        let tag = res.headers().get(header::ETAG).cloned().ok_or(BUSY)?;
        Ok(Some((bytes, tag)))
    }

    // Both streaming to a drive scratch file and a bounded conversation read
    // use this validation. Callers hold a transfer permit through the body.
    async fn get_original(&self, id: i64, size: i64) -> Result<reqwest::Response> {
        if id <= 0 || size < 0 {
            return Err(MISSING);
        }
        let reply = self.request(id, Method::GET, None, None, None).await?;
        if reply.status() == StatusCode::NOT_FOUND {
            verify_missing(reply).await?;
            return Err(MISSING);
        }
        if reply.status() != StatusCode::OK || reply.content_length() != Some(size as u64) {
            return Err(BUSY);
        }
        Ok(reply)
    }

    // Chat and the journal have each checked the applicable size limit.
    // Keep the transfer permit through the last byte, with no scratch copy.
    pub(super) async fn read_bounded(&self, id: i64, size: i64) -> Result<Vec<u8>> {
        let _slot = self.transfers.acquire().await.map_err(|_| BUSY)?;
        let mut reply = self.get_original(id, size).await?;
        let limit = usize::try_from(size).map_err(|_| BUSY)?;
        let mut data = Vec::with_capacity(limit);
        while let Some(chunk) = reply.chunk().await.map_err(|_| BUSY)? {
            if chunk.len() > limit - data.len() {
                return Err(BUSY);
            }
            data.extend_from_slice(&chunk);
        }
        if data.len() != limit {
            return Err(BUSY);
        }
        Ok(data)
    }

    pub(super) async fn open(&self, item: &File) -> Result<blob::Opened> {
        let _slot = self.transfers.acquire().await.map_err(|_| BUSY)?;
        let mut reply = self.get_original(item.id, item.size).await?;
        let scratch = tempfile::tempfile_in(self.staging.path()).map_err(|_| STORAGE)?;
        let mut file = tokio::fs::File::from_std(scratch);
        let mut buffer = Vec::with_capacity(blob::MIME_PREFIX);
        let mut hash = Sha256::new();
        let mut bytes = 0u64;
        while let Some(chunk) = reply.chunk().await.map_err(|_| BUSY)? {
            bytes = bytes
                .checked_add(chunk.len() as u64)
                .filter(|n| *n <= item.size as u64)
                .ok_or(BUSY)?;
            buffer.extend_from_slice(&chunk[..(blob::MIME_PREFIX - buffer.len()).min(chunk.len())]);
            hash.update(&chunk);
            file.write_all(&chunk).await.map_err(|_| STORAGE)?;
        }
        if bytes != item.size as u64 {
            return Err(BUSY);
        }
        file.flush().await.map_err(|_| STORAGE)?;
        file.rewind().await.map_err(|_| STORAGE)?;
        let mime = blob::mime(&buffer);
        Ok(blob::Opened {
            file: file.into_std().await,
            etag: format!("object-v1-{}-{:x}", item.id, hash.finalize()),
            image: blob::raster(mime).then_some(mime),
        })
    }

    pub(super) async fn upload(self: &Arc<Self>, id: i64, path: &Path) -> Result<Uploaded> {
        let _slot = self.transfers.acquire().await.map_err(|_| BUSY)?;
        let meta = path
            .join(id.to_string())
            .symlink_metadata()
            .map_err(|_| STORAGE)?;
        let size = i64::try_from(meta.len()).map_err(|_| STORAGE)?;
        let (source, _) = blob::original(path, id, size)?;
        self.put_original(id, source, size).await
    }

    async fn put_original(
        self: &Arc<Self>,
        id: i64,
        source: std::fs::File,
        size: i64,
    ) -> Result<Uploaded> {
        let content = tokio::fs::File::from_std(source);
        let response = self
            .request(id, Method::PUT, Some((content, size)), None, None)
            .await?;
        if !response.status().is_success() {
            return Err(BUSY);
        }
        let tag = response.headers().get(header::ETAG).cloned().ok_or(BUSY)?;
        Ok(Uploaded {
            bucket: self.clone(),
            id,
            tag: Some(tag),
        })
    }

    pub(super) async fn remove(&self, id: i64, plan: blob::RemovalPlan) -> Result<blob::Removal> {
        let original = self.describe(id).await?;
        if !plan.check(original.as_ref().map(|(bytes, _)| *bytes))? {
            // A confirmed retry may follow a lost reply. Missing original
            // plus remaining previews is not proof of completed deletion.
            if !self.preview_usage(&[id]).await?.is_empty() {
                return Err(PURGE_FAILED);
            }
            return Ok(blob::Removal {
                bytes: 0,
                complete: false,
            });
        }
        if let Some((_, tag)) = &original
            && !tag.to_str().is_ok_and(legacy_previews::strong)
        {
            return Err(PURGE_FAILED);
        }
        let previews = self.clear_previews(id).await?;
        if !plan.original() {
            return Ok(blob::Removal {
                bytes: previews,
                complete: true,
            });
        }
        let Some((bytes, tag)) = original else {
            return Ok(blob::Removal {
                bytes: previews,
                complete: false,
            });
        };
        let bytes = bytes.checked_add(previews).ok_or(PURGE_FAILED)?;
        self.delete(id, Some(tag)).await?;
        Ok(blob::Removal {
            bytes,
            complete: true,
        })
    }

    async fn delete(&self, id: i64, tag: Option<header::HeaderValue>) -> Result<()> {
        let _slot = self.transfers.acquire().await.map_err(|_| BUSY)?;
        let res = self.request(id, Method::DELETE, None, tag, None).await?;
        if matches!(res.status(), StatusCode::OK | StatusCode::NO_CONTENT) {
            Ok(())
        } else {
            Err(PURGE_FAILED)
        }
    }
}

/// A successful *exclusive* upload stays guarded until the metadata transaction
/// starts committing. Never undo an uncertain commit, or an object we did not create.
pub(super) struct Uploaded {
    bucket: Arc<Bucket>,
    id: i64,
    tag: Option<header::HeaderValue>,
}
impl Uploaded {
    pub(super) fn keep(&mut self) {
        self.tag = None;
    }
}
impl Drop for Uploaded {
    fn drop(&mut self) {
        if let Some(tag) = self.tag.take()
            && let Ok(handle) = tokio::runtime::Handle::try_current()
        {
            let (bucket, id) = (self.bucket.clone(), self.id);
            handle.spawn(async move {
                if bucket.delete(id, Some(tag)).await.is_err() {
                    tracing::warn!("S3 staged upload cleanup incomplete");
                }
            });
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_a_specific_storage_error_proves_absence() {
        assert!(missing_object(b"<Error><Code>NoSuchKey</Code></Error>"));
        assert!(!missing_object(b"<Error><Code>NoSuchBucket</Code></Error>"));
        assert!(!missing_object(b"<html><Code>NoSuchKey</Code></html>"));
        assert!(!missing_object(b"Not Found"));
    }
    #[test]
    fn object_prefix_matches_original_path_join() {
        for (root, want) in [
            ("files", "/bucket/files/"),
            ("./files//a", "/bucket/files/a/"),
            ("/abc", "/bucket//abc/"),
            ("", "/bucket/"),
        ] {
            assert_eq!(
                endpoint("http://127.0.0.1:9000", "bucket", root, true)
                    .unwrap()
                    .path(),
                want
            );
        }
        assert_eq!(
            endpoint("https://s3.example.test", "bucket", "assets", false)
                .unwrap()
                .as_str(),
            "https://bucket.s3.example.test/assets/"
        );
        assert!(endpoint("https://s3.example.test?cfg=1", "bucket", "assets", false).is_err());
        assert!(endpoint("https://s3.example.test", "bucket", "../other", false).is_err());
    }
}
