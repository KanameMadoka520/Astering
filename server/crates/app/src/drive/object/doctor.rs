//! A doctor canary never occupies a numeric original or a preview key.
use super::{Bucket, Result, STORAGE, legacy_previews};
use aws_sigv4::http_request::SignableBody;
use reqwest::{Method, Request, Response, StatusCode, header};
use std::time::Duration;
use tokio::time::timeout;

const STEP: Duration = Duration::from_secs(8);
const VERSION: &str = "x-amz-version-id";

struct Canary<'a> {
    key: &'a str,
    bytes: &'a [u8],
    version: Option<String>,
}

impl Canary<'_> {
    fn failure(&self, cause: &str, cleanup: &str) -> String {
        let version = self.version.as_ref().map_or_else(String::new, |version| {
            let encoded: String =
                url::form_urlencoded::byte_serialize(version.as_bytes()).collect();
            format!(" version_id_urlencoded={encoded}")
        });
        format!(
            "S3 {cause}. key_suffix={}{version} cleanup={cleanup}",
            self.key
        )
    }
}

fn etag(response: &Response) -> Option<header::HeaderValue> {
    response
        .headers()
        .get(header::ETAG)
        .filter(|value| value.to_str().is_ok_and(legacy_previews::strong))
        .cloned()
}

fn version(response: &Response) -> std::result::Result<Option<String>, &'static str> {
    response
        .headers()
        .get(VERSION)
        .map(|value| {
            value
                .to_str()
                .ok()
                .filter(|v| {
                    !v.is_empty() && v.len() <= 1024 && v.bytes().all(|b| b.is_ascii_graphic())
                })
                .map(str::to_owned)
                .ok_or("invalid storage version ID")
        })
        .transpose()
}

impl Bucket {
    pub(in crate::drive) async fn probe_write(&self) -> std::result::Result<(), String> {
        let key = format!(".astering-doctor-{}", uuid::Uuid::new_v4());
        let nonce = uuid::Uuid::new_v4();
        let mut canary = Canary {
            key: &key,
            bytes: nonce.as_bytes(),
            version: None,
        };
        let (tag, write_issue) = match timeout(STEP, self.put_canary(&canary)).await {
            Ok(Ok(response)) if response.status().is_success() => {
                canary.version =
                    version(&response).map_err(|why| canary.failure(why, "unconfirmed"))?;
                (etag(&response), None)
            }
            Ok(Ok(response)) if rejected(response.status()) => {
                return Err(canary.failure(
                    &format!("PUT rejected (HTTP {})", response.status().as_u16()),
                    "not_created",
                ));
            }
            Ok(Ok(response)) => (
                None,
                Some(format!("PUT returned HTTP {}", response.status().as_u16())),
            ),
            Ok(Err(_)) => (None, Some("PUT transport failed".into())),
            Err(_) => (None, Some("PUT timed out after 8 s".into())),
        };

        // A successful PUT's strong ETag proves which object may be removed
        // even when GET is denied or fails. After uncertain PUT, GET must
        // prove the private nonce before anything is removed.
        let read = match timeout(STEP, self.read_canary(&canary, tag.as_ref())).await {
            Ok(result) => result,
            Err(_) => Err("GET timed out after 8 s".into()),
        };
        let read_issue = read.as_ref().err().cloned();
        let tag = match read {
            Ok((tag, version)) => {
                canary.version = version;
                Some(tag)
            }
            Err(_) => tag,
        };
        let cause = match (write_issue, read_issue) {
            (Some(write), Some(read)) => Some(format!("{write}; {read}")),
            (issue @ Some(_), None) | (None, issue) => issue,
        };
        let Some(tag) = tag else {
            return Err(canary.failure(
                cause
                    .as_deref()
                    .unwrap_or("canary ownership could not be confirmed"),
                "unconfirmed",
            ));
        };
        let cleanup = match timeout(STEP, self.delete_canary(&canary, tag)).await {
            Ok(Ok(response))
                if matches!(response.status(), StatusCode::NO_CONTENT | StatusCode::OK) =>
            {
                None
            }
            Ok(Ok(response)) => Some(format!(
                "DELETE returned HTTP {}",
                response.status().as_u16()
            )),
            Ok(Err(_)) => Some("DELETE transport failed".into()),
            Err(_) => Some("DELETE timed out after 8 s".into()),
        };
        match (cause, cleanup) {
            (None, None) => Ok(()),
            (Some(cause), None) => Err(canary.failure(&cause, "removed")),
            (None, Some(cleanup)) => Err(canary.failure(&cleanup, "unconfirmed")),
            (Some(cause), Some(cleanup)) => {
                Err(canary.failure(&format!("{cause}; {cleanup}"), "unconfirmed"))
            }
        }
    }

