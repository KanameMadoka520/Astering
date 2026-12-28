pub(crate) mod automations;
pub(crate) mod mcp;
mod query;
mod resources;
pub(crate) mod runs;
pub(crate) mod settings;
pub(crate) mod tools;
use crate::{Directory, Error, ListQuery, Owner};
use astering_agent_runtime::{Gateway, Network};
use astering_identity::{Identity, Principal};
use astering_partial::object::NamedJson;
use axum::{
    Extension, Json, Router,
    extract::{
        DefaultBodyLimit, Path, RawQuery, Request, State,
        rejection::{JsonRejection, PathRejection},
    },
    http::{HeaderValue, StatusCode, header},
    middleware::{self, Next},
    response::{IntoResponse, Response},
    routing::{get, post},
};
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::sync::Arc;
use tools::Tools;

type Body<T> = Result<NamedJson<T>, JsonRejection>;

// .81 sends null for some empty lists. Require named objects for actual entries.
fn records<'de, T: Deserialize<'de>, D: serde::Deserializer<'de>>(
    d: D,
) -> Result<Vec<T>, D::Error> {
    Ok(astering_partial::object::optional_array(d)?.unwrap_or_default())
}

// Runs flatten Options into the request while saved scenarios nest it.
fn named_options(value: &serde_json::Value) -> bool {
    value.is_object()
        && value
            .get("tool_modules")
            .is_none_or(serde_json::Value::is_object)
}

#[derive(Clone)]
struct Api {
    directory: Directory,
    identity: Identity,
    operators: Arc<Vec<i64>>,
    tools: Arc<dyn Tools>,
    gateway: Arc<dyn Gateway>,
    commands: runs::Ledger,
}

impl Api {
    fn success(&self, name: &str, body: impl Serialize) -> Response {
        #[derive(Serialize)]
        struct Envelope<T> {
            #[serde(rename = "$schema")]
            schema: String,
            #[serde(flatten)]
            body: T,
        }
        Json(Envelope {
            schema: self.identity.schema(name),
            body,
        })
        .into_response()
    }

    // .81 uses 201 for successful conversation commands except /read.
    fn created(&self, name: &str, body: impl Serialize) -> Response {
        let mut response = self.success(name, body);
        *response.status_mut() = StatusCode::CREATED;
        response
    }

    fn failure(&self, status: StatusCode, detail: &'static str) -> Response {
        let mut response = (
            status,
            Json(json!({
                "$schema": self.identity.schema("VikunjaErrorModel"),
                "title": status.canonical_reason().unwrap_or("Error"),
                "status": status.as_u16(),
                "detail": detail,
            })),
        )
            .into_response();
        response.headers_mut().insert(
            header::CONTENT_TYPE,
            HeaderValue::from_static("application/problem+json"),
        );
        response
    }

    fn error(&self, error: Error) -> Response {
        let (status, message) = match error {
            Error::Forbidden => (StatusCode::FORBIDDEN, "account_human_session_required"),
            Error::Missing => (StatusCode::NOT_FOUND, "Conversation or message not found."),
            Error::ReplyChanged => (StatusCode::CONFLICT, "conversation_reply_changed"),
            Error::Changed => (StatusCode::CONFLICT, "conversation_changed"),
            Error::InvalidAttachment => (StatusCode::UNPROCESSABLE_ENTITY, "invalid_attachment"),
            Error::Trashed => (StatusCode::CONFLICT, "attachment_trashed"),
            Error::InvalidMetadata => (
                StatusCode::BAD_REQUEST,
                "Enter a non-empty title up to 150 characters. A chat cannot be pinned and archived at the same time.",
            ),
            Error::Limit => (StatusCode::BAD_REQUEST, "conversation_limit"),
            Error::InvalidPage => (StatusCode::UNPROCESSABLE_ENTITY, "validation failed"),
            Error::Busy => (StatusCode::TOO_MANY_REQUESTS, "conversation_busy"),
            Error::Unknown => (
                StatusCode::SERVICE_UNAVAILABLE,
                "conversation_outcome_unknown",
            ),
            _ => (
                StatusCode::SERVICE_UNAVAILABLE,
                "conversation_storage_unavailable",
            ),
        };
        self.failure(status, message)
    }
}

