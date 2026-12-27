//! Only the administrator-configured endpoint receives SigV4 headers. Never
//! follow redirects or source credentials from the host or metadata service.
use super::*;
use aws_sigv4::http_request::{
    PayloadChecksumKind, PercentEncodingMode, SignableBody, SignableRequest, SigningParams,
    SigningSettings, UriPathNormalizationMode, sign,
};
use aws_sigv4::sign::v4;
use std::time::SystemTime;
use tokio_util::io::ReaderStream;

impl Bucket {
    pub(super) async fn request(
        &self,
        id: i64,
        method: Method,
        upload: Option<(tokio::fs::File, i64)>,
        tag: Option<header::HeaderValue>,
        span: Option<(u64, u64)>,
    ) -> Result<reqwest::Response> {
        if id <= 0 {
            return Err(STORAGE);
        }
        let url = self.base.join(&id.to_string()).map_err(|_| STORAGE)?;
        let mut request = self
            .client
            .request(method, url)
            .build()
            .map_err(|_| STORAGE)?;
        let body = if let Some((mut file, bytes)) = upload {
            let hash = if self.unsigned {
                SignableBody::UnsignedPayload
            } else {
                let mut sha = Sha256::new();
                let mut buffer = vec![0u8; 128 * 1024];
                loop {
                    let n = file.read(&mut buffer).await.map_err(|_| STORAGE)?;
                    if n == 0 {
                        break;
                    }
                    sha.update(&buffer[..n]);
                }
                file.rewind().await.map_err(|_| STORAGE)?;
                SignableBody::Precomputed(format!("{:x}", sha.finalize()))
            };
            request.headers_mut().insert(
                header::CONTENT_LENGTH,
                header::HeaderValue::from(bytes as u64),
            );
            request
                .headers_mut()
                .insert(header::IF_NONE_MATCH, header::HeaderValue::from_static("*"));
            *request.body_mut() = Some(reqwest::Body::wrap_stream(ReaderStream::new(file)));
            hash
        } else {
            SignableBody::Bytes(&[])
        };
        if let Some((from, to)) = span {
            let val = header::HeaderValue::from_str(&format!("bytes={from}-{to}"))
                .map_err(|_| STORAGE)?;
            request.headers_mut().insert(header::RANGE, val);
        }
        if let Some(tag) = tag {
            request.headers_mut().insert(header::IF_MATCH, tag);
        }
        self.signed(request, body).await
    }

    pub(super) async fn list_first(&self) -> Result<reqwest::Response> {
        let request = self
            .client
            .get(self.bucket_url.clone())
            .query(&[("list-type", "2"), ("max-keys", "1")])
            .build()
            .map_err(|_| STORAGE)?;
        self.signed(request, SignableBody::Bytes(&[])).await
    }

    pub(super) async fn signed(
        &self,
        mut request: reqwest::Request,
        body: SignableBody<'_>,
    ) -> Result<reqwest::Response> {
        let mut opts = SigningSettings::default();
        opts.percent_encoding_mode = PercentEncodingMode::Single;
        opts.uri_path_normalization_mode = UriPathNormalizationMode::Disabled;
        opts.payload_checksum_kind = PayloadChecksumKind::XAmzSha256;
        let credential = self.credentials.clone().into();
        let params: SigningParams<'_> = v4::SigningParams::builder()
            .identity(&credential)
            .region(&self.region)
            .name("s3")
            .time(SystemTime::now())
            .settings(opts)
            .build()
            .map_err(|_| STORAGE)?
            .into();
        let headers = request
            .headers()
            .iter()
            .map(|(name, val)| Ok((name.as_str(), val.to_str().map_err(|_| STORAGE)?)))
            .collect::<Result<Vec<_>>>()?;
        let signable = SignableRequest::new(
            request.method().as_str(),
            request.url().as_str(),
            headers.into_iter(),
            body,
        )
        .map_err(|_| STORAGE)?;
        let (instructions, _) = sign(signable, &params).map_err(|_| STORAGE)?.into_parts();
        for (key, value) in instructions.headers() {
            let name = header::HeaderName::from_bytes(key.as_bytes()).map_err(|_| STORAGE)?;
            let mut val = header::HeaderValue::from_str(value).map_err(|_| STORAGE)?;
            val.set_sensitive(true);
            request.headers_mut().insert(name, val);
        }
        self.client.execute(request).await.map_err(|_| BUSY)
    }
}
