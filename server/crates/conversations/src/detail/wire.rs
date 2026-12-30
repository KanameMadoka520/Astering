// Generated from v2.7.1-aster.81 by tests/legacy/project.py.
// Only public types. Private states, contexts and opaque native blobs must not enter this graph.
use super::null_vec;
use serde::{Deserialize, Serialize};

#[derive(Default, Deserialize, Serialize)]
#[serde(default)]
pub(crate) struct Conversation {
    pub unread: bool,
    pub latest_reply_id: String,
    pub pinned: bool,
    pub archived: bool,
    #[serde(deserialize_with = "null_vec")]
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub draft_attachments: Vec<ChatAttachment>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub storage: Option<ConversationStorage>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub compact_progress: Option<CompactProgress>,
    pub compacting: bool,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub compact_text: String,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub compact_error: String,
    pub id: String,
    pub title: String,
    pub created: String,
    pub updated: String,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub parent_id: String,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub parent_turn_id: String,
    #[serde(deserialize_with = "null_vec")]
    pub turns: Vec<ChatTurn>,
    #[serde(deserialize_with = "null_vec")]
    pub compactions: Vec<Compaction>,
}

#[derive(Clone, Default, Deserialize, Serialize)]
#[serde(default)]
pub(crate) struct ChatAttachment {
    pub id: String,
    pub name: String,
    pub mime: String,
    pub size: i64,
    #[serde(skip_serializing_if = "super::zero")]
    pub drive_file_id: i64,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub missing: bool,
}

#[derive(Default, Deserialize, Serialize)]
#[serde(default)]
pub(crate) struct ConversationStorage {
    pub record_bytes: i64,
    pub attachment_bytes: i64,
    pub total_bytes: i64,
    pub attachment_count: i64,
    pub missing_count: i64,
    #[serde(skip_serializing_if = "super::zero")]
    pub drive_attachment_count: i64,
    #[serde(skip_serializing_if = "super::zero")]
    pub drive_attachment_bytes: i64,
}

#[derive(Default, Deserialize, Serialize)]
#[serde(default)]
pub(crate) struct CompactProgress {
    pub batch: i64,
    pub batches: i64,
    pub attempt: i64,
    pub started: String,
    pub duration_ms: i64,
    pub endpoint: String,
    pub protocol: String,
    pub usage: Usage,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub error_code: String,
    #[serde(deserialize_with = "null_vec")]
    pub steps: Vec<ModelStep>,
}

#[cfg(test)]
#[test]
fn compact_progress_round_trips_old_and_partial_observations() {
    use serde_json::json;
    for (usage, output_reported) in [
        (json!({"reported":true,"input":0,"output":4}), None),
        (
            json!({"reported":true,"input":0,"output_reported":false,"partial":true}),
            Some(false),
        ),
    ] {
        let progress: CompactProgress = serde_json::from_value(json!({
            "attempt":2,"error_code":"OUTPUT_LIMIT","usage":usage,
            "steps":[{"usage":usage,"stop_reason":"length"},{"usage":{"reported":false}}]
        }))
        .unwrap();
        assert_eq!(progress.usage.input, 0);
        assert_eq!(progress.usage.output_reported, output_reported);
        assert_eq!(progress.steps[0].usage.output_reported, output_reported);
        assert_eq!(progress.steps[0].stop_reason, "length");
        let encoded = serde_json::to_value(progress).unwrap();
        assert_eq!(
            encoded["usage"].get("output_reported"),
            output_reported.map(serde_json::Value::from).as_ref()
        );
        assert_eq!(encoded["steps"][1]["usage"]["reported"], false);
    }
}

#[derive(Default, Deserialize, Serialize)]
#[serde(default)]
pub(crate) struct ChatTurn {
    #[serde(deserialize_with = "null_vec")]
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub steering: Vec<SteeringInstruction>,
    pub retryable: bool,
    #[serde(skip_deserializing, skip_serializing_if = "String::is_empty")]
    pub resume_policy: String,
    #[serde(skip_deserializing, skip_serializing_if = "Option::is_none")]
    pub execution_id: Option<crate::Uuid>,
    #[serde(deserialize_with = "null_vec")]
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub attachments: Vec<ChatAttachment>,
    pub id: String,
    pub prompt: String,
    pub request_id: String,
    pub status: String,
    pub started: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub finished: Option<String>,
    pub result: RunResult,
}

