//! Discovery never sends model data to an external server. Execution uses
//! the current actor, checks the selected revision, reuses a pinned peer,
//! re-reads the exact contract, validates arguments and compares the reviewed
//! proposal. A write whose delivery cannot be determined is never retried.
use super::*;
use crate::http::mcp::{self, Connection};
use crate::http::resources::attachments::fingerprint;
use astering_agent_runtime::{Plan, mcp::Peer};
use std::collections::BTreeMap;
use tokio::{runtime::Handle, task::JoinHandle, time::Instant as Deadline};

type Outcome<T> = std::result::Result<T, ToolError>;

struct Live {
    revision: String,
    peer: Box<dyn Peer>,
}
impl Live {
    fn close(mut self, runtime: &Handle) -> JoinHandle<()> {
        // The transport rechecks the exact actor and revision before DELETE.
        runtime.spawn(async move {
            let _ = tokio::time::timeout(Duration::from_secs(5), self.peer.close()).await;
        })
    }
}

/// Only one active execution owns these sessions. No transport state is
/// attached to the checkpoint or shared with a resumed or delegated run.
#[derive(Default)]
pub(super) struct Sessions(BTreeMap<String, Option<Live>>);

impl Sessions {
    async fn connect(
        &mut self,
        lease: &Lease,
        connection: &Connection,
        discover: bool,
    ) -> Outcome<&mut dyn Peer> {
        match self.0.get(&connection.id) {
            Some(Some(live)) if live.revision != connection.revision => {
                return Err(ToolError::Denied);
            }
            Some(None) if !discover => return Err(ToolError::Unavailable),
            Some(Some(_)) => {}
            _ => {
                let peer = connection
                    .peer(&lease.api, &lease.actor, None)
                    .await
                    .map_err(|_| ToolError::Unavailable)?;
                self.0.insert(
                    connection.id.clone(),
                    Some(Live {
                        revision: connection.revision.clone(),
                        peer,
                    }),
                );
            }
        }
        self.live(&connection.id)
    }

    fn live(&mut self, id: &str) -> Outcome<&mut dyn Peer> {
        match self.0.get_mut(id) {
            Some(Some(live)) => Ok(live.peer.as_mut()),
            _ => Err(ToolError::Unavailable),
        }
    }

    async fn discard(&mut self, id: &str) {
        // A broken session requires explicit rediscovery. A subsequent tool
        // call could contain state valid only on the abandoned session.
        if let Some(Some(live)) = self.0.insert(id.to_owned(), None) {
            let _ = live.close(&Handle::current()).await;
        }
    }

    pub(super) async fn close_all(&mut self) {
        for task in self.close_in(&Handle::current()) {
            let _ = task.await;
        }
    }

    fn close_in(&mut self, runtime: &Handle) -> Vec<JoinHandle<()>> {
        std::mem::take(&mut self.0)
            .into_values()
            .flatten()
            .map(|live| live.close(runtime))
            .collect()
    }
}

