//! Offline administration shares the HTTP signing client. A restore may write
//! only to a separate, empty bucket. It never cleans an existing prefix.
use super::*;
use std::io::{Read, Write};

pub(crate) struct Originals(Arc<Bucket>);

pub(crate) fn remote(root: &Path) -> std::result::Result<Option<Originals>, &'static str> {
    let (_, store) = Bucket::configure(root.to_owned())?;
    Ok(store.map(Originals))
}

fn empty_listing(xml: &[u8]) -> bool {
    let Some(doc) = std::str::from_utf8(xml)
        .ok()
        .and_then(|s| roxmltree::Document::parse(s).ok())
    else {
        return false;
    };
    let root = doc.root_element();
    let exactly = |key: &str, value: &str| {
        let mut items = root.children().filter(|n| n.has_tag_name(key));
        items.next().and_then(|n| n.text()) == Some(value) && items.next().is_none()
    };
    root.has_tag_name("ListBucketResult")
        && exactly("KeyCount", "0")
        && exactly("IsTruncated", "false")
        && !root
            .children()
            .any(|n| n.has_tag_name("Contents") || n.has_tag_name("CommonPrefixes"))
}

impl Originals {
    pub(crate) async fn require_empty(&self) -> Result<()> {
        let mut res = self.0.list_first().await?;
        if res.status() != StatusCode::OK {
            return Err(BUSY);
        }
        let mut xml = Vec::new();
        while let Some(bytes) = res.chunk().await.map_err(|_| BUSY)? {
            if xml.len() + bytes.len() > 32768 {
                return Err(BUSY);
            }
            xml.extend_from_slice(&bytes);
        }
        empty_listing(&xml).then_some(()).ok_or(BUSY)
    }

    /// The caller can write directly into the ZIP. For MIME repair fetch at
    /// most 8 KiB and check the size of the *whole* object via Content-Range.
    pub(crate) async fn copy_to(
        &self,
        id: i64,
        size: i64,
        sample: bool,
        out: &mut impl Write,
    ) -> Result<()> {
        let size = u64::try_from(size).map_err(|_| MISSING)?;
        let span = (sample && size > 8192).then_some((0, 8191));
        let _slot = self.0.transfers.acquire().await.map_err(|_| BUSY)?;
        let mut res = self.0.request(id, Method::GET, None, None, span).await?;
        super::stream::checked(&res, size, span)?;
        let mut remaining = span.map_or(size, |(_, end)| end + 1);
        while let Some(bytes) = res.chunk().await.map_err(|_| BUSY)? {
            remaining = remaining.checked_sub(bytes.len() as u64).ok_or(BUSY)?;
            out.write_all(&bytes).map_err(|_| STORAGE)?;
        }
        if remaining != 0 {
            return Err(BUSY);
        }
        Ok(())
    }

    async fn verify(&self, id: i64, size: i64, root: &Path) -> Result<()> {
        let (mut original, _) = blob::original(root, id, size)?;
        let mut hash = Sha256::new();
        let mut buf = vec![0; 128 * 1024];
        loop {
            let n = original.read(&mut buf).map_err(|_| STORAGE)?;
            if n == 0 {
                break;
            }
            hash.update(&buf[..n]);
        }
        let mut stored = Sha256::new();
        self.copy_to(id, size, false, &mut stored).await?;
        if stored.finalize() != hash.finalize() {
            return Err(BUSY);
        }
        Ok(())
    }

    pub(crate) async fn stage(&self, files: &[(i64, i64)], root: &Path) -> Result<Batch> {
        let mut batch = Batch::default();
        for &(id, size) in files {
            if let Err(error) = self.stage_one(&mut batch, id, size, root).await {
                batch.cancel().await;
                return Err(error);
            }
        }
        Ok(batch)
    }

    async fn stage_one(&self, batch: &mut Batch, id: i64, size: i64, root: &Path) -> Result<()> {
        batch.0.push(self.0.upload(id, root).await?);
        self.verify(id, size, root).await?;
        // Never install a second local copy alongside the private records.
        std::fs::remove_file(root.join(id.to_string())).map_err(|_| STORAGE)?;
        Ok(())
    }
}

#[derive(Default)]
pub(crate) struct Batch(Vec<Uploaded>);

impl Batch {
    pub(crate) fn keep(mut self) {
        for file in &mut self.0 {
            file.keep();
        }
    }

    pub(crate) async fn cancel(mut self) {
        // A short-lived CLI process must await cleanup before shutting down.
        for file in &mut self.0 {
            if let Some(tag) = file.tag.take()
                && file.bucket.delete(file.id, Some(tag)).await.is_err()
            {
                tracing::warn!("Incomplete S3 restore cleanup. Inspect the new bucket.");
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_a_complete_unambiguous_empty_listing_is_safe() {
        let xml = "<ListBucketResult xmlns='http://s3.amazonaws.com/doc/2006-03-01/'><KeyCount>0</KeyCount><IsTruncated>false</IsTruncated></ListBucketResult>";
        assert!(empty_listing(xml.as_bytes()));
        for invalid in [
            xml.replace("false", "true"),
            xml.replace(">0<", ">1<"),
            xml.replace("</KeyCount>", "</KeyCount><Contents/>"),
            xml.replace("</KeyCount>", "</KeyCount><KeyCount>1</KeyCount>"),
            xml.replace("ListBucketResult", "Error"),
        ] {
            assert!(!empty_listing(invalid.as_bytes()));
        }
        assert!(!empty_listing(b""));
    }
}
