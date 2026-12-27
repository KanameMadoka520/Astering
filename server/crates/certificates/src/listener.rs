use super::Active;
use axum::{
    body::Body,
    http::{Request, Response, StatusCode, header},
    serve::Listener,
};
use futures_util::{StreamExt, future::BoxFuture, stream::FuturesUnordered};
use hyper::{server::conn::http1, service::service_fn};
use hyper_util::rt::{TokioIo, TokioTimer};
use rustls::{ServerConfig, server::Acceptor};
use rustls_pki_types::UnixTime;
use std::{convert::Infallible, io, net::SocketAddr, sync::Arc, time::Duration};
use tokio::{
    net::{TcpListener, TcpStream},
    sync::watch::Receiver,
    time::timeout,
};
use tokio_rustls::{LazyConfigAcceptor, server::TlsStream};

#[derive(Clone)]
pub enum Challenge {
    Http { token: String, value: String },
    Alpn(Arc<ServerConfig>),
}
#[derive(Clone)]
struct Site {
    domain: Arc<str>,
    active: Receiver<Option<Active>>,
    challenge: Receiver<Option<Challenge>>,
}
impl Site {
    async fn handshake(&self, socket: TcpStream) -> Option<TlsStream<TcpStream>> {
        let start = LazyConfigAcceptor::new(Acceptor::default(), socket)
            .await
            .ok()?;
        let hello = start.client_hello();
        if !hello.server_name()?.eq_ignore_ascii_case(&self.domain) {
            return None;
        }
        let proof = hello.alpn().is_some_and(|mut list| {
            list.next() == Some(&b"acme-tls/1"[..]) && list.next().is_none()
        });
        let config = if proof {
            let Some(Challenge::Alpn(cert)) = self.challenge.borrow().clone() else {
                return None;
            };
            cert
        } else {
            let active = self.active.borrow().clone()?;
            if UnixTime::now().as_secs() >= active.expiry {
                return None;
            }
            active.config
        };
        let tls = start.into_stream(config).await.ok()?;
        // Never feed an ACME session into the application router.
        (!proof).then_some(tls)
    }
}
const TIME: Duration = Duration::from_secs(10);
type Ready = (TlsStream<TcpStream>, SocketAddr);
pub struct Handshake {
    tcp: TcpListener,
    site: Site,
    pending: FuturesUnordered<BoxFuture<'static, Option<Ready>>>,
}
impl Handshake {
    pub fn new(
        tcp: TcpListener,
        domain: Arc<str>,
        active: Receiver<Option<Active>>,
        challenge: Receiver<Option<Challenge>>,
    ) -> Self {
        Self {
            tcp,
            site: Site {
                domain,
                active,
                challenge,
            },
            pending: FuturesUnordered::new(),
        }
    }
}
impl Listener for Handshake {
    type Io = TlsStream<TcpStream>;
    type Addr = SocketAddr;
    fn local_addr(&self) -> io::Result<SocketAddr> {
        self.tcp.local_addr()
    }
    async fn accept(&mut self) -> Ready {
        loop {
            tokio::select! {
                Some(ready)=self.pending.next(), if !self.pending.is_empty()=>{
                    if let Some(io)=ready {return io}
                }
                (socket,addr)=Listener::accept(&mut self.tcp), if self.pending.len()<128=>{
                    let site=self.site.clone();
                    self.pending.push(Box::pin(async move{
                        let io=timeout(TIME,site.handshake(socket)).await.ok()??;
                        Some((io,addr))
                    }));
                }
            }
        }
    }
}

fn redirect<B>(
    req: Request<B>,
    domain: &str,
    origin: &str,
    current: &Receiver<Option<Challenge>>,
) -> Response<Body> {
    let mut reply = Response::new(Body::empty());
    let host = req
        .headers()
        .get(header::HOST)
        .and_then(|v| v.to_str().ok())
        .and_then(|s| s.parse::<axum::http::uri::Authority>().ok());
    if !host.is_some_and(|v| v.host().eq_ignore_ascii_case(domain) && !v.as_str().contains('@')) {
        *reply.status_mut() = StatusCode::MISDIRECTED_REQUEST;
    } else if !matches!(
        *req.method(),
        axum::http::Method::GET | axum::http::Method::HEAD
    ) {
        *reply.status_mut() = StatusCode::METHOD_NOT_ALLOWED;
    } else if let Some(path) = req
        .uri()
        .path()
        .strip_prefix("/.well-known/acme-challenge/")
    {
        if let Some(Challenge::Http { token, value }) = current.borrow().as_ref()
            && path == token
        {
            *reply.body_mut() = Body::from(value.clone());
            reply.headers_mut().insert(
                header::CONTENT_TYPE,
                header::HeaderValue::from_static("application/octet-stream"),
            );
        } else {
            *reply.status_mut() = StatusCode::NOT_FOUND;
        }
    } else {
        let path = req.uri().path_and_query().map_or("/", |v| v.as_str());
        if path.starts_with('/')
            && let Ok(v) = header::HeaderValue::from_str(&format!("{origin}{path}"))
        {
            *reply.status_mut() = StatusCode::PERMANENT_REDIRECT;
            reply.headers_mut().insert(header::LOCATION, v);
        } else {
            *reply.status_mut() = StatusCode::BAD_REQUEST;
        }
    }
    reply.headers_mut().insert(
        header::CACHE_CONTROL,
        header::HeaderValue::from_static("no-store"),
    );
    reply
}
pub async fn http(
    tcp: Option<TcpListener>,
    domain: Arc<str>,
    origin: Arc<str>,
    current: Receiver<Option<Challenge>>,
) {
    let Some(mut tcp) = tcp else {
        return std::future::pending().await;
    };
    let mut pending = FuturesUnordered::new();
    loop {
        tokio::select! {
            _=pending.next(), if !pending.is_empty()=>{}
            (io,_)=Listener::accept(&mut tcp), if pending.len()<64=>{
                let name=domain.clone();
                let base=origin.clone();
                let challenge=current.clone();
                pending.push(async move{
                    let service=service_fn(move |req| std::future::ready(Ok::<_,Infallible>(redirect(req,&name,&base,&challenge))));
                    let _=timeout(TIME,http1::Builder::new().timer(TokioTimer::new())
                        .header_read_timeout(TIME).keep_alive(false)
                        .serve_connection(TokioIo::new(io),service)).await;
                });
            }
        }
    }
}
