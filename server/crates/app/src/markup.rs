//! .81 Markdown is an opt-in representation of a closed set of rich fields.
//! All other API bodies (especially settings and credentials) are opaque.
use crate::{Application, Problem, Result, object::Object};
use axum::{
    Json,
    body::{Body, to_bytes},
    extract::{FromRequest, MatchedPath, Request},
    http::{HeaderMap, HeaderValue, Method, header, request::Parts},
    middleware::Next,
    response::{IntoResponse, Response},
};
use serde::de::DeserializeOwned;
use serde_json::Value;
use sqlx::PgConnection;
use std::collections::{BTreeMap, BTreeSet};
use tokio::sync::Semaphore;

mod fields;
use fields::Shape;
const FORMAT: &str = "x-vikunja-format";
const MARKDOWN: &str = "markdown";

#[derive(Clone, Copy)]
struct Input {
    shape: Shape,
    user: Option<i64>,
}

// Mark only authenticated human sessions. A shared link or scoped API
// token may submit prose but cannot turn this into a user directory.
pub(crate) fn human(parts: &mut Parts, uid: i64) {
    if let Some(input) = parts.extensions.get_mut::<Input>() {
        input.user = Some(uid)
    }
}
pub(crate) async fn names(
    db: &mut PgConnection,
    uid: i64,
    keys: BTreeSet<String>,
) -> Result<BTreeMap<String, String>> {
    if keys.is_empty() || uid <= 0 {
        return Ok(BTreeMap::new());
    }
    if keys.len() > 256 {
        return Err(Problem::invalid());
    }
    // Same exact-handle visibility and private bot boundary as /users.
    let rows = sqlx::query_as::<_, (String, String)>(
        "SELECT u.username,coalesce(u.name,'') FROM users u
         WHERE u.username=ANY($1) AND (coalesce(u.bot_owner_id,0)=0 OR u.bot_owner_id=$2)
         AND (NOT $3 OR u.bot_owner_id=$2 OR u.id=$2 OR EXISTS (
             SELECT 1 FROM team_members mine JOIN team_members tm USING(team_id)
             WHERE mine.user_id=$2 AND tm.user_id=u.id))",
    )
    .bind(keys.into_iter().collect::<Vec<_>>())
    .bind(uid)
    .bind(crate::collaboration::restrict_directory())
    .fetch_all(db)
    .await?;
    Ok(rows.into_iter().collect())
}

// Bound concurrent conversions, including jobs whose HTTP client went away.
pub(crate) async fn convert<T: Send + 'static>(
    work: impl FnOnce() -> Result<T> + Send + 'static,
) -> Result<T> {
    static POOL: Semaphore = Semaphore::const_new(3);
    let permit = POOL.acquire().await.map_err(|_| Problem::invalid())?;
    tokio::task::spawn_blocking(move || {
        let _guard = permit;
        work()
    })
    .await
    .map_err(|_| Problem::invalid())?
}

impl Input {
    async fn prepare(self, app: &Application, mut value: Value) -> Result<Value> {
        let (mut value, keys) = convert(move || {
            let mut keys = BTreeSet::new();
            self.shape.input(&mut value, |s| {
                astering_richtext::collect_names(s, &mut keys).map_err(|_| Problem::invalid())
            })?;
            Ok((value, keys))
        })
        .await?;
        let labels = if let Some(uid) = self.user
            && !keys.is_empty()
        {
            let mut db = app.0.pool.acquire().await?;
            names(&mut db, uid, keys).await?
        } else {
            BTreeMap::new()
        };
        convert(move || {
            let mut room = 2 * 1024 * 1024usize;
            self.shape.input(&mut value, |s| {
                let result = astering_richtext::html(s, &labels).map_err(|_| Problem::invalid())?;
                room = room
                    .checked_sub(result.len())
                    .ok_or_else(Problem::invalid)?;
                *s = result;
                Ok(())
            })?;
            Ok(value)
        })
        .await
    }
}

