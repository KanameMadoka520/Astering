//! Only validated, public image URLs enter the HTML. The assistant appears
//! on signed-in pages, so its optional portrait must be a local static file.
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
fn portrait(value: &str) -> Checked<Option<String>> {
    if value.is_empty() {
        return Ok(None);
    }
    let Some((id, kind)) = value
        .strip_prefix("/images/icons/")
        .and_then(|s| s.rsplit_once('.'))
    else {
        return Err("Use a site-local file in /images/icons/ for service.assistantavatar.");
    };
    if !(1..=100).contains(&id.len())
        || !id
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'_' | b'-'))
        || !matches!(kind, "png" | "webp" | "jpg" | "jpeg")
    {
        return Err(
            "Use a PNG, WebP or JPEG file with a simple name in /images/icons/ for service.assistantavatar.",
        );
    }
    Ok(Some(value.to_owned()))
}

fn configured() -> Checked<[Option<String>; 3]> {
    Ok([
        logo(&setting("SERVICE_CUSTOMLOGOURL", ""))?,
        logo(&setting("SERVICE_CUSTOMLOGOURLDARK", ""))?,
        portrait(&setting("SERVICE_ASSISTANTAVATAR", ""))?,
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

    fn render(mut html: String, urls: [Option<String>; 3]) -> Checked<Self> {
        if html.len() as u64 > MAX {
            return Err(INVALID_PAGE);
        }
        let pos = html.find("</head>").ok_or(INVALID_PAGE)?;
        let mut meta = String::new();
        let names = ["logo-light", "logo-dark", "assistant-image"];
        for (name, url) in names.into_iter().zip(urls) {
            if let Some(url) = url {
                meta.push_str(&format!(
                    "<meta name=\"astering-{name}\" content=\"{url}\">"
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
        let one = Page::render("<head></head>".into(), [Some(url.clone()), None, None]).unwrap();
        let other = Page::render("<head></head>".into(), [None, Some(url), None]).unwrap();
        assert_ne!(one.tag, other.tag);
        let request = Request::builder()
            .header(header::IF_NONE_MATCH, one.tag.clone())
            .body(axum::body::Body::empty())
            .unwrap();
        assert_eq!(one.serve(&request).status(), StatusCode::NOT_MODIFIED);
        assert_eq!(other.serve(&request).status(), StatusCode::OK)
    }

    #[test]
    fn operator_portrait_is_public_local_and_part_of_the_html_validator() {
        assert_eq!(portrait(""), Ok(None));
        for value in [
            "https://cdn.invalid/a.png",
            "//other.invalid/a.png",
            "/images/not-served.jpg",
            "/images/icons/.png",
            "/images/icons/a.svg",
            "/images/icons/../a.gif",
            "/images/icons/a.png?x=3",
            "/images/icons/a/b.png",
            "/api/v2/drive/1.png",
            "/images/icons/a.png#x",
            "/images/icons/%2e.png",
        ] {
            assert!(portrait(value).is_err());
        }
        let render = |url| {
            Page::render("<head></head>".into(), [None, None, portrait(url).unwrap()]).unwrap()
        };
        let custom = render("/images/icons/companion_42-blue.webp");
        assert_ne!(custom.tag, render("").tag);
        assert_ne!(custom.tag, render("/images/icons/a.jpg").tag);
        assert!(std::str::from_utf8(&custom.body).unwrap().contains(
            r#"<meta name="astering-assistant-image" content="/images/icons/companion_42-blue.webp">"#
        ));
    }
}
