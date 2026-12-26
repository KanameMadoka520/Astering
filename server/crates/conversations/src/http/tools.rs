use astering_agent_runtime::{Call, Definition, Options, Plan, ToolError, async_trait};
use astering_identity::Principal;
use serde_json::Value;
use uuid::Uuid;

/// Proof of an exact content-addressed image in the authenticated actor's
/// current conversation. No constructor, serialization, path or file bytes
/// cross the domain boundary. Recreated on approval and again on execution.
pub struct ChatImage {
    pub(crate) actor: i64,
    pub(crate) file: i64,
    pub(crate) hash: String,
    pub(crate) mime: String,
    pub(crate) size: i64,
}
impl ChatImage {
    pub fn file_id(&self) -> i64 {
        self.file
    }
    pub fn size(&self) -> i64 {
        self.size
    }
    pub fn mime(&self) -> &str {
        &self.mime
    }
    pub fn matches(&self, actor: &Principal, hash: &str) -> bool {
        self.actor == actor.user_id.get() && self.hash == hash
    }
}
/// Catalog entries are potential capabilities, never grants. The principal is
/// extracted by Identity. Implementations must scope each lookup to that actor
/// and re-check versions, permission and target projects in the same SQL
/// transaction that commits the write. Never replay an indeterminate operation.
#[async_trait]
pub trait Tools: Send + Sync {
    async fn catalog(
        &self,
        _actor: &Principal,
        _options: &Options,
    ) -> Result<Vec<Definition>, ToolError> {
        Ok(vec![])
    }
    async fn prepare(&self, _actor: &Principal, _call: &Call) -> Result<Plan, ToolError> {
        Err(ToolError::Denied)
    }
    async fn prepare_image(
        &self,
        _actor: &Principal,
        _call: &Call,
        _source: Option<&ChatImage>,
    ) -> Result<Plan, ToolError> {
        Err(ToolError::Denied)
    }
    async fn execute_image(
        &self,
        _actor: &Principal,
        _call: &Call,
        _source: Option<&ChatImage>,
        _plan: &Plan,
        _operation_id: Uuid,
    ) -> Result<Value, ToolError> {
        Err(ToolError::Denied)
    }
    async fn execute(
        &self,
        _actor: &Principal,
        _call: &Call,
        _plan: &Plan,
        _operation_id: Uuid,
    ) -> Result<Value, ToolError> {
        Err(ToolError::Denied)
    }
}

pub(super) struct Disabled;
impl Tools for Disabled {}
