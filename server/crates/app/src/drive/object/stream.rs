//! Downloads forward the selected range. Only image decoding, copying and
//! archive assembly need a seekable temporary file.
use super::*;
use axum::{
    body::{Body, Bytes},
    http::HeaderMap,
};
use futures_util::{StreamExt, stream};
use tokio::sync::OwnedSemaphorePermit;

pub(super) fn checked(
    reply: &reqwest::Response,
    bytes: u64,
    span: Option<(u64, u64)>,
) -> Result<header::HeaderValue> {
    if let Some((start, end)) = span {
        let expected = format!("bytes {start}-{end}/{bytes}");
        if reply.status() != StatusCode::PARTIAL_CONTENT
            || reply.content_length() != Some(end - start + 1)
            || reply
                .headers()
                .get(header::CONTENT_RANGE)
                .is_none_or(|v| v.as_bytes() != expected.as_bytes())
        {
            return Err(BUSY);
        }
    } else if reply.status() != StatusCode::OK || reply.content_length() != Some(bytes) {
        return Err(BUSY);
    }
    reply.headers().get(header::ETAG).cloned().ok_or(BUSY)
}

async fn prefix(reply: &mut reqwest::Response, length: u64) -> Result<Bytes> {
    let mut bytes = Vec::new();
    while bytes.len() < length.min(blob::MIME_PREFIX as u64) as usize {
        let data = reply.chunk().await.map_err(|_| BUSY)?.ok_or(BUSY)?;
        if data.len() as u64 + bytes.len() as u64 > length {
            return Err(BUSY);
        }
        bytes.extend_from_slice(&data);
    }
    Ok(bytes.into())
}

fn contents(first: Bytes, source: reqwest::Response, slot: OwnedSemaphorePermit) -> Body {
    let response = source.bytes_stream().inspect(move |_| {
        let _ = &slot;
    });
    if first.is_empty() {
        Body::from_stream(response)
    } else {
        Body::from_stream(stream::once(async move { Ok(first) }).chain(response))
    }
}

impl Bucket {
    pub(in crate::drive) async fn stream(
        &self,
        item: &File,
        headers: &HeaderMap,
    ) -> Result<axum::response::Response> {
        let size = u64::try_from(item.size).map_err(|_| MISSING)?;
        let slot = tokio::time::timeout(
            Duration::from_secs(8),
            self.transfers.clone().acquire_owned(),
        )
        .await
        .map_err(|_| BUSY)?
        .map_err(|_| BUSY)?;
        // Inspect a bounded prefix for MIME and the object revision. Never
        // trust an extension or a database MIME for partial or cached reads.
        let prefix_limit = blob::MIME_PREFIX as u64;
        let probe = if size > prefix_limit
            && (headers.contains_key(header::RANGE)
                || headers.contains_key(header::IF_NONE_MATCH)
                || headers.contains_key(header::IF_MODIFIED_SINCE)
                || headers.contains_key(header::IF_MATCH)
                || headers.contains_key(header::IF_UNMODIFIED_SINCE))
        {
            Some((0, prefix_limit - 1))
        } else {
            None
        };
        let mut reply = self
            .request(item.id, Method::GET, None, None, probe)
            .await?;
        if reply.status() == StatusCode::NOT_FOUND {
            verify_missing(reply).await?;
            return Err(MISSING);
        }
        let revision = checked(&reply, size, probe)?;
        let length = if probe.is_some() { prefix_limit } else { size };
        let sample = prefix(&mut reply, length).await?;
        let tag = format!(
            "object-v1-{}-{:x}",
            item.id,
            Sha256::digest(revision.as_bytes())
        );
        let mime = blob::mime(&sample);
        let image = blob::raster(mime).then_some(mime);
        let plan = blob::Plan::new(item, headers, size, image, &tag, true);
        if plan.empty() {
            return plan.reply(Body::empty());
        }
        let span = plan.span();
        if let Some((start, end)) = span
            && end < sample.len() as u64
        {
            return plan.reply(Body::from(sample.slice(start as usize..=end as usize)));
        }
        let body = if probe.is_some() {
            let next = self
                .request(item.id, Method::GET, None, Some(revision.clone()), span)
                .await?;
            if checked(&next, size, span)? != revision {
                return Err(BUSY);
            }
            contents(Bytes::new(), next, slot)
        } else {
            contents(sample, reply, slot)
        };
        plan.reply(body)
    }
}
