//! Compatibility with the .81 Prometheus endpoint. No tenant, path, user,
//! team or database identifier may become a label.
use super::{ConfigResult, flag};
use crate::{Application, config::setting};
use axum::{
    Router,
    extract::State,
    http::{HeaderMap, StatusCode, header},
    response::{IntoResponse, Response},
    routing::get,
};
use base64::{Engine as _, engine::general_purpose::STANDARD};
use ring::hmac;
use sqlx::PgPool;
use std::{
    collections::HashMap,
    fmt::Write as _,
    sync::{
        Mutex,
        atomic::{AtomicU64, Ordering::Relaxed},
    },
    time::{Duration, Instant},
};
use zeroize::Zeroizing;
const WINDOW: Duration = Duration::from_secs(30);
const CAP: usize = 65_536;
const NAMES: [&str; 6] = [
    "project_count",
    "user_count",
    "task_count",
    "team_count",
    "files_count",
    "attachments_count",
];
const COUNTS: &str = "SELECT
 (SELECT count(*) FROM projects),
 (SELECT count(*) FROM users),
 (SELECT count(*) FROM tasks WHERE deleted_at IS NULL),
 (SELECT count(*) FROM teams),
 (SELECT count(*) FROM files),
 (SELECT count(*) FROM task_attachments)";
type Counts = (i64, i64, i64, i64, i64, i64);

#[derive(Default)]
struct Activity {
    last: HashMap<i64, Instant>,
    swept: Option<Instant>,
}
impl Activity {
    fn add(&mut self, actor: i64, now: Instant) {
        if self
            .swept
            .is_none_or(|t| now.saturating_duration_since(t) >= Duration::from_secs(5))
        {
            self.last
                .retain(|_, t| now.saturating_duration_since(*t) < WINDOW);
            self.swept = Some(now)
        }
        if self.last.len() < CAP || self.last.contains_key(&actor) {
            self.last.insert(actor, now);
        }
    }
    fn count(&self, now: Instant) -> (usize, usize) {
        let mut users = 0;
        let mut shares = 0;
        for (&actor, &seen) in &self.last {
            if now.saturating_duration_since(seen) < WINDOW {
                if actor < 0 { shares += 1 } else { users += 1 }
            }
        }
        (users, shares)
    }
}

pub(crate) struct Metrics {
    key: hmac::Key,
    expected: hmac::Tag,
    active: Mutex<Activity>,
    counts: tokio::sync::Mutex<Option<(Instant, Option<Counts>)>>,
    http: [AtomicU64; 6],
}
impl Metrics {
    fn new(secret: &str, user: &str, password: &str) -> ConfigResult<Self> {
        if user.trim().is_empty()
            || password.trim().is_empty()
            || user.contains(':')
            || user.len() > 128
            || password.len() > 512
            || user.chars().chain(password.chars()).any(char::is_control)
        {
            return Err(
                "Metrics require a Basic username and a nonempty password. Disable metrics.enabled to omit credentials.",
            );
        }
        let key = hmac::Key::new(hmac::HMAC_SHA256, secret.as_bytes());
        let credentials = Zeroizing::new(format!("{user}:{password}"));
        let expected = hmac::sign(&key, credentials.as_bytes());
        Ok(Self {
            key,
            expected,
            active: Mutex::default(),
            counts: tokio::sync::Mutex::default(),
            http: Default::default(),
        })
    }
    pub(crate) fn load(secret: &str) -> ConfigResult<Option<Self>> {
        if flag("METRICS_PPROF", false)? {
            return Err("Disable metrics.pprof. Go profiling endpoints are unavailable in Rust.");
        }
        if !flag("METRICS_ENABLED", false)? {
            return Ok(None);
        }
        let pass = Zeroizing::new(setting("METRICS_PASSWORD", ""));
        Self::new(secret, &setting("METRICS_USERNAME", ""), &pass).map(Some)
    }
    fn allowed(&self, headers: &HeaderMap) -> bool {
        let mut all = headers.get_all(header::AUTHORIZATION).iter();
        let Some((kind, encoded)) = all
            .next()
            .and_then(|h| h.to_str().ok())
            .and_then(|s| s.split_once(' '))
        else {
            return false;
        };
        if all.next().is_some() || !kind.eq_ignore_ascii_case("Basic") || encoded.len() > 1024 {
            return false;
        }
        let Ok(raw) = STANDARD.decode(encoded).map(Zeroizing::new) else {
            return false;
        };
        hmac::verify(&self.key, &raw, self.expected.as_ref()).is_ok()
    }
    pub(super) fn record(&self, status: StatusCode, id: Option<i64>) {
        let class = usize::from(status.as_u16() / 100);
        self.http[class.min(5)].fetch_add(1, Relaxed);
        if let Some(id) = id
            && let Ok(mut active) = self.active.lock()
        {
            active.add(id, Instant::now());
        }
    }

