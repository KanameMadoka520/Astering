use crate::{Failure, Result};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::BTreeSet;

#[derive(Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Mode {
    Off,
    #[default]
    Read,
    Write,
}

#[derive(Clone, Copy, Serialize, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub struct Modules {
    pub project_tasks: Mode,
    pub compass: Mode,
    pub notes: Mode,
    pub wellness: Mode,
}
impl Default for Modules {
    fn default() -> Self {
        Self {
            project_tasks: Mode::Write,
            compass: Mode::Off,
            notes: Mode::Off,
            wellness: Mode::Off,
        }
    }
}

#[derive(Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Approval {
    #[default]
    Smart,
    Review,
    Auto,
    Unattended,
}

#[derive(Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Search {
    #[default]
    Auto,
    Off,
    Required,
}

#[derive(Clone, Default, Serialize, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub struct Options {
    pub tool_modules: Modules,
    #[serde(deserialize_with = "list")]
    pub mcp_server_ids: Vec<String>,
    pub stop_at_segment_limit: bool,
    pub enable_subagents: bool,
    pub search_mode: Search,
    pub connection_id: String,
    pub project_id: i64,
    pub mode: Mode,
    pub allow_delete: bool,
    pub approval: Approval,
    #[serde(deserialize_with = "list")]
    pub write_project_ids: Vec<i64>,
    pub max_rounds: u16,
    pub max_operations: u16,
    pub timeout_seconds: u16,
    pub token_budget: u64,
}

pub fn list<'de, D: serde::Deserializer<'de>, T: Deserialize<'de>>(
    d: D,
) -> std::result::Result<Vec<T>, D::Error> {
    Ok(Option::<Vec<T>>::deserialize(d)?.unwrap_or_default())
}

#[derive(Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Module {
    ProjectTasks,
    Compass,
    Notes,
    Wellness,
}
#[derive(Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Effect {
    Read,
    Write,
    Notify,
    Delete,
}
#[derive(Clone, Serialize, Deserialize)]
pub struct Definition {
    pub module: Module,
    pub effect: Effect,
    pub name: String,
    pub description: String,
    pub parameters: Value,
    pub core: bool,
}
impl Definition {
    pub fn schema(&self) -> Value {
        serde_json::json!({"name":self.name,"description":self.description,"parameters":self.parameters})
    }
}
/// Prepared by the domain using authoritative records. The version must be
/// compared under the same transaction that applies the exact proposed change.
#[derive(Clone, PartialEq, Serialize, Deserialize)]
pub struct Plan {
    pub project_ids: Vec<i64>,
    pub units: u32,
    pub before: Value,
    pub after: Value,
    pub version: String,
}
impl Default for Plan {
    fn default() -> Self {
        Self {
            project_ids: vec![],
            units: 1,
            before: Value::Null,
            after: Value::Null,
            version: String::new(),
        }
    }
}
#[derive(thiserror::Error, Clone, Copy, Debug, PartialEq, Eq)]
pub enum ToolError {
    #[error("WEB_SEARCH_UNVERIFIED")]
    Unverified,
    #[error("TOOL_NOT_LOADED")]
    NotLoaded,
    #[error("TOOL_PERMISSION_DENIED")]
    Denied,
    #[error("INVALID_TOOL_ARGUMENTS")]
    Invalid,
    #[error("RESOURCE_UNAVAILABLE")]
    Missing,
    #[error("RESOURCE_CONFLICT")]
    Conflict,
    #[error("OPERATION_ALREADY_VERIFIED")]
    AlreadyVerified,
    #[error("WRITE_UNCERTAIN")]
    Unknown,
    #[error("TOOL_UNAVAILABLE")]
    Unavailable,
    #[error("BUDGET_EXHAUSTED")]
    Budget,
}

