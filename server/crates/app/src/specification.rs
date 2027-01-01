//! Compatibility metadata follows the same feature flags as the service.
//! The .81 snapshot is a build input only. No generator or upstream process runs
//! with the deployed application. Ordinary page loads do not parse either spec.
use crate::{Application, webhooks};
use axum::{
    Json, Router,
    body::Bytes,
    extract::{Path, State},
    http::{StatusCode, header},
    response::{Html, IntoResponse, Response},
    routing::get,
};
use serde_json::{Value, json};
use std::sync::Arc;
use tokio::sync::OnceCell;

mod admin;
mod compass;
mod drive;
mod native;
mod notes;
#[cfg(test)]
mod tests;
mod time;
mod wellness;

const CANONICAL: &str = include_str!("../../../contracts/sdk-v81.json");
const SWAGGER: &str = include_str!("../../../../compat/v81/pkg/swagger/swagger.json");
const SCALAR: &str = include_str!("specification/scalar.html");
const REDOC: &str = include_str!("specification/redoc.html");
const V1_SCRIPT: &[u8] =
    include_bytes!("../../../../compat/v81/pkg/routes/api/v1/redoc/redoc.standalone.js");
const V2_SCRIPT: &[u8] =
    include_bytes!("../../../../compat/v81/pkg/routes/api/v2/scalar/scalar.standalone.js");
