//! Recovery from a trusted local .81 checkpoint. An imported proposal has
//! never been approved in this runtime. Always obtain a fresh plan and review.
use super::*;

impl State {
    pub fn with_v81_checkpoint(
        mut self,
        result: Value,
        pending: Vec<Call>,
    ) -> std::result::Result<Self, ToolError> {
        if self.input.approval != crate::Approval::Review
            || !self.input.mcp_server_ids.is_empty()
            || self.history_start >= self.messages.len()
            || !result.is_object()
            || !self.pending.is_empty()
        {
            return Err(ToolError::Denied);
        }
        self.pending = Self::v81_calls(&self.messages, &result, &pending)?;
        let review = result["pause"] == "review";
        let prompt = self.result["system_prompt"].take();
        self.usage =
            serde_json::from_value(result["usage"].clone()).map_err(|_| ToolError::Invalid)?;
        self.result = result;
        self.result["configuration"] = json!(self.input);
        self.result["system_prompt"] = prompt;
        self.preview = None;
        self.interactive = true;
        self.approved = false;
        self.force_review = review;
        Ok(self)
    }

    /// Match each .81 call to its terminal receipt or to its single outstanding
    /// proposal. A valid JSON array alone does not establish a safe boundary.
    pub fn v81_calls(
        messages: &[Message],
        result: &Value,
        pending: &[Call],
    ) -> std::result::Result<VecDeque<Call>, ToolError> {
        if pending.len() > 128 {
            return Err(ToolError::Invalid);
        }
        let mut decoded_calls = VecDeque::new();
        let mut outstanding: VecDeque<&Call> = VecDeque::new();
        for m in messages {
            if m.role == "tool" {
                let Some(call) = outstanding.pop_front() else {
                    return Err(ToolError::Invalid);
                };

                if call.id != m.tool_call_id || !m.tool_calls.is_empty() {
                    return Err(ToolError::Invalid);
                }
                continue;
            }
            if !outstanding.is_empty()
                || !matches!(m.role.as_str(), "user" | "system" | "assistant")
                || !m.tool_calls.is_empty() && m.role != "assistant"
            {
                return Err(ToolError::Invalid);
            }
            let mut ids = BTreeSet::new();
            for c in &m.tool_calls {
                if c.id.is_empty() || !ids.insert(&c.id) {
                    return Err(ToolError::Invalid);
                }
                outstanding.push_back(c);
            }
        }
        if pending.len() != outstanding.len() {
            return Err(ToolError::Invalid);
        }
        for (original, call) in outstanding.into_iter().zip(pending) {
            let decoded = discovery::unpack(call, &[]);
            // The older "edit" operation may have replaced arguments. Only the
            // pending arguments go through the new planner, never the originals.
            if original.id != call.id
                || discovery::unpack(original, &[]).function.name != decoded.function.name
                || matches!(
                    decoded.function.name.as_str(),
                    "invoke_tool" | "call_mcp_tool" | "find_mcp_tools"
                )
            {
                return Err(ToolError::Invalid);
            }
            decoded.args()?;
            decoded_calls.push_back(decoded);
        }
        let review = result["pause"] == "review";
        if review
            && decoded_calls
                .front()
                .is_none_or(|c| result["pending"]["tool"] != c.function.name)
            || result["pause"] == "question"
                && decoded_calls
                    .front()
                    .is_none_or(|c| c.function.name != "ask_user")
        {
            return Err(ToolError::Invalid);
        }
        Ok(decoded_calls)
    }

    /// The caller checks that the encrypted turn is the last one and that
    /// its public view is retryable. Independently validate the private state.
    pub(super) fn model_boundary(&self) -> bool {
        let r = &self.result;
        self.pending.is_empty()
            && self.preview.is_none()
            && !self.approved
            && matches!(r["stage"].as_str(), Some("model" | "compacting"))
            && r["pending"].is_null()
            && r["pause"].as_str().is_none_or(str::is_empty)
            && !matches!(
                r["error_code"].as_str(),
                Some("SAVE_FAILED" | "WRITE_UNCERTAIN")
            )
            && r["operations"].as_array().is_none_or(|ops| {
                ops.iter().all(|op| {
                    matches!(
                        op["status"].as_str(),
                        Some("succeeded" | "failed" | "rejected")
                    ) && op["error_code"] != "WRITE_UNCERTAIN"
                })
            })
    }
}
