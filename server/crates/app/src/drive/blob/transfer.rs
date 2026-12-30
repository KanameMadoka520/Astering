//! Evaluate preconditions against the opened representation, before seeking
//! or asking the object store for a second request. All callers authorize first.
use super::*;
use axum::body::Bytes;
use futures_util::StreamExt;
use httpdate::{fmt_http_date, parse_http_date};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

type Span = (u64, u64);
const LIMIT: usize = 16;
const CHUNK: usize = 64 * 1024;

#[derive(Debug, PartialEq)]
enum Selection {
    Full,
    Empty(StatusCode),
    One(Span),
    Parts(Vec<Span>),
}

fn ranges(text: &str, size: u64) -> Selection {
    let bad = Selection::Empty(StatusCode::RANGE_NOT_SATISFIABLE);
    let Some(list) = text.strip_prefix("bytes=") else {
        return bad;
    };
    let mut total = 0u64;
    let mut found = Vec::new();
    for (index, field) in list.split(',').enumerate() {
        // Ignore expensive requests and return one ordinary representation.
        if index >= LIMIT {
            return Selection::Full;
        }
        let Some((a, b)) = field.trim().split_once('-') else {
            return bad;
        };
        let (start, end) = if a.is_empty() {
            let Ok(tail) = b.parse::<u64>() else {
                return bad;
            };
            if tail == 0 {
                return bad;
            }
            (size.saturating_sub(tail), size.saturating_sub(1))
        } else {
            let Ok(start) = a.parse::<u64>() else {
                return bad;
            };
            let end = if b.is_empty() {
                u64::MAX
            } else {
                let Ok(end) = b.parse::<u64>() else {
                    return bad;
                };
                if end < start {
                    return bad;
                }
                end
            };
            (start, end.min(size.saturating_sub(1)))
        };
        if start >= size {
            continue;
        }
        total = total.saturating_add(end - start + 1);
        if total > size {
            return Selection::Full;
        }
        found.push((start, end));
    }
    match found.len() {
        0 => bad,
        1 => Selection::One(found[0]),
        _ => Selection::Parts(found),
    }
}

fn choose(h: &HeaderMap, tag: Option<&str>, modified: Option<SystemTime>, size: u64) -> Selection {
    let date = |key| {
        h.get(key)
            .and_then(|v| parse_http_date(v.to_str().ok()?).ok())
    };
    let matches = |key, weak: bool| {
        h.get_all(key)
            .iter()
            .filter_map(|s| s.to_str().ok())
            .flat_map(|s| s.split(','))
            .map(str::trim)
            .any(|s| {
                s == "*" || tag.is_some_and(|t| t == s || weak && s.strip_prefix("W/") == Some(t))
            })
    };
    let precondition = if h.contains_key(header::IF_MATCH) {
        matches(header::IF_MATCH, false)
    } else {
        modified
            .zip(date(header::IF_UNMODIFIED_SINCE))
            .is_none_or(|(m, d)| m <= d)
    };
    if !precondition {
        return Selection::Empty(StatusCode::PRECONDITION_FAILED);
    }
    let cached = if h.contains_key(header::IF_NONE_MATCH) {
        matches(header::IF_NONE_MATCH, true)
    } else {
        modified
            .zip(date(header::IF_MODIFIED_SINCE))
            .is_some_and(|(m, d)| m <= d)
    };
    if cached {
        return Selection::Empty(StatusCode::NOT_MODIFIED);
    }
    let Some(request) = h.get(header::RANGE) else {
        return Selection::Full;
    };
    if let Some(condition) = h.get(header::IF_RANGE)
        && !tag.is_some_and(|t| condition.as_bytes() == t.as_bytes())
        && !modified.is_some_and(|m| date(header::IF_RANGE) == Some(m))
    {
        return Selection::Full;
    }
    ranges(request.to_str().unwrap_or_default(), size)
}

struct Parts {
    boundary: String,
    chunks: Vec<(Span, Bytes)>,
    end: Bytes,
    len: u64,
}

