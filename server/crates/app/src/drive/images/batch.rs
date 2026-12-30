//! A directory viewport often needs several images at once. Authorize a small
//! group in one transaction. Each part still comes from the same bounded
//! decoder as the single-file endpoint, never from an original upload.
use super::{Representation, Thumbnail, thumbnail};
use crate::drive::*;
use axum::{
    body::{Body, Bytes},
    http::header,
};
use futures_util::stream;
use std::convert::Infallible;

pub(in crate::drive) const ADVERTISEMENT: &str = "x-astering-drive-previews";
pub(in crate::drive) const BATCH: usize = 4;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(in crate::drive) struct Selection {
    ids: String,
    size: String,
}

impl Selection {
    fn parse(&self) -> Result<(Vec<i64>, u32)> {
        let width = match self.size.as_str() {
            "sm" => 100,
            "md" => 200,
            "lg" => 400,
            _ => return Err(Problem::invalid()),
        };
        let mut ids = Vec::with_capacity(BATCH);
        for id in self.ids.split(',') {
            if ids.len() == BATCH || id.len() > 19 || !id.as_bytes().iter().all(u8::is_ascii_digit)
            {
                return Err(Problem::invalid());
            }
            let n = id.parse::<i64>().map_err(|_| Problem::invalid())?;
            if n <= 0 || ids.contains(&n) {
                return Err(Problem::invalid());
            }
            ids.push(n);
        }
        Ok((ids, width))
    }
}

pub(in crate::drive) async fn get_many(
    State(app): State<Application>,
    actor: AccountActor,
    headers: HeaderMap,
    Query(selection): Query<Selection>,
) -> Result<Response> {
    let (ids, width) = selection.parse()?;
    let mut tx = actor.begin(&app).await?;
    // Private recycle-bin entries remain readable by their owner. A purge
    // claim, a missing item and a different owner's file all omit the part.
    let rows = sqlx::query_as::<_, Personal>(const_str::concat!(
        FILES,
        " AND d.file_id=ANY($2) AND NOT d.purging ORDER BY d.file_id"
    ))
    .bind(actor.id())
    .bind(&ids)
    .fetch_all(&mut *tx)
    .await?;
    tx.commit().await?;
    if rows.is_empty() {
        return Err(MISSING);
    }
    let mut images = Vec::with_capacity(rows.len());
    for row in rows {
        let id = row.file.id;
        // Serial within a group. Concurrent requests share the existing
        // image slot and waiter limits, including for remote originals.
        match thumbnail(&app.0.drive, row.file, width, Representation::Preview).await {
            Ok((tag, thumb)) => images.push((id, tag, thumb)),
            Err(Problem::Request(StatusCode::SERVICE_UNAVAILABLE, _, _)) if images.is_empty() => {
                return Err(BUSY);
            }
            Err(_) => continue,
        }
    }
    if images.is_empty() {
        return Err(NO_PREVIEW);
    }
    multipart(&headers, actor.id(), ids.len(), images)
}