impl Options {
    pub fn normalized(mut self) -> Result<Self> {
        if self.max_rounds == 0 {
            self.max_rounds = 16
        }
        if self.max_operations == 0 {
            self.max_operations = 40
        }
        if self.timeout_seconds == 0 {
            self.timeout_seconds = 180
        }
        self.validate()?;
        Ok(self)
    }
    pub fn validate(&self) -> Result<()> {
        if self.project_id < 0
            || self.connection_id.len() > 80
            || self.mode == Mode::Off
            || self.allow_delete && self.mode != Mode::Write
            || !(1..=40).contains(&self.max_rounds)
            || !(1..=100).contains(&self.max_operations)
            || !(1..=600).contains(&self.timeout_seconds)
            || self.token_budget > 1_000_000
            || self.write_project_ids.len() > 50
            || self.write_project_ids.iter().any(|id| *id < 1)
            || self.mcp_server_ids.len() > 20
            || self
                .mcp_server_ids
                .iter()
                .any(|s| s.trim().is_empty() || s.len() > 80)
            || self.mcp_server_ids.iter().collect::<BTreeSet<_>>().len()
                != self.mcp_server_ids.len()
        {
            return Err(Failure::Invalid);
        }
        Ok(())
    }
    pub fn allows(&self, d: &Definition) -> bool {
        let mode = match d.module {
            Module::ProjectTasks => self.tool_modules.project_tasks,
            Module::Compass => self.tool_modules.compass,
            Module::Notes => self.tool_modules.notes,
            Module::Wellness => self.tool_modules.wellness,
        };
        mode != Mode::Off
            && self.mode != Mode::Off
            && (d.effect == Effect::Read
                || (mode == Mode::Write
                    && self.mode == Mode::Write
                    && (d.effect != Effect::Delete || self.allow_delete)))
    }
    /// Applies additional constraints only. A successful check is never an
    /// authorization to read or mutate domain records by itself.
    pub fn review(&self, d: &Definition, plan: &Plan) -> std::result::Result<bool, ToolError> {
        if !self.allows(d) || plan.units == 0 || plan.project_ids.iter().any(|id| *id <= 0) {
            return Err(ToolError::Denied);
        }
        if d.effect != Effect::Read && plan.version.is_empty() {
            return Err(ToolError::Invalid);
        }
        if d.module == Module::ProjectTasks
            && (d.effect != Effect::Read || d.name == "find_task_assignees")
            && !self.write_project_ids.is_empty()
            && (plan.project_ids.is_empty()
                || plan
                    .project_ids
                    .iter()
                    .any(|id| !self.write_project_ids.contains(id)))
        {
            return Err(ToolError::Denied);
        }
        if d.effect == Effect::Read {
            return Ok(false);
        }
        if matches!(
            d.name.as_str(),
            "share_project"
                | "update_project_share"
                | "remove_project_share"
                | "set_project_background"
                | "clear_project_background"
                | "save_chat_image_to_drive"
                | "attach_chat_files_to_task"
        ) && plan.after["request_review"] == true
        {
            return Ok(true);
        }
        Ok(match self.approval {
            Approval::Unattended => false,
            Approval::Review => true,
            _ => {
                d.effect != Effect::Write
                    || matches!(d.module, Module::Notes | Module::Compass | Module::Wellness)
                    || matches!(
                        d.name.as_str(),
                        "delete_bucket"
                            | "create_project"
                            | "update_project_announcement"
                            | "restore_project_version"
                            | "set_project_background"
                            | "save_chat_image_to_drive"
                            | "clear_project_background"
                            | "attach_chat_files_to_task"
                            | "insert_chat_image"
                            | "update_task_description_image"
                            | "remove_task_description_image"
                    )
                    || (self.approval == Approval::Smart
                        && (plan.units > 1
                            || matches!(
                                d.name.as_str(),
                                "bulk_update_tasks" | "reorder_view_tasks"
                            )))
            }
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn every_restriction_is_an_intersection() {
        let mut o = Options::default().normalized().unwrap();
        let mut def = Definition {
            module: Module::ProjectTasks,
            effect: Effect::Write,
            name: "move".into(),
            core: false,
            description: "move task".into(),
            parameters: Value::Null,
        };
        let mut plan = Plan {
            project_ids: vec![5, 7],
            version: "v1".into(),
            ..Default::default()
        };
        assert_eq!(o.review(&def, &plan), Err(ToolError::Denied));
        o.approval = Approval::Unattended;
        o.mode = Mode::Write;
        o.write_project_ids = vec![5];
        assert_eq!(o.review(&def, &plan), Err(ToolError::Denied));
        plan.project_ids.clear();
        assert_eq!(o.review(&def, &plan), Err(ToolError::Denied));
        plan.project_ids.push(5);
        assert_eq!(o.review(&def, &plan), Ok(false));
        for name in [
            "restore_project_version",
            "attach_chat_files_to_task",
            "insert_chat_image",
            "update_task_description_image",
            "remove_task_description_image",
        ] {
            def.name = name.into();
            for policy in [Approval::Smart, Approval::Auto, Approval::Review] {
                o.approval = policy;
                assert_eq!(o.review(&def, &plan), Ok(true));
            }
            o.approval = Approval::Unattended;
            assert_eq!(o.review(&def, &plan), Ok(false));
        }
        def.name = "attach_chat_files_to_task".into();
        plan.after = serde_json::json!({"request_review":true});
        assert_eq!(o.review(&def, &plan), Ok(true));
        plan.after = Value::Null;
        for name in ["bulk_update_tasks", "reorder_view_tasks"] {
            def.name = name.into();
            for units in [1, 2] {
                plan.units = units;
                o.approval = Approval::Smart;
                assert_eq!(o.review(&def, &plan), Ok(true));
                o.approval = Approval::Auto;
                assert_eq!(o.review(&def, &plan), Ok(false));
            }
        }
        o.approval = Approval::Unattended;
        plan.units = 1;
        plan.project_ids.push(8);
        assert_eq!(o.review(&def, &plan), Err(ToolError::Denied));
        plan.project_ids.pop();
        def.name = "delete_task".into();
        def.effect = Effect::Delete;
        assert_eq!(o.review(&def, &plan), Err(ToolError::Denied));
        o.allow_delete = true;
        assert_eq!(o.review(&def, &plan), Ok(false));
        o.approval = Approval::Auto;
        assert_eq!(o.review(&def, &plan), Ok(true));
        def.module = Module::Compass;
        def.effect = Effect::Read;
        assert_eq!(o.review(&def, &plan), Err(ToolError::Denied));
        def.module = Module::Notes;
        assert_eq!(o.review(&def, &plan), Err(ToolError::Denied));
    }
}