// These are body extractors, deliberately last in handler signatures, after
// authentication and path validation. Default HTML retains typed JSON decoding.
pub(crate) struct Payload<T>(pub T);
impl<T: DeserializeOwned + Send> FromRequest<Application> for Payload<T> {
    type Rejection = Response;
    async fn from_request(req: Request, app: &Application) -> std::result::Result<Self, Response> {
        let Some(input) = req.extensions().get::<Input>().copied() else {
            return Json::<Object<T>>::from_request(req, app)
                .await
                .map(|Json(Object(v))| Self(v))
                .map_err(IntoResponse::into_response);
        };
        let Json(Object(value)) = Json::<Object<Value>>::from_request(req, app)
            .await
            .map_err(IntoResponse::into_response)?;
        let value = input
            .prepare(app, value)
            .await
            .map_err(IntoResponse::into_response)?;
        serde_json::from_value(value)
            .map(Self)
            .map_err(|_| Problem::invalid().into_response())
    }
}
pub(crate) struct Patch(pub Value);
impl FromRequest<Application> for Patch {
    type Rejection = Problem;
    async fn from_request(req: Request, app: &Application) -> Result<Self> {
        let input = req.extensions().get::<Input>().copied();
        let astering_partial::Document(v) =
            astering_partial::Document::<64>::from_request(req, app)
                .await
                .map_err(|e| Problem::Request(e.0, 0, "Invalid partial update."))?;
        Ok(Self(if let Some(input) = input {
            input.prepare(app, v).await?
        } else {
            v
        }))
    }
}

fn wants(req: &Request) -> Result<bool> {
    let query = if req.method() == Method::PATCH {
        None
    } else {
        url::form_urlencoded::parse(req.uri().query().unwrap_or_default().as_bytes())
            .find(|(k, _)| k == "format")
            .map(|(_, v)| v)
    };
    if !matches!(query.as_deref(), None | Some("" | "html" | "markdown")) {
        return Err(Problem::invalid());
    }
    Ok(query.as_deref() == Some(MARKDOWN)
        || req.headers().get(FORMAT).is_some_and(|s| s == MARKDOWN))
}

// Distinct representation tags, both derived from the exact authorized HTML
// projection. Retain the full original revision for transactional If-Match.
fn preconditions(headers: &mut HeaderMap) {
    for name in [header::IF_MATCH, header::IF_NONE_MATCH] {
        if !headers.contains_key(&name) {
            continue;
        }
        let mut values = Vec::new();
        for row in headers.get_all(&name) {
            let Ok(text) = row.to_str() else { return };
            for token in text.split(',').map(str::trim) {
                let (prefix, tag) = token.strip_prefix("W/").map_or(("", token), |t| ("W/", t));
                if token == "*" {
                    values.push("*".to_owned())
                } else if let Some(hash) =
                    tag.strip_prefix("\"md1-").and_then(|v| v.strip_suffix('"'))
                    && hash.len() == 64
                    && hash.bytes().all(|b| b.is_ascii_hexdigit())
                {
                    values.push(format!("{prefix}\"{hash}\""))
                }
            }
        }
        let value = values
            .join(", ")
            .parse()
            .unwrap_or(HeaderValue::from_static("\"invalid\""));
        headers.insert(name, value);
    }
}

pub(crate) async fn wire(mut req: Request, next: Next) -> Result<Response> {
    let Some(shape) = req
        .extensions()
        .get::<MatchedPath>()
        .and_then(|m| Shape::route(m.as_str(), req.method()))
    else {
        return Ok(next.run(req).await);
    };
    let markdown = wants(&req)?;
    let head = req.method() == Method::HEAD;
    if markdown {
        preconditions(req.headers_mut());
        if req.method() != Method::GET && !head {
            req.extensions_mut().insert(Input { shape, user: None });
        }
    }
    let mut res = next.run(req).await;
    res.headers_mut()
        .append(header::VARY, HeaderValue::from_static("X-Vikunja-Format"));
    if !markdown {
        return Ok(res);
    }
    if let Some(tag) = res
        .headers()
        .get(header::ETAG)
        .and_then(|v| v.to_str().ok())
        .and_then(|s| s.strip_prefix('"'))
        && let Ok(md) = format!("\"md1-{tag}").parse()
    {
        res.headers_mut().insert(header::ETAG, md);
    }
    if head
        || !res.status().is_success()
        || !res
            .headers()
            .get(header::CONTENT_TYPE)
            .is_some_and(|v| v.as_bytes().starts_with(b"application/json"))
    {
        return Ok(res);
    }
    let (mut parts, body) = res.into_parts();
    let bytes = to_bytes(body, 128 * 1024 * 1024)
        .await
        .map_err(|_| Problem::invalid())?;
    let converted = convert(move || {
        let mut doc: Value = serde_json::from_slice(&bytes).map_err(|_| Problem::invalid())?;
        shape.output(&mut doc);
        serde_json::to_vec(&doc).map_err(|_| Problem::invalid())
    })
    .await?;
    parts.headers.remove(header::CONTENT_LENGTH);
    Ok(Response::from_parts(parts, Body::from(converted)))
}
