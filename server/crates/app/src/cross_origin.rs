//! Explicit credentialed browser access. A forwarding header, an arbitrary
//! Origin or the request's Host can never add to the configured origins.
use crate::{Application, config::setting};
use axum::{
    extract::{Request, State},
    http::{HeaderMap, HeaderValue, Method, StatusCode, header},
    middleware::Next,
    response::{IntoResponse, Response},
};
use url::Url;

pub(crate) struct Origins {
    site: String,
    enabled: bool,
    exact: Vec<String>,
    ports: Vec<String>,
    max_age: u32,
}

const INVALID: &str = "Use explicit HTTP(S) origins in cors.origins, optional :* for port, no paths or global wildcard";
const METHODS: &str = "GET, HEAD, PUT, POST, PATCH, DELETE, OPTIONS";
const EXPOSE: &str = "Retry-After, X-RateLimit-Limit, X-RateLimit-Remaining, X-RateLimit-Reset, ETag, Content-Disposition, Content-Range, X-Max-Permission, X-Pagination-Total-Pages, X-Pagination-Result-Count, X-Astering-Background-ETag, X-Astering-Filter-Updated, X-Astering-Project-Updated, X-Astering-Task-Updated, X-Astering-Settings-Version, X-Astering-Gravatar, X-Astering-Unread, X-Astering-Drive-Index, X-Astering-Drive-Previews, X-Astering-Has-Next";
fn origin(input: &str) -> Option<Url> {
    if input.len() > 2048
        || input.contains(['@', '\\', '?', '#'])
        || !input.is_ascii()
        || input
            .bytes()
            .any(|b| b.is_ascii_whitespace() || b.is_ascii_control())
    {
        return None;
    }
    let (_, authority) = input.split_once("://")?;
    if authority.trim_end_matches('/').contains('/') {
        return None;
    }
    let parsed = Url::parse(input).ok()?;
    (matches!(parsed.scheme(), "http" | "https")
        && parsed.host_str().is_some()
        && parsed.path() == "/")
        .then_some(parsed)
}

fn single<'a>(headers: &'a HeaderMap, name: &'static str) -> Result<Option<&'a HeaderValue>, ()> {
    let mut values = headers.get_all(name).iter();
    let first = values.next();
    if values.next().is_some() {
        Err(())
    } else {
        Ok(first)
    }
}

