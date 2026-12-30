use super::{
    null_vec,
    wire::{AssistantOptions, Conversation, RunResult},
};
use crate::Result;
use serde::{Deserialize, de::IgnoredAny};
use std::collections::HashSet;

#[derive(Default, Deserialize)]
#[serde(default)]
struct Call {
    id: String,
}

#[derive(Default, Deserialize)]
#[serde(default)]
struct Message {
    role: String,
    tool_call_id: String,
    #[serde(deserialize_with = "null_vec")]
    tool_calls: Vec<Call>,
}

#[derive(Default, Deserialize)]
#[serde(default)]
struct Proof {
    input: AssistantOptions,
    #[serde(deserialize_with = "null_vec")]
    pending: Vec<IgnoredAny>,
    approved: Option<IgnoredAny>,
    #[serde(deserialize_with = "null_vec")]
    messages: Vec<Message>,
    result: ResultState,
}

#[derive(Default, Deserialize)]
#[serde(default)]
struct Step {
    status: String,
    error_code: String,
}

#[derive(Default, Deserialize)]
#[serde(default)]
struct ResultState {
    stage: String,
    pending: Option<IgnoredAny>,
    pause: String,
    error_code: String,
    #[serde(deserialize_with = "null_vec")]
    operations: Vec<Step>,
}

impl ResultState {
    fn settled(&self) -> bool {
        matches!(self.stage.as_str(), "model" | "compacting")
            && self.pending.is_none()
            && self.pause.is_empty()
            && !matches!(self.error_code.as_str(), "SAVE_FAILED" | "WRITE_UNCERTAIN")
            && self
                .operations
                .iter()
                .all(|op| is_final(&op.status, &op.error_code))
    }
}

#[derive(Default, Deserialize)]
#[serde(default)]
struct Private {
    #[serde(deserialize_with = "null_vec")]
    states: Vec<Option<Proof>>,
    #[serde(deserialize_with = "null_vec")]
    contexts: Vec<Option<Vec<Message>>>,
}

fn is_final(status: &str, code: &str) -> bool {
    matches!(status, "succeeded" | "failed" | "rejected") && code != "WRITE_UNCERTAIN"
}

fn settled(run: &RunResult) -> bool {
    matches!(run.stage.as_str(), "model" | "compacting")
        && run.pending.is_none()
        && run.pause.is_empty()
        && !matches!(run.error_code.as_str(), "SAVE_FAILED" | "WRITE_UNCERTAIN")
        && run
            .operations
            .iter()
            .all(|op| is_final(&op.status, &op.error_code))
}

fn complete(messages: &[Message]) -> bool {
    let mut pending = HashSet::new();
    for m in messages {
        match m.role.as_str() {
            "tool" if pending.remove(m.tool_call_id.as_str()) => (),
            "tool" => return false,
            _ if !pending.is_empty() => return false,
            "assistant" => {
                for call in &m.tool_calls {
                    if call.id.is_empty() || !pending.insert(call.id.as_str()) {
                        return false;
                    }
                }
            }
            _ => (),
        }
    }
    !messages.is_empty() && pending.is_empty()
}

impl AssistantOptions {
    fn normalized(mut self) -> Self {
        if self.search_mode.is_empty() {
            self.search_mode = "auto".into();
        }
        if self.mode.is_empty() {
            self.mode = "read".into();
        }
        if self.approval.is_empty() {
            self.approval = "smart".into();
        }
        if self.max_rounds == 0 {
            self.max_rounds = 16;
        }
        if self.max_operations == 0 {
            self.max_operations = 40;
        }
        if self.timeout_seconds == 0 {
            self.timeout_seconds = 180;
        }
        self.allow_delete &= self.mode == "write";
        let m = &mut self.tool_modules;
        for (field, default) in [
            (&mut m.project_tasks, "write"),
            (&mut m.compass, "off"),
            (&mut m.notes, "off"),
            (&mut m.wellness, "off"),
        ] {
            match field.as_str() {
                "" => *field = default.into(),
                "write" | "read" | "off" => (),
                _ => *field = "off".into(),
            }
        }
        self
    }

    fn valid(&self) -> bool {
        let m = &self.tool_modules;
        let mut seen = HashSet::new();
        matches!(self.search_mode.as_str(), "" | "auto" | "off" | "required")
            && matches!(self.mode.as_str(), "read" | "write")
            && matches!(
                self.approval.as_str(),
                "smart" | "review" | "auto" | "unattended"
            )
            && (self.mode == "write" || !self.allow_delete)
            && self.project_id >= 0
            && self.connection_id.len() <= 80
            && (1..=40).contains(&self.max_rounds)
            && (1..=100).contains(&self.max_operations)
            && (1..=600).contains(&self.timeout_seconds)
            && (0..=1_000_000).contains(&self.token_budget)
            && self.write_project_ids.len() <= 50
            && self.mcp_server_ids.len() <= 20
            && self
                .mcp_server_ids
                .iter()
                .all(|id| !id.trim().is_empty() && id.len() <= 80 && seen.insert(id))
            && [&m.project_tasks, &m.compass, &m.notes, &m.wellness]
                .iter()
                .all(|s| matches!(s.as_str(), "" | "off" | "read" | "write"))
    }
}

fn interrupt(run: &mut RunResult) {
    run.error_code = "INTERRUPTED".into();
    for op in &mut run.operations {
        if op.status == "running" {
            op.status = "unknown".into();
        }
    }
    for task in &mut run.subagents {
        if task.status == "running" {
            task.status = "stopped".into();
            task.error = "INTERRUPTED".into();
        }
    }
    for compact in &mut run.auto_compactions {
        if compact.status == "running" {
            compact.status = "failed".into();
            compact.error = "INTERRUPTED: previous context retained".into();
        }
    }
}

pub(super) fn recover(out: &mut Conversation, raw: &[u8], live: bool) -> Result<()> {
    if out.compacting {
        out.compacting = false;
        out.compact_text.clear();
        out.compact_error = "INTERRUPTED".into();
    }
    let mut private: Private = serde_json::from_slice(raw)?;
    let count = out.turns.len();
    for (i, turn) in out.turns.iter_mut().enumerate() {
        let interrupted = turn.status == "running" && (!live || i + 1 != count);
        if interrupted {
            turn.status = "interrupted".to_owned();
            interrupt(&mut turn.result);
        }
        let can_retry = i + 1 == count
            && (matches!(turn.status.as_str(), "failed" | "interrupted")
                || (turn.status == "stopped"
                    && turn.steering.iter().any(|entry| entry.status == "pending")))
            && settled(&turn.result);
        if let Some(state) = private.states.get_mut(i).and_then(Option::take) {
            let safe = state.pending.is_empty()
                && state.approved.is_none()
                && complete(&state.messages)
                && if interrupted {
                    settled(&turn.result)
                } else {
                    state.result.settled()
                };
            if !interrupted || safe {
                turn.result.configuration = Some(state.input.normalized());
            }
            turn.retryable = can_retry && safe;
        } else {
            turn.retryable = can_retry
                && turn.status == "failed"
                && turn
                    .result
                    .configuration
                    .as_ref()
                    .is_some_and(AssistantOptions::valid)
                && !turn.result.system_prompt.is_empty()
                && private
                    .contexts
                    .get(i)
                    .and_then(Option::as_ref)
                    .is_some_and(|history| {
                        history.first().is_some_and(|m| m.role == "user") && complete(history)
                    });
        }
    }
    Ok(())
}
