use super::*;
use crate::http::resources::attachments::fingerprint;
use astering_agent_runtime::{Mode, Options, ToolError};
#[derive(Serialize)]
pub(in crate::http) struct Tool {
    pub name: String,
    pub description: String,
    pub parameters: Value,
    pub read_only: bool,
    pub destructive: bool,
    pub ticket: Value,
}
impl Connection {
    fn policy(&self, name: &str) -> (bool, bool) {
        if self.preset == "wallos" && self.url == "https://wallos.tcymc.space/api/agent/mcp.php" {
            return match name {
                "wallos_context"
                | "wallos_subscriptions_list"
                | "wallos_subscriptions_get"
                | "wallos_payments_list"
                | "wallos_references_list"
                | "wallos_budgets_get"
                | "wallos_audit_list" => (true, false),
                "wallos_subscriptions_create"
                | "wallos_subscriptions_update"
                | "wallos_subscriptions_restore"
                | "wallos_payments_create"
                | "wallos_payments_update"
                | "wallos_references_save"
                | "wallos_budgets_update" => (false, false),
                _ => (false, true),
            };
        }
        let read = self.read_tools.iter().any(|name_ok| name_ok == name);
        (read, !read)
    }
    pub(in crate::http) async fn catalog(&self, peer: &mut dyn Peer) -> Result<Vec<Tool>> {
        let mut catalog = vec![];
        for raw in peer.catalog().await.map_err(|_| Error::Remote)? {
            let name = raw["name"].as_str().ok_or(Error::InvalidPage)?;
            let (read_only, destructive) = self.policy(name);
            let ticket = json!({"name":name,"connection_revision":self.revision,"server_id":self.id,
              "schema_hash":fingerprint(raw.to_string().as_bytes())});
            catalog.push(Tool {
                name: name.into(),
                read_only,
                destructive,
                description: raw["description"].as_str().unwrap_or_default().into(),
                parameters: raw["inputSchema"].clone(),
                ticket,
            })
        }
        Ok(catalog)
    }
    pub(in crate::http) fn check(
        &self,
        tool: &Tool,
        input: &Options,
    ) -> std::result::Result<(), ToolError> {
        if !self.enabled || !input.mcp_server_ids.contains(&self.id) {
            return Err(ToolError::Denied);
        }
        if !tool.read_only
            && (input.mode != Mode::Write
                || !input.write_project_ids.is_empty()
                || !self.allow_write
                || tool.destructive && !self.allow_delete)
        {
            return Err(ToolError::Denied);
        }
        Ok(())
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn wallos_policy_requires_exact_name_and_origin() {
        let mut c = Connection {
            preset: "wallos".into(),
            url: "https://wallos.tcymc.space/api/agent/mcp.php".into(),
            ..Default::default()
        };
        assert_eq!(c.policy("wallos_context"), (true, false));
        assert_eq!(c.policy("wallos_subscriptions_update"), (false, false));
        assert_eq!(c.policy("wallos_payments_delete"), (false, true));
        assert_eq!(c.policy("wallos_context_clone"), (false, true));
        c.url = "https://test.invalid/api/agent/mcp.php".into();
        assert_eq!(c.policy("wallos_context"), (false, true));
        c.read_tools.push("wallos_context".into());
        assert_eq!(c.policy("wallos_context"), (true, false));
    }
}
