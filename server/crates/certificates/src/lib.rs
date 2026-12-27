#![forbid(unsafe_code)]
//! Optional single-origin HTTPS for deployments without an upstream terminator.
//! No startup, issuance or credentials when disabled. No plaintext application
//! traffic while waiting for the initial certificate.
mod cache;
mod listener;
mod order;
mod signing;

use axum::Router;
use axum::serve::ListenerExt;
use cache::Cache;
use listener::{Challenge, Handshake};
use signing::Active;
use std::{future::Future, net::SocketAddr, path::PathBuf, sync::Arc, time::Duration};
use tokio::{net::TcpListener, sync::watch};
use url::Url;
type Result<T> = std::result::Result<T, &'static str>;

pub struct Policy {
    domain: String,
    origin: String,
    contact: String,
    files: PathBuf,
    renew: Duration,
}
pub struct Https {
    policy: Policy,
    socket: TcpListener,
    http: Option<TcpListener>,
    cache: Cache,
}
impl Policy {
    pub fn new(public_url: &str, email: &str, renew: Duration, files: PathBuf) -> Result<Self> {
        const INVALID: &str = "AutoTLS requires one HTTPS public URL with a DNS name.";
        let origin = Url::parse(public_url).map_err(|_| INVALID)?;
        let domain = origin.domain().ok_or(INVALID)?;
        if origin.scheme() != "https"
            || !origin.username().is_empty()
            || origin.password().is_some()
            || origin.fragment().is_some()
            || origin.query().is_some()
            || !domain.contains('.')
            || domain.len() > 253
            || domain.split('.').any(|p| {
                p.is_empty()
                    || p.len() > 63
                    || p.starts_with('-')
                    || p.ends_with('-')
                    || p.bytes().any(|b| !b.is_ascii_alphanumeric() && b != b'-')
            })
        {
            return Err(INVALID);
        }
        if !email_address::EmailAddress::is_valid(email)
            || !email.is_ascii()
            || email
                .bytes()
                .any(|b| b.is_ascii_control() || matches!(b, b'?' | b'#' | b'%' | b' '))
        {
            return Err("Configure a valid AutoTLS contact email address.");
        }
        let renew = if renew.is_zero() {
            Duration::from_secs(30 * 86400)
        } else {
            renew
        };
        Ok(Self {
            domain: domain.into(),
            origin: origin.origin().ascii_serialization(),
            contact: format!("mailto:{email}"),
            renew,
            files: std::path::absolute(files).map_err(|_| "Invalid AutoTLS storage root.")?,
        })
    }
    pub async fn bind(self, addr: SocketAddr) -> Result<Https> {
        if addr.port() == 80 {
            return Err("The AutoTLS service port cannot be the HTTP challenge port.");
        }
        let cache = Cache::open(&self)?;
        let socket = TcpListener::bind(addr)
            .await
            .map_err(|_| "Cannot bind HTTPS listener")?;
        let http = TcpListener::bind(SocketAddr::new(addr.ip(), 80)).await.ok();
        if http.is_none() {
            tracing::warn!("HTTP challenge listener unavailable, using TLS-ALPN-01 only");
        }
        Ok(Https {
            policy: self,
            socket,
            http,
            cache,
        })
    }
}
impl Https {
    pub async fn serve(
        self,
        router: Router,
        shutdown: impl Future<Output = ()> + Send + 'static,
    ) -> std::io::Result<()> {
        self.run(router, shutdown, order::Authority::public()).await
    }
    async fn run(
        self,
        router: Router,
        shutdown: impl Future<Output = ()> + Send + 'static,
        authority: order::Authority,
    ) -> std::io::Result<()> {
        let Self {
            policy,
            socket,
            http,
            cache,
        } = self;
        let tls_only = http.is_none();
        let name = Arc::<str>::from(policy.domain.as_str());
        let (supply, active) = watch::channel::<Option<Active>>(None);
        let (provide, current) = watch::channel::<Option<Challenge>>(None);
        let origin = Arc::<str>::from(policy.origin.as_str());
        let tls = Handshake::new(socket, name.clone(), active, current.clone());
        let server = axum::serve(
            tls.tap_io(|_| {}),
            router.into_make_service_with_connect_info::<SocketAddr>(),
        )
        .with_graceful_shutdown(shutdown);
        tokio::select! {
            result=std::future::IntoFuture::into_future(server)=>result,
            _=listener::http(http,name,origin,current)=> Err(std::io::Error::other("HTTP challenge listener stopped")),
            _=order::maintain(authority,policy,cache,tls_only,supply,provide)=> Err(std::io::Error::other("AutoTLS renewal stopped")),
        }
    }
}

#[cfg(test)]
mod tests;
