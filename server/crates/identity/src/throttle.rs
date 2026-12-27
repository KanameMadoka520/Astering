//! Independent, bounded admission windows shared by v1, v2 and non-API
//! endpoints. A receipt is never an identity or an authorization decision.
use crate::{Api, Identity};
use axum::{
    Json,
    extract::{ConnectInfo, Request, State},
    http::{HeaderValue, StatusCode, header},
    middleware::Next,
    response::{IntoResponse, Response},
};
use serde_json::json;
use std::{
    net::{IpAddr, Ipv4Addr, SocketAddr},
    sync::Arc,
};
mod alerts;
mod memory;
mod shared;

#[derive(Clone, Copy)]
pub struct RateLimits {
    pub credentials: u32,
    pub refresh: u32,
    pub basic: u32,
    pub global: u32,
    pub period: u32,
}

impl Default for RateLimits {
    fn default() -> Self {
        Self {
            credentials: 10,
            refresh: 60,
            basic: 10,
            global: 100,
            period: 60,
        }
    }
}

#[derive(Clone, Copy, Hash, Ord, PartialOrd, PartialEq, Eq)]
pub enum Kind {
    Credentials,
    Reauthentication(i64),
    AccountList,
    Refresh,
    Basic,
    PendingSocket,
    ActiveSocket(i64),
    PendingSpeech,
    ActiveSpeech(i64),
    GlobalUser(i64),
    GlobalIp,
}

#[derive(Clone, Copy, Hash, Ord, PartialOrd, PartialEq, Eq)]
struct Bucket(Kind, IpAddr);
impl Bucket {
    fn new(kind: Kind, source: IpAddr) -> Self {
        // A single account gets one budget across all devices and addresses.
        let ip = match kind {
            Kind::Reauthentication(_)
            | Kind::ActiveSocket(_)
            | Kind::ActiveSpeech(_)
            | Kind::GlobalUser(_) => IpAddr::V4(Ipv4Addr::UNSPECIFIED),
            _ => source.to_canonical(),
        };
        Self(kind, ip)
    }
    fn aligned(self) -> bool {
        matches!(
            self.0,
            Kind::Basic | Kind::PendingSocket | Kind::PendingSpeech
        )
    }
}

struct Rule {
    limit: u32,
    millis: u64,
}

impl RateLimits {
    fn rule(self, kind: Kind) -> Rule {
        let (limit, seconds) = match kind {
            Kind::Credentials | Kind::AccountList | Kind::PendingSocket | Kind::PendingSpeech => {
                (self.credentials, 60)
            }
            Kind::Reauthentication(_) => (10, 15 * 60),
            Kind::Refresh => (self.refresh, 60),
            Kind::ActiveSocket(_) | Kind::ActiveSpeech(_) => (60, 60),
            Kind::Basic => (self.basic, 60),
            Kind::GlobalUser(_) | Kind::GlobalIp => (self.global, self.period),
        };
        Rule {
            limit,
            millis: u64::from(seconds.max(1)) * 1000,
        }
    }
}

pub(super) struct Throttle {
    alerts: alerts::Local,
    limits: RateLimits,
    backend: Backend,
}
enum Backend {
    Local(memory::Windows),
    Shared(Box<shared::Store>),
}
impl Throttle {
    pub(super) fn new(limits: RateLimits) -> Self {
        Self {
            limits,
            alerts: alerts::Local::default(),
            backend: Backend::Local(memory::Windows::default()),
        }
    }
}

pub struct Receipt {
    counter: Arc<Throttle>,
    bucket: Bucket,
    until: u64,
    status: Status,
}
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Status {
    limit: u32,
    remaining: u32,
    reset: u64,
    retry: u64,
}
impl Status {
    pub(crate) fn annotate_denial(self, response: &mut Response) {
        response
            .headers_mut()
            .insert(header::RETRY_AFTER, self.retry.into());
        self.annotate(response);
    }
    pub fn annotate(self, response: &mut Response) {
        let headers = response.headers_mut();
        headers.insert("x-ratelimit-limit", self.limit.into());
        headers.insert("x-ratelimit-remaining", self.remaining.into());
        headers.insert("x-ratelimit-reset", self.reset.into());
    }
}