const ERROR: StatusCode = StatusCode::INTERNAL_SERVER_ERROR;
struct Library {
    features: Features,
    swagger: OnceCell<Bytes>,
    v2: OnceCell<Arc<Value>>,
    formats: [OnceCell<Bytes>; 4],
}
#[derive(Clone)]
struct Features {
    server: String,
    modules: Vec<&'static str>,
    migrations: Vec<&'static str>,
    background_files: bool,
    backgrounds: Vec<&'static str>,
    openid: bool,
    attachments: bool,
    local: bool,
    links: bool,
    calendar: bool,
    deletion: bool,
    totp: bool,
    hooks: bool,
}
impl Features {
    fn enabled(&self, path: &str) -> bool {
        if let Some(module) = native::module(path)
            && !self.modules.contains(&module)
        {
            return false;
        }
        if crate::features::comment_path(path) && !crate::features::comments() {
            return false;
        }
        if path.starts_with("/migration/") {
            return path
                .split('/')
                .nth(2)
                .is_some_and(|p| self.migrations.contains(&p));
        }
        if path.contains("/unsplash") {
            return self.backgrounds.contains(&"unsplash");
        }
        if path.ends_with("/backgrounds/upload") || path == "/drive/files/{file}/cover" {
            return self.backgrounds.contains(&"upload");
        }
        if path == "/projects/{project}/background" {
            return self.background_files;
        }
        if path.starts_with("/auth/openid/") {
            return self.openid;
        }
        if path.starts_with("/shares/")
            || path.ends_with("/shares")
            || path.contains("/shares/") && path.starts_with("/projects/")
            || path == "/user/token"
        {
            return self.links;
        }
        if path.starts_with("/user/settings/totp") {
            return self.totp;
        }
        if path.starts_with("/user/settings/token/caldav") {
            return self.calendar;
        }
        if path.contains("/webhooks") {
            return self.hooks;
        }
        if path.starts_with("/tasks/") && path.contains("/attachments")
            || path.starts_with("/drive/project-files")
            || path == "/drive/files/{file}/attach"
        {
            return self.attachments;
        }
        if path.starts_with("/user/deletion/") && path != "/user/deletion/cancel" {
            return self.deletion;
        }
        if matches!(
            path,
            "/login"
                | "/register"
                | "/user/confirm"
                | "/user/password/token"
                | "/user/password/reset"
                | "/invite-links/check"
        ) {
            return self.local;
        }
        !path.starts_with("/test/")
    }
    fn prepare(&self, source: &str) -> Result<Value, StatusCode> {
        let mut document = native::catalog(source)?;
        if document.get("openapi").is_some() {
            document["servers"] =
                json!([{"url":"/api/v2"},{"url":format!("{}api/v2",self.server)}]);
        }
        document["paths"]
            .as_object_mut()
            .ok_or(ERROR)?
            .retain(|s, _| self.enabled(s));
        if !crate::features::comments() {
            for (path, operations) in document["paths"].as_object_mut().ok_or(ERROR)? {
                if !path.starts_with("/{entitykind}/") {
                    continue;
                }
                for operation in operations.as_object_mut().ok_or(ERROR)?.values_mut() {
                    let Some(params) = operation
                        .get_mut("parameters")
                        .and_then(Value::as_array_mut)
                    else {
                        continue;
                    };
                    for parameter in params.iter_mut().filter(|v| v["name"] == "entitykind") {
                        parameter["description"] = json!("Task reactions");
                        if parameter.get("schema").is_some() {
                            parameter["schema"]["description"] = json!("Task reactions");
                            parameter["schema"]["enum"] = json!(["tasks"]);
                        } else {
                            parameter["enum"] = json!(["tasks"]);
                        }
                    }
                }
            }
        }
        Ok(document)
    }
}
pub(super) fn routes(app: &Application) -> Router {
    let features = Features {
        server: app.0.public_url.clone(),
        modules: app.0.auth.modules(),
        migrations: app.0.migrations.available(),
        background_files: app.0.drive.backgrounds_enabled(),
        backgrounds: app.0.drive.background_providers(),
        openid: app.0.auth.openid_info()["enabled"] == true,
        attachments: app.0.drive.attachments,
        local: app.0.local_enabled,
        links: app.0.auth.links_enabled(),
        calendar: app.0.auth.calendar_enabled(),
        deletion: app.0.auth.deletion_enabled(),
        totp: app.0.totp_enabled,
        hooks: webhooks::enabled(),
    };
    let lib = Arc::new(Library {
        features,
        swagger: OnceCell::new(),
        v2: OnceCell::new(),
        formats: Default::default(),
    });
    let mut router = Router::new()
        .route("/api/v1/docs", get(|| async { Html(REDOC) }))
        .route("/api/v2/docs", get(|| async { Html(SCALAR) }))
        .route("/api/v1/docs.json", get(swagger))
        .route(
            "/api/v1/docs/redoc.standalone.js",
            get(|| async { script(V1_SCRIPT) }),
        )
        .route(
            "/api/v1/docs/redoc.standalone.js.LICENSE.txt",
            get(|| async {
                include_str!("../../../../web/public/credits/redoc.standalone.js.LICENSE.txt")
            }),
        )
        .route(
            "/api/v2/docs/scalar.standalone.js",
            get(|| async { script(V2_SCRIPT) }),
        )
        .route("/api/v2/schemas/{name}", get(schema))
        .route("/schemas/{name}", get(schema));
    for (idx, file) in [
        "openapi.json",
        "openapi.yaml",
        "openapi-3.0.json",
        "openapi-3.0.yaml",
    ]
    .into_iter()
    .enumerate()
    {
        router = router.route(
            &format!("/api/v2/{file}"),
            get(move |State(state): State<Arc<Library>>| async move { document(state, idx).await }),
        );
    }
    router.with_state(lib)
}
fn script(body: &'static [u8]) -> Response {
    (
        [
            (header::CONTENT_TYPE, "text/javascript; charset=utf-8"),
            (header::CACHE_CONTROL, "public, max-age=86400"),
        ],
        body,
    )
        .into_response()
}
async fn swagger(State(lib): State<Arc<Library>>) -> Result<Response, StatusCode> {
    let data = lib
        .swagger
        .get_or_try_init(|| async {
            let features = lib.features.clone();
            tokio::task::spawn_blocking(move || {
                let doc = features.prepare(SWAGGER)?;
                serde_json::to_vec(&doc).map(Bytes::from).map_err(|_| ERROR)
            })
            .await
            .map_err(|_| ERROR)?
        })
        .await?;
    Ok(([(header::CONTENT_TYPE, "application/json")], data.clone()).into_response())
}
impl Library {
    async fn current(&self) -> Result<Arc<Value>, StatusCode> {
        self.v2
            .get_or_try_init(|| async {
                let features = self.features.clone();
                tokio::task::spawn_blocking(move || features.prepare(CANONICAL).map(Arc::new))
                    .await
                    .map_err(|_| ERROR)?
            })
            .await
            .cloned()
    }
}
async fn schema(
    State(lib): State<Arc<Library>>,
    Path(name): Path<String>,
) -> Result<Json<Value>, StatusCode> {
    let key = name.strip_suffix(".json").unwrap_or(&name);
    let doc = lib.current().await?;
    let mut data = doc["components"]["schemas"]
        .get(key)
        .cloned()
        .unwrap_or_default();
    localize(&mut data);
    Ok(Json(data))
}
fn localize(value: &mut Value) {
    match value {
        Value::Object(m) => {
            if let Some(name) = m
                .get("$ref")
                .and_then(Value::as_str)
                .and_then(|s| s.strip_prefix("#/components/schemas/"))
            {
                m.insert("$ref".into(), json!(format!("/api/v2/schemas/{name}.json")));
            }
            m.values_mut().for_each(localize)
        }
        Value::Array(a) => a.iter_mut().for_each(localize),
        _ => {}
    }
}
async fn document(lib: Arc<Library>, idx: usize) -> Result<Response, StatusCode> {
    let yaml = idx % 2 == 1;
    let data = lib.formats[idx]
        .get_or_try_init(|| async {
            let source = lib.current().await?;
            tokio::task::spawn_blocking(move || {
                let mut copy;
                let view = if idx >= 2 {
                    copy = (*source).clone();
                    dialect30(&mut copy);
                    &copy
                } else {
                    &source
                };
                let mut bytes = Vec::new();
                if yaml {
                    // YAML 1.2 flow collections permit JSON strings, mappings and arrays.
                    // Quoted keys keep all schema examples and numeric response codes literal.
                    bytes.extend_from_slice(b"---\n");
                    for (key, item) in view.as_object().ok_or(ERROR)? {
                        serde_json::to_writer(&mut bytes, key).map_err(|_| ERROR)?;
                        bytes.extend_from_slice(b": ");
                        serde_json::to_writer(&mut bytes, item).map_err(|_| ERROR)?;
                        bytes.push(b'\n')
                    }
                } else {
                    serde_json::to_writer(&mut bytes, view).map_err(|_| ERROR)?
                }
                Ok::<_, StatusCode>(Bytes::from(bytes))
            })
            .await
            .map_err(|_| ERROR)?
        })
        .await?;
    let content = if yaml {
        "application/openapi+yaml"
    } else {
        "application/openapi+json"
    };
    Ok(([(header::CONTENT_TYPE, content)], data.clone()).into_response())
}
// Clients still using the 3.0.3 dialect expect nullable, exclusive bounds,
// an individual example and binary payloads rather than JSON Schema 2020-12.
fn dialect30(value: &mut Value) {
    if let Some(a) = value.as_array_mut() {
        a.iter_mut().for_each(dialect30);
        return;
    }
    let Some(m) = value.as_object_mut() else {
        return;
    };
    if m.get("openapi").is_some_and(|v| v == "3.1.0") {
        m.insert("openapi".into(), json!("3.0.3"));
    }
    if let Some(set) = m.get("type").and_then(Value::as_array).cloned() {
        if set.iter().any(|v| v == "null") {
            m.insert("nullable".into(), json!(true));
        }
        if let Some(item) = set.into_iter().rev().find(|v| v != "null") {
            m.insert("type".into(), item);
        }
    }
    for (exclusive, plain) in [
        ("exclusiveMinimum", "minimum"),
        ("exclusiveMaximum", "maximum"),
    ] {
        if m.get(exclusive).is_some_and(Value::is_number) {
            let n = m.insert(exclusive.into(), json!(true)).unwrap_or_default();
            m.insert(plain.into(), n);
        }
    }
    if let Some(list) = m.get("examples").and_then(Value::as_array).cloned() {
        if list.len() == 1 {
            m.remove("examples");
        }
        if let Some(first) = list.first() {
            m.insert("example".into(), first.clone());
        }
    }
    if m.get("application/octet-stream")
        .and_then(Value::as_object)
        .is_some_and(|o| o.is_empty())
    {
        m.insert(
            "application/octet-stream".into(),
            json!({"schema":{"type":"string","format":"binary"}}),
        );
    }
    if m.get("contentEncoding").is_some_and(|v| v == "base64") {
        m.insert("format".into(), json!("base64"));
    }
    for k in ["contentEncoding", "contentMediaType"] {
        if let Some(v) = m.remove(k) {
            m.insert(format!("x-{k}"), v);
        }
    }
    m.values_mut().for_each(dialect30)
}
