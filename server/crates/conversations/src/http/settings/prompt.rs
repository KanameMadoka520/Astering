use super::{Actor, Api, read};
use crate::{
    Error,
    http::query::{choice, first},
};
use astering_agent_runtime::{Mode, Modules, Options, State as Runtime, ToolError, prompt};
use axum::{
    Extension,
    extract::{RawQuery, State},
    response::Response,
};
use serde_json::{Value, json};

fn preview_options(raw: &str) -> Option<Options> {
    // A misspelt or nested module selector would display a default tool
    // grant. The permission preview must never imply that we honored it.
    if url::form_urlencoded::parse(raw.as_bytes()).any(|(key, _)| {
        !matches!(
            key.as_ref(),
            "mode"
                | "project_id"
                | "allow_delete"
                | "project_tasks"
                | "compass"
                | "notes"
                | "wellness"
        )
    }) {
        return None;
    }
    let mode = choice(raw, "mode", Mode::Read)?;
    let project_id = match first(raw, "project_id").as_ref() {
        "" => 0,
        v => v.parse().ok()?,
    };
    let delete = match first(raw, "allow_delete").as_ref() {
        "1" | "t" | "T" | "true" | "TRUE" | "True" => true,
        "" | "0" | "f" | "F" | "false" | "FALSE" | "False" => false,
        _ => return None,
    };
    Options {
        project_id,
        mode,
        allow_delete: delete && mode == Mode::Write,
        tool_modules: Modules {
            project_tasks: choice(raw, "project_tasks", Mode::Write)?,
            compass: choice(raw, "compass", Mode::Off)?,
            notes: choice(raw, "notes", Mode::Off)?,
            wellness: choice(raw, "wellness", Mode::Off)?,
        },
        ..Default::default()
    }
    .normalized()
    .ok()
}

/// Display the actual system instructions and the complete discoverable
/// catalog. Sending these tools to a model still requires find_tools and
/// execution is gated separately by the caller's live permissions.
pub(super) async fn preview(
    State(api): State<Api>,
    Extension((owner, principal)): Actor,
    RawQuery(raw): RawQuery,
) -> Response {
    let Some(options) = preview_options(raw.as_deref().unwrap_or_default()) else {
        return api.invalid();
    };
    let persona = api
        .directory
        .job(&api.directory.0.readers, move |inner, _| {
            Ok(read(inner, owner)?["persona"] != "none")
        })
        .await;
    let persona = match persona {
        Ok(persona) => persona,
        Err(e) => return api.error(e),
    };
    let definitions = match api.tools.catalog(&principal, &options).await {
        Ok(definitions) => definitions,
        Err(ToolError::Denied) => return api.error(Error::Forbidden),
        Err(_) => return api.error(Error::Storage),
    };
    let schema: Vec<Value> = Runtime::conversation_catalog(&options, &definitions)
        .into_iter()
        .map(|tool| json!({"type":"function","function":tool.schema()}))
        .collect();
    match serde_json::to_string_pretty(&schema) {
        Ok(tool_schema) => api.success(
            "TcyAiPromptResponse",
            json!({"system_prompt":prompt(persona),"tool_schema":tool_schema}),
        ),
        Err(_) => api.error(Error::Storage),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn preview_defaults_and_tool_ceiling() {
        let options = preview_options(
            "mode=&mode=write&project_id=&project_tasks=read&notes=&allow_delete=True",
        )
        .unwrap();
        assert!(matches!(options.mode, Mode::Read));
        assert!(!options.allow_delete);
        assert!(matches!(options.tool_modules.project_tasks, Mode::Read));
        assert!(matches!(options.tool_modules.notes, Mode::Off));
        for bad in [
            "mode=off",
            "project_id=-1",
            "allow_delete=ok",
            "notes=full",
            "tool_modules=all",
            "project_task=off",
        ] {
            assert!(preview_options(bad).is_none());
        }
    }
}