#[derive(Debug)]
pub enum Denial {
    Unavailable,
    Exhausted(Status),
}
impl IntoResponse for Denial {
    fn into_response(self) -> Response {
        let mut response = match self {
            Self::Exhausted(s) => {
                let mut out = (
                    StatusCode::TOO_MANY_REQUESTS,
                    Json(json!({"message":"Too Many Requests"})),
                )
                    .into_response();
                s.annotate_denial(&mut out);
                out
            }
            Self::Unavailable => (
                StatusCode::SERVICE_UNAVAILABLE,
                Json(json!({"message":"Request accounting is temporarily unavailable."})),
            )
                .into_response(),
        };
        response.headers_mut().insert(
            header::CACHE_CONTROL,
            HeaderValue::from_static("private, no-store"),
        );
        response
    }
}

struct Change {
    admitted: bool,
    remaining: u32,
    until: u64,
    now: u64,
}

impl Receipt {
    pub fn status(&self) -> Status {
        self.status
    }

    /// The caller can release a reservation once. Disconnects do not cancel
    /// the task after authentication has succeeded. Never debit a newer window.
    pub async fn refund(self) -> Result<(), Denial> {
        match &self.counter.backend {
            Backend::Local(windows) => windows.refund(self.bucket, self.until),
            Backend::Shared(_) => tokio::spawn(async move {
                let Backend::Shared(storage) = &self.counter.backend else {
                    return Err(Denial::Unavailable);
                };
                storage
                    .change(
                        self.bucket,
                        self.counter.limits.rule(self.bucket.0),
                        Some(self.until),
                    )
                    .await
                    .map(|_| ())
            })
            .await
            .map_err(|_| Denial::Unavailable)?,
        }
    }

    /// Only an admitted stream may trade its IP reservation for one account
    /// charge. Keep the two socket types, Basic auth and login independent.
    async fn transfer(self, expected: Kind, active: Kind) -> Result<(), Denial> {
        if self.bucket.0 != expected {
            return Err(Denial::Unavailable);
        }
        self.counter.take(active, self.bucket.1).await?;
        self.refund().await
    }
    pub async fn accept_speech(self, id: i64) -> Result<(), Denial> {
        if id <= 0 {
            return Err(Denial::Unavailable);
        }
        self.transfer(Kind::PendingSpeech, Kind::ActiveSpeech(id))
            .await
    }
    pub async fn accept_socket(self, id: i64) -> Result<(), Denial> {
        if id <= 0 {
            return Err(Denial::Unavailable);
        }
        self.transfer(Kind::PendingSocket, Kind::ActiveSocket(id))
            .await
    }
}

impl Throttle {
    async fn take(self: &Arc<Self>, kind: Kind, ip: IpAddr) -> Result<Receipt, Denial> {
        let bucket = Bucket::new(kind, ip);
        let rule = self.limits.rule(kind);
        let limit = rule.limit;
        let change = match &self.backend {
            Backend::Local(windows) => windows.take(bucket, rule)?,
            Backend::Shared(storage) => storage.change(bucket, rule, None).await?,
        };
        let reset = change.until / 1000;
        let status = Status {
            limit,
            remaining: change.remaining,
            reset,
            retry: reset.saturating_sub(change.now / 1000) + 1,
        };
        if !change.admitted {
            return Err(Denial::Exhausted(status));
        }
        Ok(Receipt {
            counter: Arc::clone(self),
            bucket,
            until: change.until,
            status,
        })
    }
}

impl Identity {
    pub fn with_redis_limits(mut self, client: redis::Client, namespace: &[u8]) -> Self {
        self.throttle = Arc::new(Throttle {
            limits: self.config.limits,
            alerts: alerts::Local::default(),
            backend: Backend::Shared(Box::new(shared::Store::new(client, namespace))),
        });
        self
    }
    pub async fn probe_limits(&self) -> Result<(), Denial> {
        if let Backend::Shared(storage) = &self.throttle.backend {
            storage.probe().await?;
        }
        Ok(())
    }
    pub async fn admit(&self, kind: Kind, ip: IpAddr) -> Result<Receipt, Denial> {
        self.throttle.take(kind, ip).await
    }
}

pub fn client_ip(request: &Request) -> IpAddr {
    request
        .extensions()
        .get::<ConnectInfo<SocketAddr>>()
        .map_or(Ipv4Addr::UNSPECIFIED.into(), |peer| {
            peer.0.ip().to_canonical()
        })
}

pub(super) async fn guard(
    State((api, kind)): State<(Api, Kind)>,
    request: Request,
    next: Next,
) -> Result<Response, Denial> {
    let payment = api.admit(kind, client_ip(&request)).await?;
    let mut response = next.run(request).await;
    if response.status() != StatusCode::TOO_MANY_REQUESTS
        || !response.headers().contains_key(header::RETRY_AFTER)
    {
        payment.status().annotate(&mut response);
    }
    Ok(response)
}
