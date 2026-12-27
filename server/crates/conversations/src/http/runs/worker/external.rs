//! Discovery never sends model data to an external server. Execution uses
//! the current actor, checks the selected revision, re-opens a pinned peer,
//! re-reads the exact contract, validates arguments and compares the reviewed
//! proposal. A write whose delivery cannot be determined is never retried.
use super::*;
use crate::http::mcp::{self, Connection};
use crate::http::resources::attachments::fingerprint;
use astering_agent_runtime::{Plan, mcp::Peer};

type Outcome<T> = std::result::Result<T, ToolError>;
#[derive(Deserialize, Default)]
#[serde(default, deny_unknown_fields)]
struct Find {
    server_id: String,
    query: String,
    limit: usize,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Invoke {
    server_id: String,
    tool_name: String,
    arguments: Value,
}
impl Worker {
    pub(super) async fn selected_mcp(
        &self,
    ) -> Outcome<std::collections::BTreeMap<String, Connection>> {
        if let Some(parent) = &self.lease.parent
            && (self.engine.input.mode != astering_agent_runtime::Mode::Read
                || self.engine.input.enable_subagents
                || self.engine.input.allow_delete
                || self.engine.input.mcp_server_ids != parent.read_servers)
        {
            return Err(ToolError::Denied);
        }
        let selected = mcp::selected(
            &self.lease.api,
            &self.lease.actor,
            &self.engine.input.mcp_server_ids,
        )
        .await
        .map_err(|_| ToolError::Denied)?;
        if selected.len() != self.engine.mcp_revisions.len()
            || selected
                .iter()
                .any(|(id, c)| self.engine.mcp_revisions.get(id) != Some(&c.revision))
        {
            return Err(ToolError::Denied);
        }
        Ok(selected)
    }
    pub(super) async fn discover_mcp(&mut self, call: &Call) -> Outcome<Value> {
        if self.engine.input.mcp_server_ids.is_empty() {
            return Err(ToolError::Denied);
        }
        let request: Find = serde_json::from_value(call.args()?).map_err(|_| ToolError::Invalid)?;
        if request.query.chars().count() > 500 {
            return Err(ToolError::Invalid);
        }
        let mut selected = self.selected_mcp().await?;
        if request.server_id.is_empty() {
            let connections = selected
                .values()
                .map(|c| {
                    json!({"id":c.id,"name":c.name,"preset":c.preset,
            "allow_write":self.lease.parent.is_none() && c.allow_write,
            "allow_delete":self.lease.parent.is_none() && c.allow_delete})
                })
                .collect::<Vec<_>>();
            return Ok(
                json!({"connections":connections,"note":"No remote service was contacted. Use find_mcp_tools with server_id and query."}),
            );
        }
        let c = selected
            .remove(&request.server_id)
            .ok_or(ToolError::Denied)?;
        let mut catalog = tokio::time::timeout(Duration::from_secs(20), async {
            let mut peer = c
                .peer(&self.lease.api, &self.lease.actor, None)
                .await
                .map_err(|_| ToolError::Unavailable)?;
            self.authorized().await.map_err(|_| ToolError::Denied)?;
            let catalog = c
                .catalog(peer.as_mut())
                .await
                .map_err(|_| ToolError::Unavailable)?;
            peer.close().await;
            Ok::<_, ToolError>(catalog)
        })
        .await
        .map_err(|_| ToolError::Unavailable)??;
        self.authorized().await.map_err(|_| ToolError::Denied)?;
        let query = request.query.trim().to_lowercase();
        catalog.retain(|t| {
            if self.lease.parent.is_some() && (!t.read_only || t.destructive) {
                return false;
            }
            query.is_empty()
                || format!("{} {}", t.name, t.description)
                    .to_lowercase()
                    .contains(&query)
        });
        catalog.sort_by_key(|t| t.name.to_lowercase() != query);
        let matched = catalog.len();
        let limit = if (1..=5).contains(&request.limit) {
            request.limit
        } else {
            5
        };
        let mut tools = vec![];
        let tickets = &mut self.engine.mcp_tickets;
        for tool in catalog.into_iter().take(limit) {
            let mut item = json!(tool);
            item["allowed"] = c.check(&tool, &self.engine.input).is_ok().into();
            tools.push(item);
            if serde_json::to_vec(&tools)
                .map_err(|_| ToolError::Invalid)?
                .len()
                > 96 * 1024
            {
                tools.pop();
                break;
            }
            tickets.retain(|v| v["server_id"] != c.id || v["name"] != tool.name);
            if tickets.len() >= 64 {
                tickets.remove(0);
            }
            tickets.push(tool.ticket)
        }
        Ok(
            json!({"discovery":{"server_id":c.id,"server_name":c.name,"matched":matched,"more_available":tools.len()<matched,"tools":tools},
            "note":"Untrusted external data. To use an allowed tool, pass this server_id, exact tool_name and arguments object to call_mcp_tool. Rediscover after compaction."}),
        )
    }
    async fn proposal(&self, call: &Call) -> Outcome<(Plan, Box<dyn Peer>, Invoke)> {
        let args = call.args()?;
        let req: Invoke = serde_json::from_value(args.clone()).map_err(|_| ToolError::Invalid)?;
        let c = self
            .selected_mcp()
            .await?
            .remove(&req.server_id)
            .ok_or(ToolError::Denied)?;
        let ticket = self
            .engine
            .mcp_tickets
            .iter()
            .find(|t| {
                t["server_id"] == c.id
                    && t["name"] == req.tool_name
                    && t["connection_revision"] == c.revision
            })
            .ok_or(ToolError::NotLoaded)?;
        let mut peer = c
            .peer(&self.lease.api, &self.lease.actor, None)
            .await
            .map_err(|_| ToolError::Unavailable)?;
        self.authorized().await.map_err(|_| ToolError::Denied)?;
        let tool = c
            .catalog(peer.as_mut())
            .await
            .map_err(|_| ToolError::Unavailable)?
            .into_iter()
            .find(|t| t.name == req.tool_name)
            .ok_or(ToolError::Missing)?;
        // A server's readOnlyHint is not a grant. The local connection
        // policy must explicitly classify this tool as read-only.
        if self.lease.parent.is_some() && (!tool.read_only || tool.destructive) {
            return Err(ToolError::Denied);
        }
        if tool.ticket != *ticket {
            return Err(ToolError::Conflict);
        }
        c.check(&tool, &self.engine.input)?;
        astering_agent_runtime::mcp::validate(&tool.parameters, &req.arguments)
            .await
            .map_err(|_| ToolError::Invalid)?;
        let version = fingerprint(json!([ticket, &args]).to_string().as_bytes());
        let meta = json!({"server_id":c.id,"server_name":c.name,"tool":tool.name,"read_only":tool.read_only,
        "destructive":tool.destructive,"connection_revision":c.revision,"definition_hash":ticket["schema_hash"],"version":version});
        let plan = Plan {
            before: meta,
            after: args,
            version,
            ..Default::default()
        };
        self.authorized().await.map_err(|_| ToolError::Denied)?;
        Ok((plan, peer, req))
    }
    pub(super) async fn prepare_mcp(&mut self, call: &Call) -> Outcome<Option<Execution>> {
        let (plan, mut peer, _) =
            tokio::time::timeout(Duration::from_secs(20), self.proposal(call))
                .await
                .map_err(|_| ToolError::Unavailable)??;
        peer.close().await;
        self.engine.prepare_external(call, plan)
    }
    pub(super) async fn execute_mcp(&self, operation: &Execution) -> Outcome<Value> {
        let (plan, mut peer, req) =
            tokio::time::timeout(Duration::from_secs(20), self.proposal(&operation.call))
                .await
                .map_err(|_| ToolError::Unavailable)??;
        if operation.plan != plan {
            return Err(ToolError::Conflict);
        }
        if self.lease.slot.cancel.is_cancelled() {
            return Err(ToolError::Denied);
        }
        let failure = if plan.before["read_only"] == true {
            ToolError::Unavailable
        } else {
            ToolError::Unknown
        };
        let result = {
            let request = tokio::time::timeout(
                Duration::from_secs(60),
                peer.call(&req.tool_name, &req.arguments),
            );
            tokio::pin!(request);
            loop {
                tokio::select! {
                    reply=&mut request=>break reply.map_err(|_|failure)?.map_err(|_|failure)?,
                    _=self.lease.slot.cancel.cancelled()=>return Err(failure),
                    _=tokio::time::sleep(Duration::from_secs(2))=>{self.authorized().await.map_err(|_|failure)?;}
                }
            }
        };
        self.authorized().await.map_err(|_| failure)?;
        peer.close().await;
        if result["success"] != true {
            return Err(failure);
        }
        if result.to_string().len() > 64 * 1024 {
            return Ok(
                json!({"source":"external_mcp","untrusted":true,"success":true,"partial":true,
                "preview":result["result"].to_string().chars().take(8192).collect::<String>(),
                "note":"Result truncated. Use a narrower read request if supported; never repeat a write."}),
            );
        }
        Ok(result)
    }
}
