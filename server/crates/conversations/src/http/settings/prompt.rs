use super::{Actor, Api, read};
use crate::{Error, Result};
use astering_agent_runtime::{Mode, Modules, Options, ToolError, prompt, visible_tools};
use axum::{
    Extension,
    extract::{Query, State, rejection::QueryRejection},
    response::Response,
};
use serde::Deserialize;
use serde_json::{Value, json};

#[derive(Deserialize, Default)]
#[serde(default, deny_unknown_fields)]
pub(super) struct Scope {
    project_id: i64,
    mode: Mode,
    allow_delete: bool,
    project_tasks: Option<Mode>,
    compass: Option<Mode>,
    notes: Option<Mode>,
}

impl Scope {
    fn options(self) -> Result<Options> {
        let options = Options {
            project_id: self.project_id,
            mode: self.mode,
            allow_delete: self.allow_delete && self.mode == Mode::Write,
            tool_modules: Modules {
                project_tasks: self.project_tasks.unwrap_or(Mode::Write),
                compass: self.compass.unwrap_or(Mode::Off),
                notes: self.notes.unwrap_or(Mode::Off),
            },
            ..Default::default()
        };
        options.normalized().map_err(|_| Error::InvalidPage)
    }
}

/// Display the actual system instructions and the complete discoverable
/// catalog. Sending these tools to a model still requires find_tools and
/// execution is gated separately by the caller's live permissions.
pub(super) async fn preview(
    State(api): State<Api>,
    Extension((owner, principal)): Actor,
    input: std::result::Result<Query<Scope>, QueryRejection>,
) -> Response {
    let Ok(Query(scope)) = input else {
        return api.invalid();
    };
    let Ok(options) = scope.options() else {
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
    let names = definitions.iter().map(|d| d.name.clone()).collect();
    let schema: Vec<Value> = visible_tools(&options, &definitions, &names)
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