impl Origins {
    pub(crate) fn load(public: &str) -> Result<Self, &'static str> {
        let site = Url::parse(public)
            .map_err(|_| "Invalid public address")?
            .origin()
            .ascii_serialization();
        let enabled = match setting("CORS_ENABLE", "true").as_str() {
            "1" | "true" => true,
            "0" | "false" => false,
            _ => return Err("Use true or false for cors.enable"),
        };
        let age = setting("CORS_MAXAGE", "0")
            .parse()
            .map_err(|_| "Use a nonnegative cors.maxage in seconds")?;
        Self::new(site, enabled, &setting("CORS_ORIGINS", ""), age)
    }
    fn new(site: String, enabled: bool, origins: &str, max_age: u32) -> Result<Self, &'static str> {
        let mut policy = Self {
            site,
            enabled,
            exact: Vec::new(),
            ports: Vec::new(),
            max_age,
        };
        for value in origins
            .split(|c: char| c == ',' || c.is_ascii_whitespace())
            .filter(|v| !v.is_empty())
        {
            if policy.ports.len() + policy.exact.len() >= 256 {
                return Err(INVALID);
            }
            if let Some(base) = value.strip_suffix(":*") {
                let url = origin(base)
                    .filter(|url| {
                        !base.contains('*')
                            && url.port().is_none()
                            && url.origin().ascii_serialization() == base
                    })
                    .ok_or(INVALID)?;
                policy.ports.push(url.origin().ascii_serialization());
            } else {
                let url = origin(value)
                    .filter(|_| !value.contains('*'))
                    .ok_or(INVALID)?;
                policy.exact.push(url.origin().ascii_serialization());
            }
        }
        Ok(policy)
    }

    pub(crate) fn describe(&self) -> String {
        if self.enabled {
            format!(
                "site and {} explicitly selected origins",
                self.exact.len() + self.ports.len()
            )
        } else {
            "disabled".to_owned()
        }
    }

    fn accepts(&self, value: &str) -> bool {
        if value == self.site {
            return true;
        }
        if !self.enabled {
            return false;
        }
        if self.exact.iter().any(|allowed| value == allowed) {
            return true;
        }
        if self.ports.is_empty() {
            return false;
        }
        let Some(mut url) = origin(value) else {
            return false;
        };
        // Require an actual browser serialization. In particular a candidate
        // may not append a username, path, textual port or another authority.
        if url.origin().ascii_serialization() != value || url.set_port(None).is_err() {
            return false;
        }
        let host = url.origin().ascii_serialization();
        self.ports.contains(&host)
    }

    pub(crate) fn accepts_mcp(&self, headers: &HeaderMap) -> bool {
        let Ok(site) = single(headers, "sec-fetch-site") else {
            return false;
        };
        let Ok(value) = single(headers, "origin") else {
            return false;
        };
        let Some(value) = value else {
            return site.is_none_or(|s| s == "same-origin" || s == "none");
        };
        let Ok(value) = value.to_str() else {
            return false;
        };
        if value == self.site && site.is_some_and(|s| s == "cross-site") {
            return false;
        }
        self.accepts(value)
    }

    fn allowed(&self, headers: &HeaderMap, path: &str) -> Option<HeaderValue> {
        if !self.enabled {
            return None;
        }
        let origin = single(headers, "origin").ok()??;
        let text = origin.to_str().ok()?;
        if text != self.site
            && (path == "/api/v2/user/account-sessions"
                || path.starts_with("/api/v2/user/account-sessions/")
                || matches!(
                    path,
                    "/api/v2/ws" | "/api/v1/ws" | "/api/v2/notes/live" | "/api/v2/ai/speech/live"
                ))
        {
            return None;
        }
        self.accepts(text).then(|| origin.clone())
    }
}

fn requested_headers(headers: &HeaderMap) -> Result<Option<HeaderValue>, ()> {
    let Some(value) = single(headers, "access-control-request-headers")? else {
        return Ok(None);
    };
    let text = value.to_str().map_err(|_| ())?;
    if text.len() > 2048 {
        return Err(());
    }
    for field in text.split(',') {
        let field = field.trim().to_ascii_lowercase();
        if !matches!(
            field.as_str(),
            "authorization"
                | "accept"
                | "content-type"
                | "content-language"
                | "cache-control"
                | "pragma"
                | "idempotency-key"
                | "if-match"
                | "if-none-match"
                | "if-unmodified-since"
                | "if-modified-since"
                | "range"
                | "last-event-id"
                | "mcp-protocol-version"
                | "mcp-session-id"
                | "x-requested-with"
                | "x-vikunja-format"
                | "x-vikunja-image-mode"
                | "x-astering-filter-updated"
                | "x-astering-project-updated"
                | "x-astering-task-updated"
                | "x-astering-settings-version"
                | "x-astering-profile-version"
                | "x-astering-stop-target"
                | "x-astering-mcp-revisions"
                | "x-astering-account-intent"
                | "x-astering-drive-index"
                | "x-astering-speech-binding"
                | "x-astering-catalog"
                | "x-astering-board"
                | "x-astering-list-order"
                | "x-astering-calendar-pages"
        ) {
            return Err(());
        }
    }
    Ok(Some(value.clone()))
}

fn preflight(req: &Request, age: u32) -> Option<Response> {
    let method = single(req.headers(), "access-control-request-method")
        .ok()??
        .to_str()
        .ok()?;
    if !METHODS.split(", ").any(|m| m == method) {
        return None;
    }
    let requested = requested_headers(req.headers()).ok()?;
    let mut response = StatusCode::NO_CONTENT.into_response();
    let h = response.headers_mut();
    h.insert(
        header::ACCESS_CONTROL_ALLOW_METHODS,
        HeaderValue::from_static(METHODS),
    );
    if let Some(requested) = requested {
        h.insert(header::ACCESS_CONTROL_ALLOW_HEADERS, requested);
    }
    if age != 0 {
        h.insert(header::ACCESS_CONTROL_MAX_AGE, age.into());
    }
    Some(response)
}

