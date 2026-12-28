//! Outbound HTTP construction for the photo catalogue and cloud importers.
//! Authentication, OAuth state, parsing, quotas and storage remain in the
//! application. The executable never reads an adapter from settings or a URL.
use astering_agent_runtime::{async_trait, checked_get, checked_post};
use reqwest::{Method, RequestBuilder, Url};
use std::sync::Arc;

/// For trusted hosts embedding the Rust library. An adapter is as privileged
/// as the host: credentials may be added **after** it builds the request.
/// Implementations must reject unknown destinations, proxies and redirects.
/// Returning None refuses a request without a fallback to another transport.
#[async_trait]
pub trait ProviderConnector: Send + Sync {
    async fn prepare(&self, method: Method, url: Url) -> Option<RequestBuilder>;
}

#[derive(Clone, Default)]
pub(crate) struct Providers(pub(crate) Option<Arc<dyn ProviderConnector>>);

impl Providers {
    pub(crate) async fn get(&self, url: Url) -> Option<RequestBuilder> {
        match &self.0 {
            Some(client) => client.prepare(Method::GET, url).await,
            None => checked_get(url).await.ok(),
        }
    }

    pub(crate) async fn post(&self, url: Url) -> Option<RequestBuilder> {
        match &self.0 {
            Some(client) => client.prepare(Method::POST, url).await,
            None => checked_post(url).await.ok(),
        }
    }
}
