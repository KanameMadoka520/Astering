//! .81 stateless MCP over HTTP. Only catalog entries with live v2 route
//! grants are discoverable. Calls run through the same authenticated router
//! as direct requests, with no external URL, SID, forwarded headers or cookie.
mod arguments;
use crate::{Actor, Application, Problem, Result, tokens::scopes};
use astering_identity::{ApiKey, Identity};
use axum::{
    Json, Router,
    extract::{Request, State},
    http::{HeaderMap, StatusCode, header},
    response::{IntoResponse, Response},
    routing::{get, post},
};
use serde::Deserialize;
use serde_json::{Value, json};
use std::{collections::BTreeMap, sync::LazyLock};
use tower::ServiceExt;

#[derive(Deserialize)]
struct Operation {
    name: String,
    description: String,
    schema: Value,
    group: String,
    grant: String,
    method: String,
    path: String,
    query: BTreeMap<String, bool>,
    body: bool,
    typed: bool,
}
#[derive(Deserialize)]
struct Catalog {
    operations: Vec<Operation>,
    helper: BTreeMap<String, Value>,
}
static CATALOG: LazyLock<Catalog> = LazyLock::new(|| {
    serde_json::from_str(include_str!("inbound/operations.json")).expect("checked .81 MCP catalog")
});
const HELP: &str = include_str!("../../../../compat/v81/pkg/modules/mcp/filter_syntax.md");

#[derive(Clone)]
struct Bridge {
    app: Application,
    inner: Router,
}
pub(crate) fn routes(app: Application, inner: Router) -> Router {
    Router::new()
        .route("/api/v2/mcp/info", get(info).with_state(app.clone()))
        .route(
            "/api/v2/mcp",
            post(dispatch).with_state(Bridge { app, inner }),
        )
        .layer(tower_http::set_header::SetResponseHeaderLayer::overriding(
            header::CACHE_CONTROL,
            axum::http::HeaderValue::from_static("private, no-store"),
        ))
}

fn usable<'a>(app: &'a Application) -> impl Iterator<Item = &'static Operation> + 'a {
    CATALOG
        .operations
        .iter()
        .filter(|o| scopes::registered(app, &o.group, &o.grant, &o.method, &o.path))
}
async fn info(State(app): State<Application>, _: Actor) -> Json<Value> {
    let mut routes = json!({"mcp":{"access":{"path":"/api/v2/mcp","method":"ANY"}}});
    let mut typed: BTreeMap<&str, std::collections::BTreeSet<&str>> = BTreeMap::new();
    for op in usable(&app) {
        let path = format!("/api/v2{}", op.path.replace('{', ":").replace('}', ""));
        routes[&op.group][&op.grant] = json!({"path":path,"method":op.method});
        if op.typed {
            typed.entry(&op.group).or_default().insert(&op.grant);
        }
    }
    app.envelope("ConnectionSettings",json!({
        "endpoint":format!("{}/api/v2/mcp",app.0.public_url.trim_end_matches('/')),
        "routes":routes,"presets":{"read_only":{"*":["read_one","read_all"]},"typed":typed,"full":{"*":"*"}}
    }))
}

// Set in process only, after validating and mapping the tool. A header or
// client argument cannot suppress audit or grant any route privileges.
#[derive(Clone, Copy)]
pub(crate) struct Loopback;

