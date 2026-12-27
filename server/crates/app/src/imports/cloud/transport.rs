//! All normal requests go through the public HTTPS transport. Only the test
//! binary has a per-registry adapter to the synthetic provider on loopback.
use super::{RequestBuilder, Result, UPSTREAM, Url};
use astering_agent_runtime::{checked_get, checked_post};

#[derive(Clone, Copy, Default)]
pub(super) struct Transport {
    #[cfg(test)]
    pub(super) fixture: Option<std::net::SocketAddr>,
}

impl Transport {
    pub(super) async fn get(self, url: Url) -> Result<RequestBuilder> {
        #[cfg(test)]
        if let Some(addr) = self.fixture {
            return Self::local(addr, url, reqwest::Method::GET);
        }
        checked_get(url).await.map_err(|_| UPSTREAM)
    }

    pub(super) async fn post(self, url: Url) -> Result<RequestBuilder> {
        #[cfg(test)]
        if let Some(addr) = self.fixture {
            return Self::local(addr, url, reqwest::Method::POST);
        }
        checked_post(url).await.map_err(|_| UPSTREAM)
    }

    #[cfg(test)]
    fn local(
        addr: std::net::SocketAddr,
        url: Url,
        method: reqwest::Method,
    ) -> Result<RequestBuilder> {
        assert!(addr.ip().is_loopback());
        assert_eq!(url.scheme(), "https");
        assert!(url.username().is_empty() && url.password().is_none() && url.fragment().is_none());
        let client = reqwest::Client::builder()
            .no_proxy()
            .redirect(reqwest::redirect::Policy::none())
            .build()
            .unwrap();
        let host = url.host_str().ok_or(UPSTREAM)?;
        Ok(client.request(
            method,
            format!("http://{addr}/{host}{}", &url[url::Position::BeforePath..]),
        ))
    }
}
