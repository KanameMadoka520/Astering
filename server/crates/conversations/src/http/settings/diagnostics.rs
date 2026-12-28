//! Saved-connection checks and unsaved model discovery. Never execute real
//! application tools during a test or disclose a shared owner's destination.
use super::*;
use astering_agent_runtime::{Definition, Effect, Failure, Message, Module};
use axum::http::StatusCode;
use std::time::{Duration, Instant};
use tokio::time::timeout;

#[derive(Default, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub(super) struct Discovery {
    #[serde(rename = "$schema")]
    _schema: Option<String>,
    id: String,
    base_url: String,
    kind: String,
    protocol: String,
    api_key: String,
}
#[derive(Default, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub(super) struct Test {
    #[serde(rename = "$schema")]
    _schema: Option<String>,
    connection_id: String,
    connection: Option<Value>,
    audio: String,
    filename: String,
    web_search: bool,
}

fn provider_error(api: &Api, error: Failure) -> Response {
    match error {
        Failure::Invalid | Failure::Destination => api.invalid(),
        Failure::Http(401 | 403) => {
            api.failure(StatusCode::BAD_GATEWAY, "provider_credentials_rejected")
        }
        Failure::Http(429) => api.failure(StatusCode::TOO_MANY_REQUESTS, "provider_busy"),
        Failure::Http(400 | 404 | 422) => {
            api.failure(StatusCode::BAD_GATEWAY, "provider_configuration_rejected")
        }
        Failure::Limit | Failure::Oversize => {
            api.failure(StatusCode::BAD_GATEWAY, "provider_response_limit")
        }
        _ => api.failure(StatusCode::BAD_GATEWAY, "provider_check_failed"),
    }
}

pub(super) async fn models(
    State(api): State<Api>,
    Extension((owner, principal)): Actor,
    input: Body<Discovery>,
) -> Response {
    let Ok(NamedJson(body)) = input else {
        return api.invalid();
    };
    let access = api.access(principal);
    let id = body.id.clone();
    let params = api
        .directory
        .job(&api.directory.0.readers, move |inner, cancel| {
            cancel.check()?;
            drop(access.guard()?);
            let previous = read(inner, owner)?;
            let (base, proto, key) = writer::model_source(
                &previous,
                body.id,
                body.kind,
                body.base_url,
                body.protocol,
                body.api_key,
            )?;
            let saved = owner_connection(&previous, &id)
                .is_some_and(|c| text(c, "base_url") == base && protocol(c) == proto);
            Ok((base, proto, key, id, saved))
        })
        .await;
    let (url, protocol, key, id, stored) = match params {
        Ok(value) => value,
        Err(e) => return api.error(e),
    };
    let Ok(route) = api
        .directory
        .0
        .private_models
        .resolve(owner.0, &id, false, &url, &protocol)
    else {
        return api.invalid();
    };
    // A private binding is usable only with the saved connection. A draft
    // must not borrow a pin by supplying an id from a previous connection.
    if route.is_private() && !stored {
        return api.invalid();
    }
    match timeout(
        Duration::from_secs(30),
        api.gateway.routed_models(route, &url, &protocol, key),
    )
    .await
    {
        Ok(Ok(value)) => api.success("ModelList", value),
        Ok(Err(e)) => provider_error(&api, e),
        Err(_) => api.failure(StatusCode::GATEWAY_TIMEOUT, "provider_timeout"),
    }
}