struct Session<'a> {
    bridge: &'a Bridge,
    key: &'a ApiKey,
    headers: &'a HeaderMap,
    visible: Vec<&'static Operation>,
    filter: bool,
    catalog: bool,
}
impl<'a> Session<'a> {
    fn new(bridge: &'a Bridge, headers: &'a HeaderMap, key: &'a ApiKey) -> Self {
        let visible = usable(&bridge.app)
            .filter(|o| key.allows(&o.group, &o.grant))
            .collect::<Vec<_>>();
        let filter = visible.iter().any(|o| {
            !o.schema["properties"]["filter"].is_null()
                || !o.schema["properties"]["filters"].is_null()
        });
        let catalog = visible.iter().any(|o| !o.typed);
        Self {
            bridge,
            key,
            headers,
            visible,
            filter,
            catalog,
        }
    }
    fn tools(&self) -> Value {
        let mut tools = self
            .visible
            .iter()
            .filter(|o| o.typed)
            .map(|o| {
                json!({
                    "name":o.name,"description":o.description,"inputSchema":o.schema
                })
            })
            .collect::<Vec<_>>();
        if self.catalog {
            tools.push(CATALOG.helper["find_action"].clone());
            tools.push(CATALOG.helper["do_action"].clone());
        }
        if self.filter {
            tools.push(CATALOG.helper["filter_syntax"].clone())
        }
        tools.sort_by(|a, b| a["name"].as_str().cmp(&b["name"].as_str()));
        json!({"tools":tools})
    }
    async fn call(&self, params: &Value) -> std::result::Result<Value, &'static str> {
        let mut name = params["name"].as_str().ok_or("Missing tool name")?;
        let empty = json!({});
        let mut args = params.get("arguments").unwrap_or(&empty);
        if !args.is_object() {
            return Err("Expected an object");
        }
        if name == "filter_syntax" && self.filter {
            if args != &empty {
                return Err("Unexpected arguments");
            }
            return Ok(text(HELP, false));
        }
        if name == "find_action" && self.catalog {
            validate_helper(name, args)?;
            let exact = args["action"].as_str().unwrap_or("");
            let resource = args["resource"].as_str().unwrap_or("");
            let actions = self
                .visible
                .iter()
                .filter(|o| {
                    !o.typed
                        && (exact.is_empty() || o.name == exact)
                        && (resource.is_empty()
                            || o.name
                                .strip_prefix(resource)
                                .is_some_and(|s| s.starts_with('_')))
                })
                .map(|o| {
                    let mut row = json!({"name":o.name,"description":o.description});
                    if !exact.is_empty() || !resource.is_empty() {
                        row["input_schema"] = o.schema.clone();
                    }
                    row
                })
                .collect::<Vec<_>>();
            return Ok(content(json!({"actions":actions})));
        }
        let via_catalog = name == "do_action" && self.catalog;
        if via_catalog {
            validate_helper(name, args)?;
            name = args["action"].as_str().ok_or("Missing action")?;
            args = args.get("arguments").unwrap_or(&empty);
        }
        let op = self
            .visible
            .iter()
            .find(|o| o.name == name && (o.typed || via_catalog))
            .ok_or("Tool not available for this token")?;
        let (mut request, fields) = arguments::prepare(op, args, self.headers)?;
        request.extensions_mut().insert(Loopback);
        let response = self
            .bridge
            .inner
            .clone()
            .oneshot(request)
            .await
            .expect("infallible router");
        let status = response.status();
        // Internal requests pass through the full route and resource checks.
        // Match .81 by recording exactly one use for a successful tool call.
        if status.as_u16() < 400 {
            self.bridge.app.0.auth.record_token_use(self.key);
        }
        if status == StatusCode::NOT_MODIFIED {
            return Ok(content(json!({"ok":true,"unchanged":true})));
        }
        if !status.is_success() {
            return Err(match status.as_u16() {
                401 | 403 => "Current token lacks permission for this operation or expansion",
                404 => "Requested resource not found",
                409 | 412 => "Resource changed or cannot be edited in its current state",
                400 | 422 => "Arguments did not pass validation",
                _ => "The operation did not succeed",
            });
        }
        let bytes = axum::body::to_bytes(response.into_body(), 8 * 1024 * 1024)
            .await
            .map_err(|_| "Response too large. Request fewer results")?;
        let mut data = if bytes.is_empty() {
            json!({"ok":true})
        } else {
            serde_json::from_slice(&bytes).map_err(|_| "Non-JSON response")?
        };
        if let Some(fields) = fields {
            fields.apply_response(&mut data)
        }
        Ok(content(data))
    }
    async fn rpc(&self, r: &Value) -> Option<Value> {
        let id = r.get("id").cloned().unwrap_or(Value::Null);
        let invalid = || Some(error(&Value::Null, -32600, "Invalid request"));
        if r["jsonrpc"] != "2.0" || !(id.is_null() || id.is_string() || id.is_number()) {
            return invalid();
        }
        let Some(method) = r["method"].as_str() else {
            return invalid();
        };
        r.get("id")?;
        let result = match method {
            "initialize" => {
                let version = ["2024-11-05", "2025-03-26", "2025-06-18", "2025-11-25"]
                    .into_iter()
                    .find(|&v| Some(v) == r["params"]["protocolVersion"].as_str())
                    .unwrap_or("2025-11-25");
                json!({"protocolVersion":version,"capabilities":{"tools":{}},
                    "serverInfo":{"name":"Astering","version":env!("CARGO_PKG_VERSION")},
                    "instructions":"Use only listed tools. Query find_action for optional actions and their exact arguments. Use fields and pagination to bound results."})
            }
            "ping" => json!({}),
            "tools/list" => self.tools(),
            "tools/call" => self
                .call(&r["params"])
                .await
                .unwrap_or_else(|e| text(e, true)),
            _ => return Some(error(&id, -32601, "Method not found")),
        };
        Some(json!({"jsonrpc":"2.0","id":id,"result":result}))
    }
}