#[derive(Default, Deserialize, Serialize)]
#[serde(default)]
pub(crate) struct Compaction {
    pub through: i64,
    pub summary: String,
    pub created: String,
    pub model: String,
    pub usage: Usage,
    pub duration_ms: i64,
}

#[derive(Default, Deserialize, Serialize)]
#[serde(default)]
pub(crate) struct Usage {
    pub partial: bool,
    pub input: i64,
    pub output: i64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub input_reported: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub output_reported: Option<bool>,
    pub cached: i64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cache_created: Option<i64>,
    pub reasoning: i64,
    pub reported: bool,
    pub cache_reported: bool,
    pub reasoning_reported: bool,
}

#[derive(Default, Deserialize, Serialize)]
#[serde(default)]
pub(crate) struct ModelStep {
    #[serde(skip_serializing_if = "super::zero")]
    pub context_window: i64,
    #[serde(skip_serializing_if = "super::zero")]
    pub max_output_tokens: i64,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub stop_reason: String,
    pub loaded_tools: Option<Vec<String>>,
    pub tool_schema_bytes: i64,
    pub catalog_schema_bytes: i64,
    pub catalog_tool_count: i64,
    pub started: String,
    pub requested_streaming: bool,
    pub streaming: bool,
    pub output_characters: i64,
    #[serde(deserialize_with = "null_vec")]
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub tool_calls: Vec<ToolCall>,
    pub http_status: i64,
    pub request_id: String,
    pub round: i64,
    pub model: String,
    pub text: String,
    pub reasoning: String,
    pub usage: Usage,
    pub duration_ms: i64,
    pub first_token_ms: Option<i64>,
    pub first_text_ms: Option<i64>,
}

#[derive(Default, Deserialize, Serialize)]
#[serde(default)]
pub(crate) struct SteeringInstruction {
    pub id: String,
    pub request_id: String,
    pub message: String,
    pub created: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub applied_at: Option<String>,
    pub status: String,
}

#[derive(Default, Deserialize, Serialize)]
#[serde(default)]
pub(crate) struct RunResult {
    #[cfg(feature = "http")]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub subagent_access: Option<astering_agent_runtime::ChildAccess>,
    #[serde(skip_serializing_if = "std::collections::BTreeMap::is_empty")]
    pub subagent_servers: std::collections::BTreeMap<String, String>,
    #[serde(deserialize_with = "null_vec")]
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub subagents: Vec<SubagentTask>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub context_status: Option<ContextStatus>,
    #[serde(skip_serializing_if = "super::zero")]
    pub segment_count: i64,
    #[serde(deserialize_with = "null_vec")]
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub auto_compactions: Vec<AutoCompaction>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub configuration: Option<AssistantOptions>,
    pub requested_model: String,
    pub model: String,
    pub protocol: String,
    pub endpoint: String,
    pub system_prompt: String,
    #[serde(deserialize_with = "null_vec")]
    pub steps: Vec<ModelStep>,
    pub usage: Usage,
    pub duration_ms: i64,
    pub first_token_ms: Option<i64>,
    pub first_text_ms: Option<i64>,
    pub trace_id: String,
    pub stage: String,
    pub error_code: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pending: Option<Operation>,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub question: String,
    #[serde(deserialize_with = "null_vec")]
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub choices: Vec<String>,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub pause: String,
    #[serde(deserialize_with = "null_vec")]
    pub operations: Vec<Operation>,
    pub budget: RunBudget,
    pub error: String,
    pub reply: String,
    #[serde(deserialize_with = "null_vec")]
    pub actions: Vec<Action>,
}

#[derive(Default, Deserialize, Serialize)]
#[serde(default)]
pub(crate) struct ToolCall {
    pub id: String,
    pub r#type: String,
    pub function: FunctionCall,
}

#[derive(Default, Deserialize, Serialize)]
#[serde(default)]
pub(crate) struct SubagentTask {
    pub stage: String,
    #[serde(deserialize_with = "null_vec")]
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub auto_compactions: Vec<AutoCompaction>,
    pub id: String,
    pub goal: String,
    pub status: String,
    pub started: String,
    pub model: String,
    #[serde(deserialize_with = "null_vec")]
    pub steps: Vec<ModelStep>,
    #[serde(deserialize_with = "null_vec")]
    pub actions: Vec<Action>,
    pub usage: Usage,
    pub duration_ms: i64,
    pub reply: String,
    pub error: String,
}

#[derive(Default, Deserialize, Serialize)]
#[serde(default)]
pub(crate) struct ContextStatus {
    pub tokens: i64,
    pub estimated: bool,
    pub context_window: i64,
    pub threshold_tokens: i64,
    pub source: String,
}

