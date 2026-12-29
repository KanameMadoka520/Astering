//! One explicit creation intent. Callers must still authorize each attempt and
//! bind the key to their own authenticated principal and destination.
use axum::{
    Json,
    extract::Request,
    handler::Handler,
    http::{HeaderMap, StatusCode},
    middleware::{Next, from_fn},
    response::{IntoResponse, Response},
    routing::{MethodRouter, post},
};
use uuid::{Uuid, Variant, Version};

#[derive(Debug)]
pub struct InvalidCreationKey;

/// An old process may accept a POST while ignoring the key. Clients that need
/// confirmation use a dedicated path so even a downgrade between /info and
/// POST can never turn their submission into an unkeyed write.
pub fn confirmed_post<H, T, S>(handler: H) -> MethodRouter<S>
where
    H: Handler<T, S>,
    T: 'static,
    S: Clone + Send + Sync + 'static,
{
    post(handler).route_layer(from_fn(require_key))
}

async fn require_key(request: Request, next: Next) -> Response {
    // The original handler validates the UUID and rejects duplicate headers.
    // This guard only disallows the optional-key branch of that same handler.
    if !request.headers().contains_key("idempotency-key") {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({"code":0,"message":"creation_key_required"})),
        )
            .into_response();
    }
    next.run(request).await
}

pub fn creation_key(headers: &HeaderMap) -> Result<Option<Uuid>, InvalidCreationKey> {
    let mut keys = headers.get_all("idempotency-key").iter();
    let Some(value) = keys.next() else {
        return Ok(None);
    };
    if keys.next().is_some() || value.len() != 36 {
        return Err(InvalidCreationKey);
    }
    let id = Uuid::try_parse_ascii(value.as_bytes()).map_err(|_| InvalidCreationKey)?;
    if id.get_variant() != Variant::RFC4122 || id.get_version() != Some(Version::Random) {
        return Err(InvalidCreationKey);
    }
    Ok(Some(id))
}
