pub(crate) mod branding;
use axum::{
    Router,
    body::Body,
    extract::Request,
    http::{HeaderValue, StatusCode, Uri, header},
    middleware::{self, Next},
    response::{IntoResponse, Response},
};
use std::path::Path;
use tower_http::services::{ServeDir, ServeFile};

/// Accept Vite output only. URLs without a build fingerprint must revalidate.
fn hashed(path: &str) -> bool {
    let Some(name) = path.strip_prefix("/assets/") else {
        return false;
    };
    if name.contains('/') {
        return false;
    }
    let Some((stem, ext)) = name.rsplit_once('.') else {
        return false;
    };
    if !matches!(
        ext,
        "js" | "css" | "woff2" | "webp" | "png" | "avif" | "jpg" | "svg" | "wasm" | "glb"
    ) {
        return false;
    }
    stem.as_bytes().iter().rev().nth(8) == Some(&b'-')
        && stem
            .as_bytes()
            .iter()
            .rev()
            .take(8)
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'_' | b'-'))
}

async fn cache(request: Request<Body>, next: Next) -> Response {
    let path = request
        .extensions()
        .get::<axum::extract::OriginalUri>()
        .map_or_else(|| request.uri().path(), |raw| raw.0.path());
    let version = path == "/web-version.json";
    let fingerprinted = hashed(path);
    // Encodings are representations of an existing asset, not public paths.
    let asset = path.starts_with("/assets/");
    if asset && {
        let name = percent_encoding::percent_decode_str(path).decode_utf8_lossy();
        name.ends_with(".br") || name.ends_with(".gz")
    } {
        return (StatusCode::NOT_FOUND, [(header::CACHE_CONTROL, "no-store")]).into_response();
    }
    let mut result = next.run(request).await;
    let policy = if version
        || !(result.status().is_success() || result.status() == StatusCode::NOT_MODIFIED)
    {
        "no-store"
    } else if fingerprinted {
        "public, max-age=31536000, immutable"
    } else {
        "no-cache"
    };
    result
        .headers_mut()
        .insert(header::CACHE_CONTROL, HeaderValue::from_static(policy));
    if asset {
        // The outer compression layer skips pre-encoded responses and 304s.
        // Intermediaries must keep their identity/gzip/Brotli copies separate.
        result
            .headers_mut()
            .append(header::VARY, HeaderValue::from_static("Accept-Encoding"));
    }
    result
}

// No directory listing, API-to-index fallthrough, or probing arbitrary paths
// under the server's working directory. Static files are public build output.
pub fn attach(root: Router, dir: &Path, brand: Option<branding::Page>) -> Router {
    let assets = ServeDir::new(dir.join("assets"))
        .append_index_html_on_directories(false)
        .precompressed_br()
        .precompressed_gzip();
    let credits = ServeDir::new(dir.join("credits")).append_index_html_on_directories(false);
    let html = ServeFile::new(dir.join("index.html"));
    let fallback = move |uri: Uri, req: Request| {
        let mut html = html.clone();
        let brand = brand.clone();
        async move {
            let path = uri.path();
            if !matches!(
                *req.method(),
                axum::http::Method::GET | axum::http::Method::HEAD
            ) || path == "/api"
                || path.starts_with("/api/")
                || path == "/dav"
                || path.starts_with("/dav/")
                || path.starts_with("/assets/")
                || path.starts_with("/credits/")
                || path.contains('.')
            {
                return StatusCode::NOT_FOUND.into_response();
            }
            if let Some(page) = brand {
                return page.serve(&req);
            }
            match html.try_call(req).await {
                Ok(res) => res.into_response(),
                Err(_) => StatusCode::NOT_FOUND.into_response(),
            }
        }
    };
    let static_files = Router::new()
        .route_service(
            "/web-version.json",
            ServeFile::new(dir.join("web-version.json")),
        )
        .route_service("/favicon.ico", ServeFile::new(dir.join("favicon.ico")))
        .route_service(
            "/images/brand/logo-mono.svg",
            ServeFile::new(dir.join("images/brand/logo-mono.svg")),
        )
        .route_service("/sw.js", ServeFile::new(dir.join("sw.js")))
        .route_service(
            "/manifest.webmanifest",
            ServeFile::new(dir.join("manifest.webmanifest")),
        )
        .nest_service(
            "/images/icons",
            ServeDir::new(dir.join("images/icons")).append_index_html_on_directories(false),
        )
        .nest_service("/assets", assets)
        .nest_service("/credits", credits)
        .fallback(fallback)
        .layer(middleware::from_fn(cache));
    root.merge(static_files)
}
#[cfg(test)]
mod tests {
    use super::*;
    use axum::body::to_bytes;
    use tower::ServiceExt;