#[derive(Default, Deserialize, Serialize)]
#[serde(default)]
pub(crate) struct AutoCompaction {
    pub id: String,
    pub status: String,
    pub started: String,
    pub before_tokens: i64,
    pub after_tokens: i64,
    pub attachment_count: i64,
    pub summary: String,
    pub usage: Usage,
    pub duration_ms: i64,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub error: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub progress: Option<CompactProgress>,
}

#[derive(Default, Deserialize, Serialize)]
#[serde(default)]
pub(crate) struct AssistantOptions {
    pub tool_modules: ToolModules,
    #[serde(deserialize_with = "null_vec")]
    pub mcp_server_ids: Vec<String>,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub stop_at_segment_limit: bool,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub enable_subagents: bool,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub search_mode: String,
    pub connection_id: String,
    pub project_id: i64,
    pub mode: String,
    pub allow_delete: bool,
    pub approval: String,
    #[serde(deserialize_with = "null_vec")]
    pub write_project_ids: Vec<i64>,
    pub max_rounds: i64,
    pub max_operations: i64,
    pub timeout_seconds: i64,
    pub token_budget: i64,
}

#[derive(Default, Deserialize, Serialize)]
#[serde(default)]
pub(crate) struct Operation {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub external: Option<MCPPreparedOperation>,
    pub id: String,
    pub tool: String,
    pub arguments: String,
    pub status: String,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub before: String,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub after: String,
    #[serde(deserialize_with = "null_vec")]
    pub project_ids: Vec<i64>,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub version: String,
    pub units: i64,
    pub verified: bool,
    pub approved: bool,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub error_code: String,
}

#[derive(Default, Deserialize, Serialize)]
#[serde(default)]
pub(crate) struct RunBudget {
    pub round_limit: i64,
    pub operation_limit: i64,
    pub rounds: i64,
    pub operations: i64,
    pub token_limit: i64,
    pub timeout_seconds: i64,
}

#[derive(Default, Deserialize, Serialize)]
#[serde(default)]
pub(crate) struct Action {
    #[serde(skip_serializing_if = "String::is_empty")]
    pub result_ref: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub search: Option<WebSearchResult>,
    pub round: i64,
    pub tool: String,
    pub arguments: String,
    pub result: String,
    pub success: bool,
    pub duration_ms: i64,
}

#[derive(Default, Deserialize, Serialize)]
#[serde(default)]
pub(crate) struct FunctionCall {
    pub name: String,
    pub arguments: String,
}

#[derive(Default, Deserialize, Serialize)]
#[serde(default)]
pub(crate) struct ToolModules {
    #[serde(skip_serializing_if = "String::is_empty")]
    pub project_tasks: String,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub compass: String,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub notes: String,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub wellness: String,
}

#[derive(Default, Deserialize, Serialize)]
#[serde(default)]
pub(crate) struct MCPPreparedOperation {
    pub server_id: String,
    pub server_name: String,
    pub tool: String,
    pub read_only: bool,
    pub destructive: bool,
    pub connection_revision: String,
    pub definition_hash: String,
    pub version: String,
}

#[derive(Default, Deserialize, Serialize)]
#[serde(default)]
pub(crate) struct WebSearchResult {
    pub protocol: String,
    pub endpoint: String,
    pub query: String,
    pub verified: bool,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub summary: String,
    pub sources: Option<Vec<WebSource>>,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub search_entry_point: String,
    pub duration_ms: i64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub step: Option<ModelStep>,
}

#[derive(Default, Deserialize, Serialize)]
#[serde(default)]
pub(crate) struct WebSource {
    pub title: String,
    pub url: String,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub snippet: String,
}

#[cfg(test)]
mod usage_tests {
    use super::*;
    use serde_json::{from_value, json, to_value};

    #[test]
    fn old_usage_round_trip_omits_unknown_cache_creation_and_keeps_zero() {
        let v = json!({"partial":false,"input":24,"output":6,"cached":3,"reasoning":0,
            "reported":true,"cache_reported":true,"reasoning_reported":false});
        let mut usage: Usage = from_value(v.clone()).unwrap();
        assert_eq!(to_value(&usage).unwrap(), v);
        usage.cache_created = Some(0);
        let zero = to_value(&usage).unwrap();
        assert_eq!(zero["cache_created"], 0);
        assert_eq!(from_value::<Usage>(zero).unwrap().cache_created, Some(0));
    }
}