impl Parts {
    fn new(spans: &[Span], mime: &str, size: u64) -> Self {
        let boundary = uuid::Uuid::new_v4().simple().to_string();
        let end = Bytes::from(format!("--{boundary}--\r\n"));
        let mut len = end.len() as u64;
        let chunks=spans.iter().map(|&(a,b)|{
            let prefix=Bytes::from(format!("--{boundary}\r\nContent-Type: {mime}\r\nContent-Range: bytes {a}-{b}/{size}\r\n\r\n"));
            len+=prefix.len() as u64+(b-a+1)+2;
            ((a,b),prefix)
        }).collect();
        Self {
            boundary,
            chunks,
            end,
            len,
        }
    }

    fn send(self, mut file: tokio::fs::File) -> Body {
        // Keep the original open; never re-resolve a path between parts.
        let stream = async_stream::stream! {
            for ((a,b),prefix) in self.chunks{
                file.seek(std::io::SeekFrom::Start(a)).await?;
                yield Ok::<Bytes,std::io::Error>(prefix);
                let mut reader=ReaderStream::with_capacity((&mut file).take(b-a+1),CHUNK);
                while let Some(data)=reader.next().await {yield Ok(data?);}
                yield Ok(Bytes::from_static(b"\r\n"));
            }
            yield Ok(self.end);
        };
        Body::from_stream(stream)
    }
}

pub(in crate::drive) struct Plan {
    response: axum::http::response::Builder,
    choice: Selection,
    parts: Option<Parts>,
}

impl Plan {
    pub(in crate::drive) fn new(
        item: &File,
        h: &HeaderMap,
        size: u64,
        image: Option<&'static str>,
        etag: &str,
        remote: bool,
    ) -> Self {
        // Limit dates to the representable HTTP date range. Old imports may
        // have a null or year-one timestamp.
        let modified = item
            .created
            .map(|t| t.and_utc().timestamp())
            .filter(|s| (0..253402300800).contains(s))
            .map(|s| UNIX_EPOCH + Duration::from_secs(s as u64));
        let tag = image.map(|_| format!("\"{etag}\""));
        let mut choice = choose(h, tag.as_deref(), modified, size);
        // S3 does not serve multiple ranges. As in .81, send one intact
        // response instead of unbounded remote calls for a single request.
        if remote && matches!(choice, Selection::Parts(_)) {
            choice = Selection::Full;
        }
        let mut response = Response::builder().header(header::ACCEPT_RANGES, "bytes");
        if let Some(date) = modified {
            response = response.header(header::LAST_MODIFIED, fmt_http_date(date));
        }
        if let Some(tag) = tag {
            response = response
                .header(header::ETAG, tag)
                .header(header::CACHE_CONTROL, "private, no-cache")
                .header(header::VARY, "Authorization, Cookie");
        } else {
            response = response.header(header::CACHE_CONTROL, "private, no-store");
        }
        let mut parts = None;
        let mime = image.unwrap_or_else(|| {
            if item.mime == "application/zip" {
                "application/zip"
            } else if item.mime.starts_with("text/plain") {
                "text/plain; charset=utf-8"
            } else {
                "application/octet-stream"
            }
        });
        let mut content_type = mime.to_owned();
        let mut length = size;
        match &choice {
            Selection::One((a, b)) => {
                length = b - a + 1;
                response = response
                    .status(StatusCode::PARTIAL_CONTENT)
                    .header(header::CONTENT_RANGE, format!("bytes {a}-{b}/{size}"));
            }
            Selection::Parts(spans) => {
                let payload = Parts::new(spans, mime, size);
                content_type = format!("multipart/byteranges; boundary={}", payload.boundary);
                length = payload.len;
                parts = Some(payload);
                response = response.status(StatusCode::PARTIAL_CONTENT);
            }
            Selection::Empty(status) => {
                response = response.status(*status);
                if *status == StatusCode::RANGE_NOT_SATISFIABLE {
                    response = response.header(header::CONTENT_RANGE, format!("bytes */{size}"));
                }
                return Self {
                    response,
                    choice,
                    parts,
                };
            }
            Selection::Full => (),
        }
        let filename = utf8_percent_encode(&item.name, NON_ALPHANUMERIC);
        response = response
            .header(header::CONTENT_LENGTH, length)
            .header(
                header::CONTENT_DISPOSITION,
                format!("attachment; filename*=UTF-8''{filename}"),
            )
            .header(
                header::CONTENT_SECURITY_POLICY,
                "default-src 'none'; sandbox",
            )
            .header(header::CONTENT_TYPE, content_type);
        Self {
            response,
            choice,
            parts,
        }
    }
    pub(in crate::drive) fn span(&self) -> Option<Span> {
        if let Selection::One(span) = self.choice {
            Some(span)
        } else {
            None
        }
    }
    pub(in crate::drive) fn empty(&self) -> bool {
        matches!(self.choice, Selection::Empty(_))
    }
    pub(in crate::drive) fn reply(self, body: Body) -> Result<Response> {
        self.response.body(body).map_err(|_| STORAGE)
    }
}