    fn canary_request(&self, method: Method, canary: &Canary<'_>) -> Result<Request> {
        let mut url = self.base.join(canary.key).map_err(|_| STORAGE)?;
        if let Some(version) = &canary.version {
            url.query_pairs_mut().append_pair("versionId", version);
        }
        self.client
            .request(method, url)
            .build()
            .map_err(|_| STORAGE)
    }

    async fn put_canary(&self, canary: &Canary<'_>) -> Result<Response> {
        let mut request = self.canary_request(Method::PUT, canary)?;
        let headers = request.headers_mut();
        headers.insert(header::IF_NONE_MATCH, header::HeaderValue::from_static("*"));
        headers.insert(
            header::CONTENT_TYPE,
            header::HeaderValue::from_static("application/octet-stream"),
        );
        headers.insert(
            header::CONTENT_LENGTH,
            header::HeaderValue::from(canary.bytes.len()),
        );
        *request.body_mut() = Some(canary.bytes.to_vec().into());
        let payload = if self.unsigned {
            SignableBody::UnsignedPayload
        } else {
            SignableBody::Bytes(canary.bytes)
        };
        self.signed(request, payload).await
    }

    async fn read_canary(
        &self,
        canary: &Canary<'_>,
        expected: Option<&header::HeaderValue>,
    ) -> std::result::Result<(header::HeaderValue, Option<String>), String> {
        let mut request = self
            .canary_request(Method::GET, canary)
            .map_err(|_| "GET could not start")?;
        if let Some(tag) = expected {
            request.headers_mut().insert(header::IF_MATCH, tag.clone());
        }
        let mut response = self
            .signed(request, SignableBody::Bytes(&[]))
            .await
            .map_err(|_| "GET transport failed")?;
        if response.status() != StatusCode::OK {
            return Err(format!("GET returned HTTP {}", response.status().as_u16()));
        }
        let version = version(&response)?;
        if canary.version.is_some() && canary.version != version {
            return Err("GET returned a different version ID".into());
        }
        let tag = etag(&response).ok_or("GET returned no strong ETag")?;
        if expected.is_some_and(|expected| expected != tag) {
            return Err("GET returned a different ETag".into());
        }
        if response.content_length() != Some(canary.bytes.len() as u64) {
            return Err("GET readback length did not match".into());
        }
        let mut remaining = canary.bytes;
        while let Some(bytes) = response
            .chunk()
            .await
            .map_err(|_| "GET body transport failed")?
        {
            remaining = remaining
                .strip_prefix(bytes.as_ref())
                .ok_or("GET readback bytes did not match")?;
        }
        if !remaining.is_empty() {
            return Err("GET readback was incomplete".into());
        }
        Ok((tag, version))
    }

    async fn delete_canary(
        &self,
        canary: &Canary<'_>,
        tag: header::HeaderValue,
    ) -> Result<Response> {
        let mut request = self.canary_request(Method::DELETE, canary)?;
        request.headers_mut().insert(header::IF_MATCH, tag);
        self.signed(request, SignableBody::Bytes(&[])).await
    }
}

fn rejected(status: StatusCode) -> bool {
    matches!(
        status,
        StatusCode::BAD_REQUEST
            | StatusCode::UNAUTHORIZED
            | StatusCode::FORBIDDEN
            | StatusCode::NOT_FOUND
            | StatusCode::METHOD_NOT_ALLOWED
            | StatusCode::CONFLICT
            | StatusCode::PRECONDITION_FAILED
    )
}