    #[tokio::test]
    async fn encoding_variants_use_the_same_asset_url() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("assets");
        std::fs::create_dir(&root).unwrap();
        // Use three distinct sentinel contents to verify selection. The
        // production byte-for-byte codec checks run on the actual Vite output.
        for suffix in ["", ".br", ".gz"] {
            std::fs::write(
                root.join(format!("index-AbCd1234.js{suffix}")),
                format!("body{suffix}"),
            )
            .unwrap();
        }
        std::fs::write(root.join("other-AbCd1234.css"), "legacy").unwrap();
        let app = attach(Router::new(), dir.path(), None)
            .layer(tower_http::compression::CompressionLayer::new());
        let request = |name: &str, encoding: &str| {
            app.clone().oneshot(
                Request::builder()
                    .uri(format!("/assets/{name}"))
                    .header(header::ACCEPT_ENCODING, encoding)
                    .body(Body::empty())
                    .unwrap(),
            )
        };
        for (accept, encoding, expected) in [
            ("br", Some("br"), "body.br"),
            ("gzip, br", Some("br"), "body.br"),
            ("gzip", Some("gzip"), "body.gz"),
            ("br;q=0, gzip;q=1", Some("gzip"), "body.gz"),
            ("identity", None, "body"),
            ("gzip;q=0, br;q=0", None, "body"),
        ] {
            let response = request("index-AbCd1234.js", accept).await.unwrap();
            let headers = response.headers();
            assert_eq!(response.status(), StatusCode::OK);
            assert_eq!(
                headers
                    .get(header::CONTENT_ENCODING)
                    .map(|h| h.to_str().unwrap()),
                encoding
            );
            assert!(
                headers[header::CONTENT_TYPE]
                    .to_str()
                    .unwrap()
                    .contains("javascript")
            );
            assert_eq!(headers.get_all(header::VARY).iter().count(), 1);
            assert_eq!(headers[header::VARY], "Accept-Encoding");
            assert!(
                headers[header::CACHE_CONTROL]
                    .to_str()
                    .unwrap()
                    .contains("immutable")
            );
            assert_eq!(to_bytes(response.into_body(), 128).await.unwrap(), expected);
        }
        for name in [
            "index-AbCd1234.js.br",
            "index-AbCd1234.js.gz",
            "index-AbCd1234.js%2Ebr",
        ] {
            let response = request(name, "br").await.unwrap();
            assert_eq!(response.status(), StatusCode::NOT_FOUND);
            assert_eq!(response.headers()[header::CACHE_CONTROL], "no-store");
        }
        let legacy = request("other-AbCd1234.css", "br").await.unwrap();
        assert_eq!(to_bytes(legacy.into_body(), 128).await.unwrap(), "legacy");
    }

    #[test]
    fn only_hashed_assets_are_immutable() {
        for file in [
            "main.js",
            "/manifest.json",
            "/images/icons/icon-maskable.png",
            "/assets/nested/index-Abcd1234.js",
            "/assets/index-A3x.css",
            "/api/v2/tasks",
            "/assets/index-Abcd/123.css",
        ] {
            assert!(!super::hashed(file));
        }
        assert!(super::hashed("/assets/index-AbC_012-.css"));
    }
}
