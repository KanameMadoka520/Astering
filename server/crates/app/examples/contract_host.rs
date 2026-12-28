//! Offline HTTP contract host for tools/rewrite/provider_contract.py.
//! Links the regular application library. Never package this example with
//! the server. It accepts synthetic credentials and a disposable lab DB only.
#![forbid(unsafe_code)]
use astering::{Application, Config, ProviderConnector};
use astering_agent_runtime::async_trait;
use reqwest::{Client, Method, RequestBuilder, Url};
use std::{env, net::Ipv4Addr, sync::Arc};

struct LocalPeer {
    http: Client,
    port: u16,
}

#[async_trait]
impl ProviderConnector for LocalPeer {
    async fn prepare(&self, method: Method, url: Url) -> Option<RequestBuilder> {
        if url.scheme() != "https"
            || url.port().is_some()
            || !url.username().is_empty()
            || url.password().is_some()
            || url.fragment().is_some()
        {
            return None;
        }
        let host = url.domain()?;
        match (method.as_str(), host) {
            (
                "GET",
                "api.unsplash.com"
                | "images.unsplash.com"
                | "views.unsplash.com"
                | "graph.microsoft.com"
                | "api.trello.com"
                | "api.todoist.com",
            )
            | ("POST", "api.todoist.com" | "login.microsoftonline.com") => {}
            _ => return None,
        }
        let path = &url[url::Position::BeforePath..];
        Some(self.http.request(
            method,
            format!("http://127.0.0.1:{}/{host}{path}", self.port),
        ))
    }
}

fn lab() -> Option<u16> {
    let get = |key| env::var(key).ok();
    let db = Url::parse(&get("DATABASE_URL")?).ok()?;
    let tag = db.path().strip_prefix("/rehearsal_")?.strip_suffix("_a")?;
    if db.scheme() != "postgres"
        || db.username() != "lab"
        || !db.host_str()?.parse::<Ipv4Addr>().ok()?.is_private()
        || db.port() != Some(5432)
        || db.query().is_some()
        || tag.len() != 12
        || !tag.bytes().all(|b| b.is_ascii_hexdigit())
    {
        return None;
    }
    for key in [
        "BACKGROUNDS_PROVIDERS_UNSPLASH_ACCESSTOKEN",
        "MIGRATION_MICROSOFTTODO_CLIENTSECRET",
        "MIGRATION_TODOIST_CLIENTSECRET",
        "MIGRATION_TRELLO_KEY",
    ] {
        if env::var(format!("ASTERING_{key}")).ok()? != "synthetic-only" {
            return None;
        }
    }
    env::args()
        .nth(1)?
        .parse::<u16>()
        .ok()
        .filter(|n| *n >= 1024)
}

#[tokio::main(flavor = "multi_thread", worker_threads = 2)]
async fn main() -> Result<(), &'static str> {
    let port = lab().ok_or("Requires a disposable provider lab")?;
    let cfg = Config::load()?;
    if cfg.address.ip() != Ipv4Addr::LOCALHOST || cfg.address.port() < 1024 {
        return Err("Loopback listener required");
    }
    let socket = tokio::net::TcpListener::bind(cfg.address)
        .await
        .map_err(|_| "Cannot listen")?;
    let http = Client::builder()
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .map_err(|_| "Cannot build the loopback client")?;
    let app = Application::connect_with_providers(cfg, Arc::new(LocalPeer { http, port })).await?;
    axum::serve(socket, app.routes())
        .with_graceful_shutdown(async {
            if let Ok(mut stop) =
                tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate())
            {
                stop.recv().await;
            }
        })
        .await
        .map_err(|_| "Serving failed")?;
    app.close().await;
    Ok(())
}