impl Directory {
    /// Mount with Router::nest("/api/v2", directory.router(identity)).
    /// Never expose these operations via MCP or the agent's tool registry.
    pub fn router(&self, identity: Identity) -> Router {
        self.router_with_tools(identity, Arc::new(tools::Disabled))
    }
    pub fn router_with_tools(&self, identity: Identity, tools: Arc<dyn Tools>) -> Router {
        let operators = settings::service::operators();
        self.configured(identity, operators, tools, Arc::new(Network))
    }
    pub(crate) fn configured(
        &self,
        identity: Identity,
        operators: Vec<i64>,
        tools: Arc<dyn Tools>,
        gateway: Arc<dyn Gateway>,
    ) -> Router {
        runs::sweep_after_restart(self);
        let api = Api {
            operators: Arc::new(operators),
            tools,
            gateway,
            commands: Default::default(),
            directory: self.clone(),
            identity,
        };
        Router::new()
            .route("/ai/conversations", get(list))
            .merge(resources::routes())
            .merge(settings::routes())
            .merge(automations::routes())
            .merge(mcp::routes())
            .merge(runs::routes())
            .route(
                "/ai/conversations/{id}/read",
                post(mark_read).layer(DefaultBodyLimit::max(1024)),
            )
            .route_layer(middleware::from_fn_with_state(api.clone(), human_only))
            .layer(middleware::map_response(no_store))
            .with_state(api)
    }
}

async fn no_store(mut response: Response) -> Response {
    response
        .headers_mut()
        .entry(header::CACHE_CONTROL)
        .or_insert(HeaderValue::from_static("no-store"));
    response
}

async fn human_only(State(api): State<Api>, mut request: Request, next: Next) -> Response {
    let principal = match api.identity.authenticate(request.headers()).await {
        Ok(identity) => identity,
        Err(e) => return e.into_response(),
    };
    let Ok(owner) = Owner::new(principal.user_id.get()) else {
        return api.error(Error::Forbidden);
    };
    let headers = request.headers().clone();
    request.extensions_mut().insert((owner, principal));
    let response = next.run(request).await;
    // The session could be revoked while rebuilding or searching a large index.
    if let Err(e) = api.identity.authenticate(&headers).await {
        return e.into_response();
    }
    response
}

async fn list(
    State(api): State<Api>,
    Extension((owner, _)): Extension<(Owner, Principal)>,
    RawQuery(raw): RawQuery,
) -> Response {
    let Some(query) =
        query::conversations(raw.as_deref().unwrap_or_default(), api.directory.0.max_page)
    else {
        return api.error(Error::InvalidPage);
    };
    match api.directory.list(owner, query).await {
        Ok(mut page) => {
            for row in &mut page.items {
                row.running = api.directory.0.live.get(owner, row.id).is_some();
            }
            api.success("PaginatedConversationSummary", page)
        }
        Err(e) => api.error(e),
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Read {
    through_reply_id: String,
}

async fn mark_read(
    State(api): State<Api>,
    Extension((owner, principal)): Extension<(Owner, Principal)>,
    path: Result<Path<String>, PathRejection>,
    body: Body<Read>,
) -> Response {
    let id = resources::id_of(path);
    let Some(id) = id else {
        return api.failure(StatusCode::UNPROCESSABLE_ENTITY, "invalid conversation ID");
    };
    let through = match body {
        Ok(NamedJson(value)) if (1..=128).contains(&value.through_reply_id.chars().count()) => {
            value.through_reply_id
        }
        Err(e) if e.status() == StatusCode::PAYLOAD_TOO_LARGE => {
            return api.failure(StatusCode::PAYLOAD_TOO_LARGE, "request body too large");
        }
        _ => return api.failure(StatusCode::UNPROCESSABLE_ENTITY, "invalid read receipt"),
    };
    let access = resources::Access {
        identity: api.identity.clone(),
        principal,
    };
    let update = api
        .directory
        .edit(
            owner,
            id,
            move |record| record.mark_read(through),
            move || access.guard(),
            |record, _| record.receipt(),
        )
        .await;
    match update {
        Ok(receipt) => api.success("ConversationReadReceipt", receipt),
        Err(e) => api.error(e),
    }
}
