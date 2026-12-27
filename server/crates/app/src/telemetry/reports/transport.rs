use super::{Incident, Origin};
use reqwest::{
    RequestBuilder, StatusCode,
    header::{CONTENT_TYPE, HeaderMap, HeaderValue, RETRY_AFTER},
};
use serde_json::json;
use std::time::Duration;
use url::{Host, Url};
use uuid::Uuid;

// Never derive Debug or retain the private component of a legacy DSN.
pub(super) struct Destination {
    endpoint: Url,
    auth: HeaderValue,
    #[cfg(test)]
    pub(super) fixture: Option<std::net::SocketAddr>,
}

fn segment(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 128
        && value
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'-' | b'_'))
}

impl Destination {
    pub(super) fn parse(text: &str) -> Option<Self> {
        if text.len() > 2048
            || text
                .bytes()
                .any(|b| b.is_ascii_control() || matches!(b, b' ' | b'\\'))
        {
            return None;
        }
        let mut endpoint = Url::parse(text).ok()?;
        let Host::Domain(host) = endpoint.host()? else {
            return None;
        };
        if endpoint.scheme() != "https"
            || !host.contains('.')
            || host.ends_with(".localhost")
            || host.ends_with(".local")
            || endpoint.fragment().is_some()
            || endpoint.query().is_some()
            || !segment(endpoint.username())
        {
            return None;
        }
        let mut parts = endpoint
            .path()
            .trim_matches('/')
            .split('/')
            .collect::<Vec<_>>();
        let project = parts.pop()?;
        if project.is_empty()
            || project.len() > 20
            || !project.bytes().all(|b| b.is_ascii_digit())
            || parts.iter().any(|p| !segment(p))
        {
            return None;
        }
        parts.push("api");
        parts.push(project);
        parts.push("envelope");
        let path = format!("/{}/", parts.join("/"));
        let mut auth = HeaderValue::from_str(&format!(
            "Sentry sentry_version=7, sentry_key={}, sentry_client=astering/{}",
            endpoint.username(),
            env!("CARGO_PKG_VERSION")
        ))
        .ok()?;
        auth.set_sensitive(true);
        endpoint.set_password(None).ok()?;
        endpoint.set_username("").ok()?;
        endpoint.set_path(&path);
        Some(Self {
            endpoint,
            auth,
            #[cfg(test)]
            fixture: None,
        })
    }

    async fn request(&self) -> Option<RequestBuilder> {
        #[cfg(test)]
        if let Some(addr) = self.fixture {
            assert!(addr.ip().is_loopback());
            return Some(
                reqwest::Client::builder()
                    .no_proxy()
                    .redirect(reqwest::redirect::Policy::none())
                    .build()
                    .ok()?
                    .post(format!("http://{addr}{}", self.endpoint.path())),
            );
        }
        // Per-delivery resolution and public-address pinning. Never forward
        // ingestion credentials via ambient proxies or HTTP redirects.
        astering_agent_runtime::checked_post(self.endpoint.clone())
            .await
            .ok()
    }

    pub(super) async fn send(&self, event: &Incident) -> Option<Duration> {
        let res = self
            .request()
            .await?
            .header(CONTENT_TYPE, "application/x-sentry-envelope")
            .header("X-Sentry-Auth", self.auth.clone())
            .body(envelope(event))
            .send()
            .await
            .ok()?;
        backoff(res.status(), res.headers())
    }
}

fn envelope(item: &Incident) -> String {
    let (release, platform) = match item.origin {
        Origin::Server(..) => ("astering", "other"),
        Origin::Browser(..) => ("astering-frontend", "javascript"),
    };
    let id = Uuid::new_v4().simple().to_string();
    let first = json!({"event_id":id,"sent_at":chrono::Utc::now()});
    // Only the normalized status, method and router template, or a closed
    // browser category. No stack frames, host names, IDs, props or messages.
    let payload = json!({
        "event_id":id,"timestamp":item.at,"level":"error","platform":platform,
        "release":format!("{release}@{}",env!("CARGO_PKG_VERSION")),
        "message":item.origin.summary(),
    })
    .to_string();
    let meta = json!({"type":"event","length":payload.len(),"content_type":"application/json"});
    format!("{first}\n{meta}\n{payload}\n")
}

pub(super) fn backoff(code: StatusCode, h: &HeaderMap) -> Option<Duration> {
    let quota = h
        .get_all("x-sentry-rate-limits")
        .iter()
        .filter_map(|s| s.to_str().ok())
        .flat_map(|s| s.split(','))
        .filter_map(|s| {
            let mut fields = s.trim().split(':');
            let seconds = fields.next()?;
            let classes = fields.next()?;
            (classes.is_empty() || classes.split(';').any(|k| k == "error")).then_some(seconds)
        });
    let pause = quota
        .chain(h.get(RETRY_AFTER).and_then(|v| v.to_str().ok()))
        .filter_map(|s| s.parse::<f64>().ok())
        .filter(|s| s.is_finite() && *s >= 0.)
        .map(|s| Duration::from_secs(s.ceil().min(31536000.) as u64))
        .max();
    pause.or_else(|| {
        if code == StatusCode::TOO_MANY_REQUESTS {
            Some(Duration::from_secs(60))
        } else if code.is_success() {
            Some(Duration::ZERO)
        } else {
            None
        }
    })
}
