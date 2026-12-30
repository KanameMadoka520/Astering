#![forbid(unsafe_code)]
//! Stateless model adapters and policy for the Astering Agent. A host owns
//! authentication, persistence and access to domain data. No process-wide user
//! registry, default credential or shared message cache is used here.
mod discovery;
pub use discovery::list_models;
pub mod mcp;
mod operator;
mod policy;
mod protocol;
pub mod speech;
mod transport;
pub mod trusted_models;
pub mod trusted_planka;
pub use async_trait::async_trait;
pub use policy::*;
pub use protocol::{Answer, Call, Function, Message, Picture, Usage};
use thiserror::Error;
pub use transport::{
    Gateway, Network, Provider, ResponseDiagnostics, SearchProvider, SearchReport, Source,
    checked_get, checked_planka_logout, checked_post, private_root_certificate, validate_query,
    webhook_request,
};

#[derive(Clone, Copy, Debug, Error, Eq, PartialEq)]
pub enum Failure {
    #[error("PROVIDER_CONTEXT_OVERFLOW")]
    Context,
    #[error("INVALID_SETTINGS")]
    Invalid,
    #[error("CONNECTION_UNAVAILABLE")]
    Unavailable,
    #[error("PROVIDER_DESTINATION_DENIED")]
    Destination,
    #[error("PROVIDER_UNREACHABLE")]
    Transport,
    #[error("PROVIDER_HTTP_{0}")]
    Http(u16),
    #[error("PROVIDER_HTTP_{0}")]
    Credential(u16),
    #[error("PROVIDER_RESPONSE_INVALID")]
    Malformed,
    #[error("PROVIDER_STREAM_INTERRUPTED")]
    Interrupted,
    #[error("OUTPUT_LIMIT")]
    Limit,
    #[error("PROVIDER_RESPONSE_TOO_LARGE")]
    Oversize,
}
type Result<T> = std::result::Result<T, Failure>;
mod engine;
pub use engine::{
    ChildAccess, ContextPolicy, Execution, Review, State, Step, prompt, version_summary,
    visible_tools,
};