// Use FormData so the browser can hand each part to an image element as a
// Blob, without JSON/Base64, a custom binary codec or an all-or-nothing sheet.
// An incomplete set cannot validate a previous complete set, even with "*".
fn multipart(
    request: &HeaderMap,
    uid: i64,
    count: usize,
    images: Vec<(i64, String, Thumbnail)>,
) -> Result<Response> {
    let complete = images.len() == count;
    let mut digest = Sha256::new();
    digest.update(b"drive-preview-set-v1");
    digest.update(uid.to_be_bytes());
    for (id, tag, _) in &images {
        digest.update(id.to_be_bytes());
        digest.update((tag.len() as u64).to_be_bytes());
        digest.update(tag.as_bytes());
    }
    let boundary = format!("as-{:x}", digest.finalize());
    let tag = format!("\"{boundary}\"");
    let mut reply = if complete && blob::matches_tag(request, &tag) {
        StatusCode::NOT_MODIFIED.into_response()
    } else {
        let mut chunks = Vec::with_capacity(3 * images.len() + 1);
        for (id, _, thumb) in images {
            let mime = thumb.mime;
            let name = match mime {
                "image/jpeg" => "preview.jpg",
                "image/png" => "preview.png",
                "image/gif" => "preview.gif",
                _ => return Err(NO_PREVIEW),
            };
            chunks.push(Bytes::from(format!(
                "--{boundary}\r\nContent-Disposition: form-data; name=\"{id}\"; filename=\"{name}\"\r\nContent-Type: {mime}\r\n\r\n"
            )));
            chunks.push(thumb.data);
            chunks.push(Bytes::from_static(b"\r\n"));
        }
        chunks.push(Bytes::from(format!("--{boundary}--\r\n")));
        let stream = stream::iter(chunks.into_iter().map(Ok::<_, Infallible>));
        Body::from_stream(stream).into_response()
    };
    let headers = reply.headers_mut();
    headers.insert(
        header::CONTENT_TYPE,
        HeaderValue::from_str(&format!("multipart/form-data; boundary={boundary}"))
            .map_err(|_| STORAGE)?,
    );
    headers.insert(
        header::VARY,
        HeaderValue::from_static("Authorization, Cookie"),
    );
    if complete {
        headers.insert(
            header::ETAG,
            HeaderValue::from_str(&tag).map_err(|_| STORAGE)?,
        );
        headers.insert(
            header::CACHE_CONTROL,
            HeaderValue::from_static("private, no-cache"),
        );
    } else {
        headers.insert(
            header::CACHE_CONTROL,
            HeaderValue::from_static("private, no-store"),
        );
    }
    Ok(reply)
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::body::to_bytes;

    fn select(ids: &str, size: &str) -> Selection {
        Selection {
            ids: ids.to_owned(),
            size: size.to_owned(),
        }
    }

    fn image(id: i64, stamp: &str) -> (i64, String, Thumbnail) {
        (
            id,
            stamp.into(),
            Thumbnail {
                data: Bytes::from_static(&[0x01, 0x02, 0xff]),
                mime: "image/png",
            },
        )
    }

    #[test]
    fn small_unique_groups_only() {
        assert_eq!(
            select("1,2,43,9", "lg").parse().unwrap(),
            (vec![1, 2, 43, 9], 400)
        );
        for ids in [
            "",
            ",",
            "1,",
            "-1",
            "0",
            "1,1",
            "01,1",
            "+1",
            "1,2,3,4,5",
            "9223372036854775808",
        ] {
            assert!(select(ids, "sm").parse().is_err());
        }
        assert!(select("1", "xl").parse().is_err());
    }

    #[tokio::test]
    async fn validation_is_bound_to_owner_and_every_original() {
        let mut h = HeaderMap::new();
        let reply = multipart(&h, 8, 2, vec![image(2, "one"), image(3, "two")]).unwrap();
        assert_eq!(reply.status(), StatusCode::OK);
        assert_eq!(reply.headers()[header::VARY], "Authorization, Cookie");
        assert_eq!(reply.headers()[header::CACHE_CONTROL], "private, no-cache");
        let validator = reply.headers()[header::ETAG].clone();
        let body = to_bytes(reply.into_body(), 1024).await.unwrap();
        assert!(body.windows(8).any(|s| s == b"name=\"2\""));
        assert!(body.windows(8).any(|s| s == b"name=\"3\""));
        h.insert(header::IF_NONE_MATCH, validator);
        let same = multipart(&h, 8, 2, vec![image(2, "one"), image(3, "two")]).unwrap();
        assert_eq!(same.status(), StatusCode::NOT_MODIFIED);
        assert!(to_bytes(same.into_body(), 1).await.unwrap().is_empty());
        for (uid, tag) in [(7, "two"), (8, "replaced")] {
            let response = multipart(&h, uid, 2, vec![image(2, "one"), image(3, tag)]).unwrap();
            assert_eq!(response.status(), StatusCode::OK);
        }
        h.insert(header::IF_NONE_MATCH, HeaderValue::from_static("*"));
        let partial = multipart(&h, 8, 2, vec![image(2, "one")]).unwrap();
        assert_eq!(partial.status(), StatusCode::OK);
        assert!(!partial.headers().contains_key(header::ETAG));
        assert_eq!(
            partial.headers()[header::CACHE_CONTROL],
            "private, no-store"
        );
        let body = to_bytes(partial.into_body(), 1024).await.unwrap();
        assert!(!body.windows(8).any(|s| s == b"name=\"3\""));
    }

    #[tokio::test]
    async fn multipart_carries_animated_gif_parts() {
        let reply = multipart(
            &HeaderMap::new(),
            8,
            1,
            vec![(
                2,
                "animated".into(),
                Thumbnail {
                    data: Bytes::from_static(b"GIF89a-test"),
                    mime: "image/gif",
                },
            )],
        )
        .unwrap();
        let body = to_bytes(reply.into_body(), 1024).await.unwrap();
        let body = std::str::from_utf8(&body).unwrap();
        assert!(body.contains(r#"filename="preview.gif""#));
        assert!(body.contains("Content-Type: image/gif\r\n\r\nGIF89a-test"));
    }
}