/// An embedded project or space image is displayed without exposing
/// the uploader's private filename. Original downloads are attachments.
pub(in crate::drive) async fn display(
    store: &Store,
    item: File,
    headers: HeaderMap,
) -> Result<Response> {
    if camera_image(&item.mime) {
        let mut reply = images::camera_display(store, item, headers).await?;
        reply.headers_mut().insert(
            header::CONTENT_DISPOSITION,
            HeaderValue::from_static("inline"),
        );
        reply.headers_mut().insert(
            header::CONTENT_SECURITY_POLICY,
            HeaderValue::from_static("default-src 'none'; sandbox"),
        );
        return Ok(reply);
    }
    let mut reply = download(store, item, headers).await?;
    if let Some(value) = reply.headers_mut().get_mut(header::CONTENT_DISPOSITION) {
        *value = HeaderValue::from_static("inline");
    }
    Ok(reply)
}

pub(in crate::drive) async fn download(
    store: &Store,
    item: File,
    headers: HeaderMap,
) -> Result<Response> {
    let size = u64::try_from(item.size).map_err(|_| MISSING)?;
    if let Some(remote) = &store.remote {
        return remote.stream(&item, &headers).await;
    }
    let original = local(store, &item).await?;
    let mut plan = Plan::new(&item, &headers, size, original.image, &original.etag, false);
    if plan.empty() {
        return plan.reply(Body::empty());
    }
    let mut file = tokio::fs::File::from_std(original.file);
    if let Some(parts) = plan.parts.take() {
        return plan.reply(parts.send(file));
    }
    let length = if let Some((a, b)) = plan.span() {
        file.seek(std::io::SeekFrom::Start(a))
            .await
            .map_err(|_| MISSING)?;
        b - a + 1
    } else {
        size
    };
    plan.reply(Body::from_stream(ReaderStream::with_capacity(
        file.take(length),
        CHUNK,
    )))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn bounded_ranges() {
        use Selection::*;
        let bad = Empty(StatusCode::RANGE_NOT_SATISFIABLE);
        assert_eq!(ranges("bytes=2-8", 5), One((2, 4)));
        assert_eq!(ranges("bytes=-3", 5), One((2, 4)));
        assert_eq!(ranges("bytes=1-", 5), One((1, 4)));
        assert_eq!(ranges("bytes=2-1", 5), bad);
        assert_eq!(ranges("bytes=0-1,4-5", 5), Parts(vec![(0, 1), (4, 4)]));
        assert_eq!(ranges("bytes=0-1,9-20", 5), One((0, 1)));
        assert_eq!(ranges("bytes=-0", 5), bad);
        assert_eq!(ranges("bytes=0-", 0), bad);
        assert_eq!(ranges("bytes=0-,0-", 5), Full);
        assert_eq!(
            ranges(&format!("bytes={}", vec!["0-0"; 17].join(",")), 99),
            Full
        );
    }
    #[test]
    fn match_precedes_cache_and_range() {
        use Selection::*;
        let mut h = HeaderMap::new();
        let select = |header: &HeaderMap| choose(header, Some("\"good\""), Some(UNIX_EPOCH), 10);
        h.insert(header::RANGE, HeaderValue::from_static("bytes=1-2"));
        h.insert(header::IF_RANGE, HeaderValue::from_static("W/\"good\""));
        assert_eq!(select(&h), Full);
        h.insert(header::IF_RANGE, HeaderValue::from_static("\"good\""));
        assert_eq!(select(&h), One((1, 2)));
        h.insert(
            header::IF_NONE_MATCH,
            HeaderValue::from_static("\"old\", W/\"good\""),
        );
        assert_eq!(select(&h), Empty(StatusCode::NOT_MODIFIED));
        h.insert(header::IF_MATCH, HeaderValue::from_static("W/\"good\""));
        assert_eq!(select(&h), Empty(StatusCode::PRECONDITION_FAILED));
    }
}