pub(crate) async fn handle(State(app): State<Application>, req: Request, next: Next) -> Response {
    apply(&app.0.origins, req, next).await
}

async fn apply(policy: &Origins, req: Request, next: Next) -> Response {
    let path = req.uri().path();
    // In particular, leave CalDAV OPTIONS and feed readers untouched.
    if !policy.enabled
        || !(path.starts_with("/api/v2/") || path.starts_with("/api/v1/") || path == "/health")
    {
        return next.run(req).await;
    }
    let mut origin = policy.allowed(req.headers(), path);
    let probe = req.method() == Method::OPTIONS
        && req
            .headers()
            .contains_key(header::ACCESS_CONTROL_REQUEST_METHOD);
    let mut response = if probe {
        match origin
            .as_ref()
            .and_then(|_| preflight(&req, policy.max_age))
        {
            Some(response) => response,
            None => {
                origin = None;
                StatusCode::FORBIDDEN.into_response()
            }
        }
    } else {
        next.run(req).await
    };
    let h = response.headers_mut();
    h.append(header::VARY, HeaderValue::from_static("Origin"));
    if probe {
        h.append(
            header::VARY,
            HeaderValue::from_static(
                "Access-Control-Request-Method, Access-Control-Request-Headers",
            ),
        );
        h.insert(
            header::CACHE_CONTROL,
            HeaderValue::from_static("private, no-store"),
        );
    }
    if let Some(origin) = origin {
        h.insert(header::ACCESS_CONTROL_ALLOW_ORIGIN, origin);
        h.insert(
            header::ACCESS_CONTROL_ALLOW_CREDENTIALS,
            HeaderValue::from_static("true"),
        );
        if !probe {
            h.append(
                header::ACCESS_CONTROL_EXPOSE_HEADERS,
                HeaderValue::from_static(EXPOSE),
            );
        }
    }
    response
}

