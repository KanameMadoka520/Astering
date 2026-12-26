use std::{
    collections::HashMap,
    net::{IpAddr, Ipv4Addr, SocketAddr},
    sync::Mutex,
    time::{Duration, Instant},
};

use axum::{
    Json,
    extract::{ConnectInfo, Request, State},
    http::{StatusCode, header},
    middleware::Next,
    response::{IntoResponse, Response},
};
use chrono::Utc;
use serde_json::json;

use crate::{Api, AuthError};

/// Per-minute IP budgets remain active independently of global rate limiting.
/// Kept separate so ordinary refreshes cannot starve the login flow.
#[derive(Clone, Copy)]
pub struct RateLimits {
    pub credentials: u32,
    pub refresh: u32,
}

impl Default for RateLimits {
    fn default() -> Self {
        Self {
            credentials: 10,
            refresh: 60,
        }
    }
}

#[derive(Clone, Copy, Hash, PartialEq, Eq)]
pub(super) enum Kind {
    Credentials,
    Calendar,
    Refresh,
}

pub(super) struct Throttle {
    limits: RateLimits,
    windows: Mutex<Windows>,
}

struct Windows {
    last_sweep: Instant,
    records: HashMap<(Kind, IpAddr), Window>,
}

#[derive(Copy, Clone)]
struct Window {
    end: Instant,
    hits: u32,
}

const PERIOD: Duration = Duration::from_secs(60);
const MAX_BUCKETS: usize = 65_536;

impl Throttle {
    pub fn new(limits: RateLimits) -> Self {
        Self {
            limits,
            windows: Mutex::new(Windows {
                last_sweep: Instant::now(),
                records: HashMap::new(),
            }),
        }
    }

    pub(super) fn calendar(&self, peer: IpAddr) -> Result<(), AuthError> {
        let (window, limit) = self.reserve((Kind::Calendar, peer), Instant::now())?;
        (window.hits <= limit).then_some(()).ok_or(AuthError::RATE)
    }

    fn reserve(&self, key: (Kind, IpAddr), now: Instant) -> Result<(Window, u32), AuthError> {
        let limit = match key.0 {
            Kind::Credentials | Kind::Calendar => self.limits.credentials,
            Kind::Refresh => self.limits.refresh,
        };
        let mut state = self.windows.lock().map_err(|_| AuthError::INTERNAL)?;
        if now.duration_since(state.last_sweep) >= PERIOD {
            state.records.retain(|_, window| window.end > now);
            state.last_sweep = now;
        }
        if state.records.len() >= MAX_BUCKETS && !state.records.contains_key(&key) {
            return Err(AuthError::RATE);
        }
        let fresh = Window {
            end: now + PERIOD,
            hits: 0,
        };
        let window = state.records.entry(key).or_insert(fresh);
        if window.end <= now {
            *window = fresh;
        }
        window.hits = window.hits.saturating_add(1);
        Ok((*window, limit))
    }
}

pub(super) async fn guard(
    State((api, kind)): State<(Api, Kind)>,
    request: Request,
    next: Next,
) -> Result<Response, AuthError> {
    let source = request
        .extensions()
        .get::<ConnectInfo<SocketAddr>>()
        .map_or(Ipv4Addr::UNSPECIFIED.into(), |peer| {
            peer.0.ip().to_canonical()
        });
    let now = Instant::now();
    let (window, limit) = api.throttle.reserve((kind, source), now)?;
    let seconds = window.end.duration_since(now).as_secs();
    let reset = Utc::now().timestamp().saturating_add_unsigned(seconds);
    let mut response = if window.hits > limit {
        let mut out = (
            StatusCode::TOO_MANY_REQUESTS,
            Json(json!({"message":"Too Many Requests"})),
        )
            .into_response();
        out.headers_mut()
            .insert(header::RETRY_AFTER, (seconds + 1).into());
        out
    } else {
        next.run(request).await
    };
    let headers = response.headers_mut();
    headers.insert("x-ratelimit-limit", limit.into());
    headers.insert(
        "x-ratelimit-remaining",
        limit.saturating_sub(window.hits).into(),
    );
    headers.insert("x-ratelimit-reset", reset.into());
    Ok(response)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn separate_windows_and_expiry() {
        let throttle = Throttle::new(RateLimits::default());
        let a = IpAddr::V4(Ipv4Addr::LOCALHOST);
        let b = IpAddr::V4(Ipv4Addr::UNSPECIFIED);
        let now = Instant::now();
        for hits in 1..=11 {
            let (window, limit) = throttle.reserve((Kind::Credentials, a), now).unwrap();
            assert_eq!(window.hits, hits);
            assert_eq!(limit, 10);
        }
        assert_eq!(throttle.reserve((Kind::Refresh, a), now).unwrap().0.hits, 1);
        assert_eq!(
            throttle
                .reserve((Kind::Credentials, b), now)
                .unwrap()
                .0
                .hits,
            1
        );
        assert_eq!(
            throttle
                .reserve((Kind::Credentials, a), now + PERIOD)
                .unwrap()
                .0
                .hits,
            1
        );
    }
}