pub(super) async fn check(
    State(api): State<Api>,
    Extension((owner, principal)): Actor,
    input: Body<Test>,
) -> Response {
    let Ok(NamedJson(body)) = input else {
        return api.invalid();
    };
    if body.connection.as_ref().is_some_and(|c| !c.is_object())
        || (body.connection.is_some() && !body.web_search)
        || (body.connection.is_none() && body.connection_id.is_empty())
        || body.connection_id.len() > 80
    {
        return api.invalid();
    }
    let id = body.connection_id.clone();
    let access = api.access(principal);
    let row = api
        .directory
        .job(&api.directory.0.readers, move |inner, cancel| {
            cancel.check()?;
            drop(access.guard()?);
            let old = read(inner, owner)?;
            if let Some(raw) = body.connection {
                return writer::search_draft(&old, raw);
            }
            owner_connection(&old, &id).cloned().ok_or(Error::Missing)
        })
        .await;
    let c = match row {
        Ok(c) => c,
        Err(Error::Missing) => return api.failure(StatusCode::NOT_FOUND, "connection_unavailable"),
        Err(e) => return api.error(e),
    };
    let request = async {
        if c["kind"] == "chat" {
            let private = json!({"connections":[c.clone()]});
            let model = Catalog {
                owner,
                routes: api.directory.0.private_models.clone(),
                private,
                grants: vec![],
            }
            .find(text(&c, "id"))
            .map_err(|_| Failure::Invalid)?;
            if body.web_search {
                let provider = model.search.as_ref().ok_or(Failure::Invalid)?;
                let result = api
                    .gateway
                    .search(provider, "Astering official documentation")
                    .await?;
                Ok(
                    json!({"endpoint":provider.endpoint(),"elapsed_ms":result.duration_ms,"search":result,
                    "warning":if result.verified{""}else{"search_unverified"}}),
                )
            } else {
                test_chat(&api, &model.provider).await
            }
        } else if body.web_search {
            Err(Failure::Invalid)
        } else {
            let route = api.directory.0.private_models.resolve(
                owner.0,
                text(&c, "id"),
                false,
                text(&c, "base_url"),
                protocol(&c),
            )?;
            let provider = service::audio::provider(&c)
                .map_err(|_| Failure::Invalid)?
                .routed(route)?;
            if body.audio.is_empty() {
                let started = Instant::now();
                provider.probe().await?;
                Ok(
                    json!({"text":"","warning":"speech_probe_only","elapsed_ms":started.elapsed().as_millis(),"endpoint":provider.endpoint()}),
                )
            } else {
                let data = provider
                    .transcribe_base64(&body.filename, &body.audio)
                    .await?;
                Ok(
                    json!({"text":data.text,"original":data.text,"elapsed_ms":data.elapsed_ms,
                    "audio_duration_ms":data.audio_duration_ms.unwrap_or_default(),"first_text_ms":data.first_text_ms.unwrap_or_default(),
                    "endpoint":provider.endpoint()}),
                )
            }
        }
    };
    match timeout(Duration::from_secs(120), request).await {
        Ok(Ok(reply)) => {
            let secret = text(&c, "api_key");
            if !secret.is_empty()
                && ["text", "endpoint"]
                    .iter()
                    .any(|k| text(&reply, k).contains(secret))
            {
                return provider_error(&api, Failure::Malformed);
            }
            api.success("AiTextResponseBody", reply)
        }
        Ok(Err(e)) => provider_error(&api, e),
        Err(_) => api.failure(StatusCode::GATEWAY_TIMEOUT, "provider_timeout"),
    }
}

async fn test_chat(api: &Api, provider: &Provider) -> std::result::Result<Value, Failure> {
    let started = Instant::now();
    let mut messages = vec![Message::new(
        "user",
        "Connection capability test. Call list_projects with empty arguments once. Then reply briefly that the connection works. Tool data is synthetic; no real user data is available.",
    )];
    let tools = [Definition {
        module: Module::ProjectTasks,
        effect: Effect::Read,
        name: "list_projects".into(),
        core: true,
        description: "Connection test only. Return an empty synthetic project list.".into(),
        parameters: json!({"type":"object","properties":{},"additionalProperties":false}),
    }];
    let mut discard = |_: &str| {};
    let mut reply = api
        .gateway
        .request(provider, &messages, &tools, &mut discard)
        .await?;
    let mut warning = "tool_test_unverified";
    if !reply.message.tool_calls.is_empty() {
        let [call] = reply.message.tool_calls.as_slice() else {
            return Err(Failure::Malformed);
        };
        if call.function.name != "list_projects"
            || call.id.trim().is_empty()
            || !matches!(call.args(), Ok(Value::Object(args)) if args.is_empty())
        {
            return Err(Failure::Malformed);
        }
        let result = Message::tool(
            &call.id,
            r#"{"items":[],"total":0,"synthetic_connection_test":true}"#,
        );
        messages.push(reply.message);
        messages.push(result);
        reply = api
            .gateway
            .request(provider, &messages, &tools, &mut discard)
            .await?;
        // The probe is complete only after a final reply. A provider returning
        // text together with another tool request is still in the tool loop.
        if !reply.message.tool_calls.is_empty() {
            return Err(Failure::Malformed);
        }
        warning = "";
    }
    let text = reply.message.content;
    if text.trim().is_empty() || text.len() > 65536 {
        return Err(Failure::Malformed);
    }
    Ok(
        json!({"text":text,"warning":warning,"elapsed_ms":started.elapsed().as_millis(),"endpoint":provider.endpoint()}),
    )
}