fn validate_helper(name: &str, args: &Value) -> std::result::Result<(), &'static str> {
    arguments::validate(&CATALOG.helper[name]["inputSchema"], args)
}
fn text(body: &str, bad: bool) -> Value {
    let mut result = json!({"content":[{"type":"text","text":body}]});
    if bad {
        result["isError"] = Value::Bool(true)
    }
    result
}
fn content(data: Value) -> Value {
    let mut result = text(&data.to_string(), false);
    if data.is_object() {
        result["structuredContent"] = data
    }
    result
}
fn error(id: &Value, code: i32, message: &str) -> Value {
    json!({"jsonrpc":"2.0","id":id,"error":{"code":code,"message":message}})
}

async fn dispatch(State(bridge): State<Bridge>, req: Request) -> Result<Response> {
    let (parts, body) = req.into_parts();
    let headers = parts.headers;
    if !Identity::is_api_key(&headers) || headers.get_all(header::AUTHORIZATION).iter().count() != 1
    {
        return Ok(StatusCode::UNAUTHORIZED.into_response());
    }
    let key = bridge.app.0.auth.api_key(&headers).await?;
    if key.notification_only() {
        return Err(Problem::denied());
    }
    // .81 authenticates the outer HTTP request before checking the
    // separate MCP grant, origin and RPC messages.
    bridge.app.0.auth.record_token_use(&key);
    if !key.allows("mcp", "access") {
        return Err(Problem::denied());
    }
    if !bridge.app.0.origins.accepts_mcp(&headers) {
        return Err(Problem::denied());
    }
    if !headers
        .get(header::CONTENT_TYPE)
        .and_then(|h| h.to_str().ok())
        .and_then(|s| s.split(';').next())
        .is_some_and(|s| s.trim().eq_ignore_ascii_case("application/json"))
    {
        return Ok(StatusCode::UNSUPPORTED_MEDIA_TYPE.into_response());
    }
    let Ok(body) = axum::body::to_bytes(body, 4 * 1024 * 1024).await else {
        return Ok(StatusCode::PAYLOAD_TOO_LARGE.into_response());
    };
    let Ok(payload) = serde_json::from_slice::<Value>(&body) else {
        return Ok(Json(error(&Value::Null, -32700, "Invalid JSON")).into_response());
    };
    let session = Session::new(&bridge, &headers, &key);
    let response = if let Some(batch) = payload.as_array() {
        if batch.is_empty() {
            return Ok(Json(error(&Value::Null, -32600, "Empty batch")).into_response());
        }
        if batch.len() > 20 {
            return Ok(StatusCode::PAYLOAD_TOO_LARGE.into_response());
        }
        let mut replies = Vec::new();
        for r in batch {
            if let Some(reply) = session.rpc(r).await {
                replies.push(reply)
            }
        }
        (!replies.is_empty()).then_some(Value::Array(replies))
    } else {
        session.rpc(&payload).await
    };
    Ok(match response {
        None => StatusCode::ACCEPTED.into_response(),
        Some(data) => Json(data).into_response(),
    })
}
