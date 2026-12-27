//! Public instance configuration. Only the operator's two validated image
//! URLs can enter the HTML. Never construct inline script or fetch an image.
use crate::config::setting;
use axum::{
    body::Bytes,
    extract::Request,
    http::{HeaderValue, StatusCode, header},
    response::{IntoResponse, Response},
};
use rustix::fs::{self, Mode, OFlags};
use sha2::{Digest, Sha256};
use std::{fs::File, io::Read, path::Path};
use url::Url;

type Checked<T> = std::result::Result<T, &'static str>;
const INVALID: &str = "Use a site-root image path or HTTPS URL without user information in service.customlogourl and service.customlogourldark.";
const INVALID_PAGE: &str =
    "Custom logos require a regular UTF-8 web/index.html build containing a closing head element.";
const MAX: u64 = 512 * 1024;
#[derive(Clone)]
pub(crate) struct Page {
    body: Bytes,
    tag: HeaderValue,
}

fn logo(value: &str) -> Checked<Option<String>> {
    if value.is_empty() {
        return Ok(None);
    }
    if value.len() > 2048
        || value.contains('\\')
        || value.chars().any(|c| c.is_control() || c.is_whitespace())
    {
        return Err(INVALID);
    }
    let local = value.starts_with('/') && !value.starts_with("//");
    let parsed = if local {
        Url::parse(&format!("https://app.invalid{value}"))
    } else {
        Url::parse(value)
    }
    .map_err(|_| INVALID)?;
    if parsed.scheme() != "https"
        || parsed.host().is_none()
        || !parsed.username().is_empty()
        || parsed.password().is_some()
        || parsed.path().starts_with("//")
    {
        return Err(INVALID);
    }
    // Preserve schemes and path encoding after URL parser canonicalization.
    let source = if local {
        &parsed[url::Position::BeforePath..]
    } else {
        parsed.as_str()
    };
    Ok(Some(
        source
            .replace('&', "&amp;")
            .replace('"', "&quot;")
            .replace('<', "&lt;")
            .replace('>', "&gt;")
            .replace('\'', "&#39;"),
    ))
}
fn configured() -> Checked<[Option<String>; 2]> {
    Ok([
        logo(&setting("SERVICE_CUSTOMLOGOURL", ""))?,
        logo(&setting("SERVICE_CUSTOMLOGOURLDARK", ""))?,
    ])
}

pub(crate) fn validate() -> Checked<()> {
    configured().map(drop)
}

impl Page {
    pub(crate) fn load(root: Option<&Path>) -> Checked<Option<Self>> {
        let urls = configured()?;
        if urls.iter().all(Option::is_none) {
            return Ok(None);
        }
        let Some(root) = root else {
            return Err("Set ASTERING_WEB_ROOT to apply custom logos to a web build.");
        };
        let raw = fs::open(
            root.join("index.html"),
            OFlags::RDONLY | OFlags::CLOEXEC | OFlags::NOFOLLOW | OFlags::NONBLOCK,
            Mode::empty(),
        )
        .map_err(|_| INVALID_PAGE)?;
        let file = File::from(raw);
        if !file.metadata().is_ok_and(|m| m.is_file() && m.len() <= MAX) {
            return Err(INVALID_PAGE);
        }
        let mut html = String::new();
        file.take(MAX + 1)
            .read_to_string(&mut html)
            .map_err(|_| INVALID_PAGE)?;
        Self::render(html, urls).map(Some)
    }

    fn render(mut html: String, urls: [Option<String>; 2]) -> Checked<Self> {
        if html.len() as u64 > MAX {
            return Err(INVALID_PAGE);
        }
        let pos = html.find("</head>").ok_or(INVALID_PAGE)?;
        let mut meta = String::new();
        for (tone, url) in ["light", "dark"].into_iter().zip(urls) {
            if let Some(url) = url {
                meta.push_str(&format!(
                    "<meta name=\"astering-logo-{tone}\" content=\"{url}\">"
                ));
            }
        }
        html.insert_str(pos, &meta);
        let tag = format!("W/\"{}\"", hex::encode(Sha256::digest(html.as_bytes())))
            .parse()
            .map_err(|_| INVALID_PAGE)?;
        Ok(Self {
            body: Bytes::from(html),
            tag,
        })
    }

    pub(super) fn serve(&self, request: &Request) -> Response {
        let hit = request
            .headers()
            .get_all(header::IF_NONE_MATCH)
            .iter()
            .filter_map(|v| v.to_str().ok())
            .flat_map(|v| v.split(','))
            .map(str::trim)
            .any(|tag| tag == "*" || tag == self.tag);
        let mut response = if hit {
            StatusCode::NOT_MODIFIED.into_response()
        } else {
            (
                [(header::CONTENT_TYPE, "text/html; charset=utf-8")],
                self.body.clone(),
            )
                .into_response()
        };
        response
            .headers_mut()
            .insert(header::ETAG, self.tag.clone());
        response
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn public_resource_urls_only_and_configuration_aware_revalidation() {
        for value in [
            "javascript:x",
            "data:image/svg+xml,test",
            "https://u:pw@test.test/logo",
            "http://test.test/icon",
            "//elsewhere.test/img",
            "/foo/..//elsewhere",
            "/\\server",
            "/a\nb",
        ] {
            assert!(logo(value).is_err());
        }
        let url = logo("/assets/test.svg?x=3&y='item'").unwrap().unwrap();
        assert!(url.contains("&amp;") && !url.contains('\''));
        let one = Page::render("<head></head>".into(), [Some(url.clone()), None]).unwrap();
        let other = Page::render("<head></head>".into(), [None, Some(url)]).unwrap();
        assert_ne!(one.tag, other.tag);
        let request = Request::builder()
            .header(header::IF_NONE_MATCH, one.tag.clone())
            .body(axum::body::Body::empty())
            .unwrap();
        assert_eq!(one.serve(&request).status(), StatusCode::NOT_MODIFIED);
        assert_eq!(other.serve(&request).status(), StatusCode::OK)
    }
}