impl Drop for Sessions {
    fn drop(&mut self) {
        // Parent cancellation can drop a delegated worker before it returns.
        if !self.0.is_empty()
            && let Ok(runtime) = Handle::try_current()
        {
            drop(self.close_in(&runtime));
        }
    }
}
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
    pub(super) async fn discover_mcp(
        &mut self,
        call: &Call,
        sessions: &mut Sessions,
    ) -> Outcome<Value> {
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
        let deadline = Deadline::now() + Duration::from_secs(20);
        let mut catalog = self.mcp_catalog(&c, sessions, true, deadline).await?;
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
    async fn mcp_catalog(
        &self,
        connection: &Connection,
        sessions: &mut Sessions,
        discover: bool,
        deadline: Deadline,
    ) -> Outcome<Vec<mcp::Tool>> {
        let result = tokio::time::timeout_at(deadline, async {
            let peer = sessions.connect(&self.lease, connection, discover).await?;
            self.authorized().await.map_err(|_| ToolError::Denied)?;
            connection
                .catalog(peer)
                .await
                .map_err(|_| ToolError::Unavailable)
        })
        .await
        .unwrap_or(Err(ToolError::Unavailable));
        if matches!(result, Err(ToolError::Unavailable)) {
            sessions.discard(&connection.id).await;
        }
        self.authorized().await.map_err(|_| ToolError::Denied)?;
        result
    }

    async fn proposal(
        &self,
        call: &Call,
        sessions: &mut Sessions,
        deadline: Deadline,
    ) -> Outcome<(Plan, Invoke)> {
        let args = call.args()?;
        let req: Invoke = serde_json::from_value(args.clone()).map_err(|_| ToolError::Invalid)?;
        let c = tokio::time::timeout_at(deadline, self.selected_mcp())
            .await
            .map_err(|_| ToolError::Unavailable)??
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
        let tool = self
            .mcp_catalog(&c, sessions, false, deadline)
            .await?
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
        tokio::time::timeout_at(
            deadline,
            astering_agent_runtime::mcp::validate(&tool.parameters, &req.arguments),
        )
        .await
        .map_err(|_| ToolError::Unavailable)?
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
        Ok((plan, req))
    }
    pub(super) async fn prepare_mcp(
        &mut self,
        call: &Call,
        sessions: &mut Sessions,
    ) -> Outcome<Option<Execution>> {
        let (plan, _) = self
            .proposal(call, sessions, Deadline::now() + Duration::from_secs(20))
            .await?;
        self.engine.prepare_external(call, plan)
    }
    pub(super) async fn execute_mcp(
        &self,
        operation: &Execution,
        sessions: &mut Sessions,
        deadline: Deadline,
    ) -> Outcome<Value> {
        let proposal_deadline = deadline.min(Deadline::now() + Duration::from_secs(20));
        let (plan, req) = self
            .proposal(&operation.call, sessions, proposal_deadline)
            .await?;
        if operation.plan != plan {
            return Err(ToolError::Conflict);
        }
        if self.lease.slot.cancel.is_cancelled() {
            return Err(ToolError::Denied);
        }
        if Deadline::now() >= deadline {
            return Err(ToolError::Unavailable);
        }
        let failure = if plan.before["read_only"] == true {
            ToolError::Unavailable
        } else {
            ToolError::Unknown
        };
        let result = async {
            let peer = sessions.live(&req.server_id)?;
            let request_deadline = deadline.min(Deadline::now() + Duration::from_secs(60));
            let authorization = async {
                loop {
                    tokio::time::sleep(Duration::from_secs(2)).await;
                    self.authorized().await.map_err(|_| failure)?;
                }
            };
            tokio::select! {
                reply = peer.call(&req.tool_name, &req.arguments) => reply.map_err(|_| failure),
                _ = tokio::time::sleep_until(request_deadline) => Err(failure),
                _ = self.lease.slot.cancel.cancelled() => Err(failure),
                ended = authorization => ended,
            }
        }
        .await;
        let result = match result {
            Ok(result) => result,
            Err(error) => {
                sessions.discard(&req.server_id).await;
                return Err(error);
            }
        };
        self.authorized().await.map_err(|_| failure)?;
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

#[cfg(test)]
mod tests {
    use super::*;
    use astering_agent_runtime::Failure;
    use tokio::sync::oneshot;

    struct Remote(Option<oneshot::Sender<()>>);

    #[astering_agent_runtime::async_trait]
    impl Peer for Remote {
        fn info(&self) -> (&str, &str) {
            ("Test peer", "1")
        }

        async fn catalog(&mut self) -> std::result::Result<Vec<Value>, Failure> {
            Err(Failure::Unavailable)
        }

        async fn call(&mut self, _: &str, _: &Value) -> std::result::Result<Value, Failure> {
            Err(Failure::Unavailable)
        }

        async fn close(&mut self) {
            self.0.take().unwrap().send(()).unwrap();
        }
    }

    #[tokio::test]
    async fn aborted_worker_still_closes_its_peer() {
        let (open, opened) = oneshot::channel();
        let (close, closed) = oneshot::channel();
        let worker = tokio::spawn(async move {
            let _sessions = Sessions(BTreeMap::from([(
                "remote".into(),
                Some(Live {
                    revision: "pinned".into(),
                    peer: Box::new(Remote(Some(close))),
                }),
            )]));
            open.send(()).unwrap();
            std::future::pending::<()>().await;
        });
        opened.await.unwrap();
        worker.abort();
        assert!(worker.await.unwrap_err().is_cancelled());
        tokio::time::timeout(Duration::from_secs(2), closed)
            .await
            .unwrap()
            .unwrap();
    }
}