    async fn cached(&self, pool: &PgPool) -> Option<Counts> {
        // Serialize refreshes. Failed scrapes must never publish bogus zeros
        // or repeatedly queue a count on an overloaded database.
        let mut cache = self.counts.lock().await;
        if let Some((deadline, value)) = *cache
            && deadline > Instant::now()
        {
            return value;
        }
        let fetch = async {
            let mut tx = pool.begin().await.ok()?;
            sqlx::query("SET LOCAL statement_timeout = '4s'")
                .execute(&mut *tx)
                .await
                .ok()?;
            let counts = sqlx::query_as::<_, Counts>(COUNTS)
                .fetch_one(&mut *tx)
                .await
                .ok()?;
            tx.commit().await.ok()?;
            Some(counts)
        };
        let value = tokio::time::timeout(Duration::from_secs(5), fetch)
            .await
            .ok()
            .flatten();
        let lifetime = if value.is_some() {
            WINDOW
        } else {
            Duration::from_secs(5)
        };
        *cache = Some((Instant::now() + lifetime, value));
        value
    }

    async fn render(&self, pool: &PgPool) -> Option<String> {
        let (p, u, t, g, f, a) = self.cached(pool).await?;
        let mut text = String::with_capacity(1500);
        for (name, n) in NAMES.into_iter().zip([p, u, t, g, f, a]) {
            writeln!(text, "# TYPE vikunja_{name} gauge\nvikunja_{name} {n}").ok()?;
        }
        let (users, shares) = self.active.lock().ok()?.count(Instant::now());
        for (key, n) in [("users", users), ("link_shares", shares)] {
            writeln!(
                text,
                "# TYPE vikunja_active_{key} gauge\nvikunja_active_{key} {n}"
            )
            .ok()?;
        }
        let open = pool.size();
        let idle = pool.num_idle() as u32;
        for (key, n) in [
            ("max_open_connections", pool.options().get_max_connections()),
            ("open_connections", open),
            ("in_use_connections", open.saturating_sub(idle)),
            ("idle_connections", idle),
        ] {
            writeln!(
                text,
                "# TYPE go_sql_{key} gauge\ngo_sql_{key}{{db_name=\"postgres\"}} {n}"
            )
            .ok()?;
        }
        text.push_str("# TYPE astering_http_responses_total counter\n");
        for (code, v) in self.http.iter().enumerate().skip(1) {
            writeln!(
                text,
                "astering_http_responses_total{{class=\"{code}xx\"}} {}",
                v.load(Relaxed)
            )
            .ok()?;
        }
        writeln!(
            text,
            "# TYPE astering_log_dropped_total counter\nastering_log_dropped_total {}",
            super::output::dropped()
        )
        .ok()?;
        Some(text)
    }
}

pub(crate) fn routes(app: &Application) -> Router<Application> {
    if app.0.metrics.is_some() {
        Router::new().route("/metrics", get(scrape))
    } else {
        Router::new()
    }
}
async fn scrape(State(app): State<Application>, headers: HeaderMap) -> Response {
    let Some(metrics) = app.0.metrics.as_ref() else {
        return StatusCode::NOT_FOUND.into_response();
    };
    if !metrics.allowed(&headers) {
        return (
            StatusCode::UNAUTHORIZED,
            [(header::WWW_AUTHENTICATE, "Basic realm=\"Metrics\"")],
        )
            .into_response();
    }
    match metrics.render(&app.0.pool).await {
        Some(text) => (
            [(
                header::CONTENT_TYPE,
                "text/plain; version=0.0.4; charset=utf-8",
            )],
            text,
        )
            .into_response(),
        None => StatusCode::SERVICE_UNAVAILABLE.into_response(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::http::HeaderValue;
    #[test]
    fn auth_is_mandatory_and_rejects_duplicate_values() {
        assert!(Metrics::new("x", "guest", "").is_err());
        assert!(Metrics::new("x", "", "pass").is_err());
        let m = Metrics::new("x", "reader", "code:2").unwrap();
        let mut h = HeaderMap::new();
        assert!(!m.allowed(&h));
        let auth =
            HeaderValue::from_str(&format!("Basic {}", STANDARD.encode("reader:code:2"))).unwrap();
        h.insert(header::AUTHORIZATION, auth.clone());
        assert!(m.allowed(&h));
        h.append(header::AUTHORIZATION, auth);
        assert!(!m.allowed(&h));
    }
    #[test]
    fn distinguishes_links_and_users_and_expires_exactly_at_thirty_seconds() {
        let mut set = Activity::default();
        let now = Instant::now();
        set.add(12, now);
        set.add(-12, now);
        set.add(12, now + Duration::from_secs(1));
        assert_eq!(set.count(now + Duration::from_secs(29)), (1, 1));
        assert_eq!(set.count(now + WINDOW), (1, 0));
        assert_eq!(set.count(now + WINDOW + Duration::from_secs(1)), (0, 0));
    }
}
