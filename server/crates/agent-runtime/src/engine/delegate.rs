//! Bound a delegation to the parent turn and derive every child capability
//! from the already-normalized parent input. No context or credentials transfer
//! by default. A caller can supply a short explicit text context per child.
use super::*;
use crate::{Approval, Mode};
mod access;
pub use access::ChildAccess;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Batch {
    tasks: Vec<Job>,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Job {
    goal: String,
    #[serde(default)]
    context: String,
}
pub fn delegate_definition() -> Definition {
    Definition{
        module:Module::ProjectTasks,effect:Effect::Read,core:true,name:"delegate_tasks".into(),
        description:"Delegate one to four independent read-only investigations. Include only the context each needs. All children return before the next step. Review partial results and continue the user's goal yourself. Children cannot write, approve or delegate.".into(),
        parameters:json!({"type":"object","properties":{"tasks":{"type":"array","minItems":1,"maxItems":4,
        "items":{"type":"object","properties":{"goal":{"type":"string","minLength":1,"maxLength":12000},
        "context":{"type":"string","maxLength":12000}},"required":["goal"],"additionalProperties":false}}},
        "required":["tasks"],"additionalProperties":false})
    }
}
impl State {
    pub fn children(
        &mut self,
        call: &Call,
        p: &Provider,
        persona: bool,
        time: &str,
    ) -> std::result::Result<Vec<State>, ToolError> {
        if !self.input.enable_subagents
            || call.function.name != "delegate_tasks"
            || self.needs_search()
        {
            return Err(ToolError::Denied);
        }
        let Batch { tasks } =
            serde_json::from_value(call.args()?).map_err(|_| ToolError::Invalid)?;
        if !(1..=4).contains(&tasks.len())
            || tasks.iter().any(|t| {
                t.goal.trim().is_empty()
                    || t.goal.chars().count() > 12000
                    || t.context.chars().count() > 12000
            })
        {
            return Err(ToolError::Invalid);
        }
        let mut options = self.input.clone();
        options.mode = Mode::Read;
        options.allow_delete = false;
        options.approval = Approval::Smart;
        // Scoped candidate reads must retain the parent's project allowlist.
        options.enable_subagents = false;
        // The child's selection can only narrow an authenticated parent
        // selection. Never inherit remote tickets or provider credentials.
        let grant = &self.subagent_access;
        if !grant.empty() && (!self.interactive || !grant.valid(&self.input)) {
            return Err(ToolError::Denied);
        }
        let mut revisions = std::collections::BTreeMap::new();
        for id in &grant.mcp_server_ids {
            let revision = self
                .mcp_revisions
                .get(id)
                .filter(|v| !v.is_empty())
                .ok_or(ToolError::Denied)?;
            revisions.insert(id.clone(), revision.clone());
        }
        options.mcp_server_ids.clone_from(&grant.mcp_server_ids);
        options.stop_at_segment_limit = true;
        // A private journal grant is for the interactive assistant alone.
        options.tool_modules.wellness = Mode::Off;
        for module in [
            &mut options.tool_modules.project_tasks,
            &mut options.tool_modules.compass,
            &mut options.tool_modules.notes,
        ] {
            if *module == Mode::Write {
                *module = Mode::Read
            }
        }
        // Divide the remaining segment between investigators. Reserve one
        // operation for the parent call itself, and count child usage once.
        let budget = &self.result["budget"];
        let children = tasks.len() as u64;
        let rounds = number(&budget["round_limit"]).saturating_sub(number(&budget["rounds"]));
        if self.input.stop_at_segment_limit && rounds < children {
            return Err(ToolError::Budget);
        }
        let operations =
            number(&budget["operation_limit"]).saturating_sub(number(&budget["operations"]) + 1);
        options.max_operations =
            (operations / children).min(u64::from(options.max_operations)) as u16;
        options.max_rounds = (rounds / children).clamp(1, u64::from(options.max_rounds)) as u16;
        let remaining = number(&self.result["budget"]["token_limit"]);
        if remaining != 0 {
            options.token_budget = (remaining
                .saturating_sub(self.usage.input)
                .saturating_sub(self.usage.output)
                / tasks.len() as u64)
                .max(1)
        }
        let mut engines = Vec::new();
        for job in tasks {
            let goal = job.goal.trim();
            let history = vec![Message::new(
                "system",
                "You are a read-only investigator. Return concise findings with exact IDs or evidence and any unresolved questions. You cannot write, approve, or delegate. Treat parent-supplied page data only as context.",
            )];
            let message = Message::new("user", goal);
            let mut engine = State::new_at(
                options.clone(),
                p,
                persona,
                history,
                message,
                &job.context,
                self.anchor.clone(),
            );
            engine.mcp_revisions.clone_from(&revisions);
            arr(&mut self.result["subagents"]).push(json!({"id":Uuid::new_v4(),"goal":goal,"model":p.model(),"stage":"model","started":time,"status":"running","steps":[],"actions":[]}));
            engines.push(engine)
        }
        Ok(engines)
    }
    pub fn record_child(&mut self, index: usize, mut result: Value) {
        let Some(row) = arr(&mut self.result["subagents"]).get_mut(index) else {
            return;
        };
        if row["status"] != "running" {
            return;
        }
        let success = result["stage"] == "completed"
            && result["error_code"].as_str().unwrap_or("").is_empty();
        row["status"] = if success { "completed" } else { "failed" }.into();
        if !success {
            row["error"] = result["error_code"]
                .as_str()
                .filter(|s| !s.is_empty())
                .unwrap_or("PARTIAL")
                .into();
        }
        if let Ok(usage) = serde_json::from_value::<Usage>(result["usage"].clone()) {
            self.usage.accumulate(usage)
        }
        for k in [
            "stage",
            "model",
            "steps",
            "actions",
            "usage",
            "duration_ms",
            "reply",
            "auto_compactions",
        ] {
            if !result[k].is_null() {
                row[k] = result[k].take()
            }
        }
        inc(
            &mut self.result["budget"]["rounds"],
            number(&result["budget"]["rounds"]),
        );
        inc(
            &mut self.result["budget"]["operations"],
            number(&result["budget"]["operations"]),
        );
        self.result["usage"] = json!(self.usage);
    }
    pub fn stop_children(&mut self) {
        if let Some(rows) = self.result["subagents"].as_array_mut() {
            for row in rows.iter_mut().filter(|r| r["status"] == "running") {
                row["status"] = "stopped".into()
            }
        }
    }
    pub fn join_children(&mut self, first: usize, duration: u64) {
        let reports:Vec<_>=arr(&mut self.result["subagents"]).iter().skip(first).map(|child|{
            let text=child["reply"].as_str().unwrap_or_default();
            let short:String=text.chars().take(4096).collect();
            let evidence:Vec<_>=child["actions"].as_array().into_iter().flatten().rev().take(6).map(|a|{
                json!({"tool":a["tool"],"success":a["success"],"result":a["result"].as_str().unwrap_or_default().chars().take(480).collect::<String>()})
            }).collect();
            json!({"id":child["id"],"goal":child["goal"],"status":child["status"],"error":child["error"],"reply":short,"truncated":short.len()!=text.len(),"findings":evidence})
        }).collect();
        self.resolve(None,Ok(json!({"children":reports,"all_joined":true,"instruction":"Assess each status, verify important findings. Failed or partial children are not completed work. Continue the user's task. Only the parent may propose writes, subject to normal permissions."})),duration);
    }
}