#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    async fn composer_preconditions_do_not_grant_cors() {
        use axum::{Router, body::Body, middleware, routing::post};
        use std::sync::Arc;
        use tower::ServiceExt;
        const PATH: &str = "/api/v2/ai/conversations/8c72bc83-8332-4939-9b97-274bd0411933/messages";
        const SITE: &str = "https://self.test";
        const CLIENT: &str = "https://client.test";
        const HEADERS: &str = "Authorization, content-type, X-Astering-Settings-Version, X-Astering-Profile-Version, X-Astering-Stop-Target, x-astering-mcp-revisions, X-Astering-Drive-Index, X-Astering-Speech-Binding, X-Astering-Catalog, X-Astering-Calendar-Pages, X-Astering-Board, X-Astering-List-Order";
        async fn apply_test(
            State(policy): State<Arc<Origins>>,
            req: Request,
            next: Next,
        ) -> Response {
            apply(&policy, req, next).await
        }
        let policy = Arc::new(Origins::new(SITE.into(), true, CLIENT, 60).unwrap());
        // A successful preflight only permits the browser to send the
        // request. This protected handler still rejects an absent login.
        let router = Router::new()
            .route(PATH, post(|| async { StatusCode::UNAUTHORIZED }))
            .layer(middleware::from_fn_with_state(policy, apply_test));
        for (origin, fields, accepted) in [
            (SITE, HEADERS, true),
            (CLIENT, HEADERS, true),
            ("https://client.test.external.invalid", HEADERS, false),
            ("https://client.test:444", HEADERS, false),
            ("null", HEADERS, false),
            (CLIENT, "X-Astering-Profile-Version,X-Unknown", false),
        ] {
            let req = Request::builder()
                .method("OPTIONS")
                .uri(PATH)
                .header("origin", origin)
                .header("access-control-request-method", "POST")
                .header("access-control-request-headers", fields)
                .body(Body::empty())
                .unwrap();
            let response = router.clone().oneshot(req).await.unwrap();
            let h = response.headers();
            assert_eq!(h[header::CACHE_CONTROL], "private, no-store");
            if accepted {
                assert_eq!(response.status(), StatusCode::NO_CONTENT);
                assert_eq!(h[header::ACCESS_CONTROL_ALLOW_ORIGIN], origin);
                assert_eq!(h[header::ACCESS_CONTROL_ALLOW_HEADERS], fields);
                assert_eq!(h[header::ACCESS_CONTROL_ALLOW_CREDENTIALS], "true");
            } else {
                assert_eq!(response.status(), StatusCode::FORBIDDEN);
                assert!(!h.contains_key(header::ACCESS_CONTROL_ALLOW_ORIGIN));
                assert!(!h.contains_key(header::ACCESS_CONTROL_ALLOW_HEADERS));
            }
        }
        for (origin, allowed) in [(CLIENT, true), ("https://other.invalid", false)] {
            let req = Request::builder()
                .method("POST")
                .uri(PATH)
                .header("origin", origin)
                .header("x-astering-profile-version", "9")
                .header("x-astering-mcp-revisions", "[]")
                .body(Body::empty())
                .unwrap();
            let response = router.clone().oneshot(req).await.unwrap();
            assert_eq!(response.status(), StatusCode::UNAUTHORIZED);
            let h = response.headers();
            assert_eq!(h.contains_key(header::ACCESS_CONTROL_ALLOW_ORIGIN), allowed);
            assert_eq!(
                h.contains_key(header::ACCESS_CONTROL_EXPOSE_HEADERS),
                allowed
            );
            if allowed {
                let expose = h[header::ACCESS_CONTROL_EXPOSE_HEADERS].to_str().unwrap();
                assert!(expose.contains("X-Astering-Settings-Version"));
                assert!(expose.contains("X-Astering-Drive-Index"));
                assert!(expose.contains("X-Astering-Has-Next"));
                assert!(!expose.contains("Profile-Version") && !expose.contains("MCP-Revisions"));
            }
        }
    }

    #[test]
    fn exact_origin_or_validated_port_patterns_only() {
        let policy = Origins::new(
            "https://site.test".into(),
            true,
            "https://other.test, http://127.0.0.1:* https://[::1]:*",
            300,
        )
        .unwrap();
        for yes in [
            "https://other.test",
            "https://site.test",
            "http://127.0.0.1",
            "http://127.0.0.1:3800",
            "https://[::1]:9845",
        ] {
            assert!(policy.accepts(yes))
        }
        for no in [
            "https://other.test.evil",
            "http://127.0.0.1:3@other.test",
            "http://127.0.0.1:3/path",
            "http://127.0.0.1:bad",
            "http://127.0.0.1:3@evil.test",
            "null",
            "file://test",
            "https://site.test/..",
            "http://[::1]:9182",
        ] {
            assert!(!policy.accepts(no))
        }
        for bad in [
            "*",
            "https://web.test@evil.test",
            "https://*.test",
            "https://host.test:8080:*",
            "null",
            "https://ok.test/..",
        ] {
            assert!(Origins::new("https://site.test".into(), true, bad, 0).is_err())
        }
    }
    #[test]
    fn preflight_allows_creation_receipts_without_relaxing_other_headers() {
        let mut headers = HeaderMap::new();
        let name = "access-control-request-headers";
        headers.insert(name, "authorization, Idempotency-Key".parse().unwrap());
        assert!(requested_headers(&headers).unwrap().is_some());
        headers.insert(name, "idempotency-key, cookie".parse().unwrap());
        assert!(requested_headers(&headers).is_err());
    }

    #[test]
    fn no_cross_origin_device_secrets_or_conflicting_mcp_origins() {
        let policy = Origins::new("https://site.test".into(), true, "https://app.test", 5).unwrap();
        let mut headers = HeaderMap::new();
        assert!(policy.accepts_mcp(&headers));
        headers.insert("sec-fetch-site", "cross-site".parse().unwrap());
        assert!(!policy.accepts_mcp(&headers));
        headers.insert("origin", "https://app.test".parse().unwrap());
        assert!(policy.accepts_mcp(&headers));
        assert!(policy.allowed(&headers, "/api/v2/projects").is_some());
        assert!(
            policy
                .allowed(&headers, "/api/v2/user/account-sessions/switch")
                .is_none()
        );
        headers.append("origin", "https://site.test".parse().unwrap());
        assert!(!policy.accepts_mcp(&headers));
        assert!(policy.allowed(&headers, "/api/v2/projects").is_none());
    }
}
