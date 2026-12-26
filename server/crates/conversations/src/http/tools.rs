use astering_agent_runtime::{Call, Definition, Options, Plan, ToolError, async_trait};
use astering_identity::Principal;
use serde_json::Value;
use uuid::Uuid;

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
