//! Both the typed, completed history and a single live JSON checkpoint feed the
//! same validation path. Only the small integer scope needs decoding for live
//! writes. Borrow arguments and results even if they exceed the display limit.
use super::{Action, HistoricalResult, Operation};
use serde::{Deserialize, de::IgnoredAny};

#[derive(Deserialize)]
pub(super) struct Checkpoint<'a> {
    #[serde(borrow)]
    pub operations: Vec<Write<'a, Vec<i64>>>,
    #[serde(borrow)]
    pub actions: Option<Vec<Reply<'a>>>,
}

#[derive(Clone, Copy, Default, Deserialize)]
#[serde(default)]
pub(super) struct Reply<'a> {
    pub result_ref: &'a str,
    tool: &'a str,
    arguments: &'a str,
    result: &'a str,
    success: bool,
}

impl<'a> From<&'a Action> for Reply<'a> {
    fn from(a: &'a Action) -> Self {
        Self {
            result_ref: &a.result_ref,
            tool: &a.tool,
            arguments: &a.arguments,
            result: &a.result,
            success: a.success,
        }
    }
}

#[derive(Default, Deserialize)]
#[serde(default)]
pub(super) struct Write<'a, P> {
    pub id: &'a str,
    pub tool: &'a str,
    pub arguments: &'a str,
    pub verified: bool,
    pub status: &'a str,
    pub error_code: &'a str,
    external: Option<IgnoredAny>,
    project_ids: Option<P>,
}

impl<'a> From<&'a Operation> for Write<'a, &'a [i64]> {
    fn from(op: &'a Operation) -> Self {
        Self {
            id: &op.id,
            tool: &op.tool,
            arguments: &op.arguments,
            verified: op.verified,
            status: &op.status,
            error_code: &op.error_code,
            external: op.external.as_ref().map(|_| IgnoredAny),
            project_ids: Some(&op.project_ids),
        }
    }
}

impl<'a> Write<'a, Vec<i64>> {
    pub fn view(&'a self) -> Write<'a, &'a [i64]> {
        Write {
            id: self.id,
            tool: self.tool,
            arguments: self.arguments,
            verified: self.verified,
            status: self.status,
            error_code: self.error_code,
            external: self.external,
            project_ids: self.project_ids.as_deref(),
        }
    }
}

impl<'a> Reply<'a> {
    pub fn evidence(&self, op: Option<&Write<'a, &'a [i64]>>) -> Option<HistoricalResult<'a>> {
        if !self.success
            || op.is_some_and(|op| {
                op.external.is_some()
                    || op.tool != self.tool
                    || op.arguments != self.arguments
                    || op.id != self.result_ref
                    || op.status != "succeeded"
            })
        {
            return None;
        }
        Some(HistoricalResult {
            request_content: false,
            tool: self.tool,
            arguments: self.arguments,
            result: self.result,
            project_ids: op.and_then(|o| o.project_ids).unwrap_or_default(),
            has_operation: op.is_some(),
        })
    }
}
