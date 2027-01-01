use super::*;
mod conversation;
mod delegate;
mod external;
mod sources;
use astering_agent_runtime::{Call, Execution};

pub(super) struct Lease {
    background: Option<(Uuid, Option<crate::ChatImage>)>,
    parent: Option<delegate::Parent>,
    pub slot: Arc<Slot>,
    pub api: Api,
    pub owner: Owner,
    pub id: Uuid,
    pub actor: Principal,
}
impl Drop for Lease {
    fn drop(&mut self) {
        if self.parent.is_some() {
            return;
        }
        self.api
            .directory
            .0
            .live
            .slots
            .lock()
            .remove(&(self.owner.0, self.id));
    }
}
impl Lease {
    pub fn claim(api: Api, owner: Owner, id: Uuid, actor: Principal) -> Result<Self> {
        let mut entries = api.directory.0.live.slots.lock();
        if entries.contains_key(&(owner.0, id)) {
            return Err(Error::Changed);
        }
        if entries.len() >= 32 || entries.keys().filter(|(uid, _)| *uid == owner.0).count() >= 4 {
            return Err(Error::Busy);
        }
        let slot = Arc::default();
        entries.insert((owner.0, id), Arc::clone(&slot));
        drop(entries);
        Ok(Self {
            parent: None,
            background: None,
            api,
            owner,
            id,
            actor,
            slot,
        })
    }
}
pub(super) struct Worker {
    pub lease: Lease,
    pub engine: Engine,
    pub turn: Value,
}
fn elapsed(started: Instant) -> u64 {
    started.elapsed().as_millis() as u64
}
impl Worker {
    pub async fn run(self) {
        let _ = self.drive(false).await;
    }
    pub(super) fn transient(
        self,
    ) -> std::pin::Pin<Box<dyn std::future::Future<Output = Result<Value>> + Send>> {
        Box::pin(self.drive(true))
    }
    async fn drive(self, transient: bool) -> Result<Value> {
        let mut sessions = external::Sessions::default();
        let result = self.drive_with_sessions(transient, &mut sessions).await;
        sessions.close_all().await;
        result
    }

    async fn drive_with_sessions(
        mut self,
        transient: bool,
        sessions: &mut external::Sessions,
    ) -> Result<Value> {
        let start = Instant::now();
        let base = self.engine.result["duration_ms"]
            .as_u64()
            .unwrap_or_default();
        let seconds = self.engine.input.timeout_seconds;
        let deadline = tokio::time::Instant::now()
            + Duration::from_secs(u64::from(if transient && self.lease.parent.is_none() {
                seconds.min(180)
            } else {
                seconds
            }));
        let slot = self.lease.slot.clone();
        let mut previous: Option<Execution> = None;
        let start_actions = self.engine.result["actions"].as_array().map_or(0, Vec::len);
        let mut outcome = "running";
        let mut failure = None;
        loop {
            let mut queue = slot.queue.lock().await;
            // Cancellation cannot roll back a write already handed to a
            // domain. An ambiguous commit takes precedence over a later
            // stop request or deadline, including in the terminal receipt.
            if failure.as_deref() != Some("WRITE_UNCERTAIN") {
                if slot.cancel.is_cancelled() {
                    outcome = "stopped";
                    failure = Some("STOPPED".to_owned())
                } else if tokio::time::Instant::now() >= deadline {
                    outcome = "failed";
                    failure = Some("DEADLINE_EXCEEDED".to_owned())
                }
            }
            if (!queue.is_empty() || failure.is_some())
                && let Some(skipped) = previous.take()
            {
                self.engine
                    .resolve(Some(skipped.id), Err(ToolError::Denied), 0);
            }
            if !queue.is_empty() && failure.is_none() {
                for mut row in queue.drain(..) {
                    row["status"] = "applied".into();
                    row["applied_at"] = now().into();
                    if self.turn["steering"].is_null() {
                        self.turn["steering"] = json!([])
                    }
                    if let Some(entries) = self.turn["steering"].as_array_mut() {
                        entries.push(row.clone())
                    }
                    self.engine
                        .steer(row["message"].as_str().unwrap_or_default());
                }
                previous = None;
            }
            if !queue.is_empty() && failure.is_some() {
                if self.turn["steering"].is_null() {
                    self.turn["steering"] = json!([])
                }
                if let Some(entries) = self.turn["steering"].as_array_mut() {
                    entries.append(&mut queue)
                }
            }
            if failure.is_none() && self.engine.no_progress(start_actions) {
                outcome = "failed";
                failure = Some("NO_PROGRESS".into());
            }
            let step = if failure.is_some() {
                Step::Complete
            } else if previous.is_some() {
                Step::Pause("running")
            } else {
                self.engine.next_step()
            };
            if failure.is_none() {
                outcome = match step {
                    Step::Complete => "completed",
                    Step::Pause(s) => s,
                    _ => "running",
                };
            }
            if let Some(code) = &failure {
                self.engine.stop_children();
                self.engine.abandon_checkpoint(code);
                self.engine.result["error_code"] = code.clone().into();
                if let Some(old) = slot.turn.lock().as_ref()
                    && old["result"]["reply"]
                        .as_str()
                        .is_some_and(|s| !s.is_empty())
                {
                    self.engine.result["reply"] = old["result"]["reply"].clone()
                }
            }
            self.engine.result["duration_ms"] = base.saturating_add(elapsed(start)).into();
            if let Some(parent) = &self.lease.parent {
                parent.step(&self.engine.result);
            }
            if !transient {
                self.turn["status"] = outcome.into();
                self.turn["result"] = self.engine.result.clone();
                if outcome != "running" {
                    self.turn["finished"] = now().into();
                }
                self = self.checkpoint().await?;
            }
            drop(queue);
            if outcome != "running" {
                return Ok(self.engine.result);
            }
            if let Some(execution) = previous.take() {
                // Deliberately do not interrupt a mutation once handed to the
                // domain. The domain owns a short atomic transaction and must
                // report ambiguous writes as Unknown, never as retryable.
                if let Err(code) = self.execute(execution, sessions, deadline).await {
                    failure = Some(code);
                    outcome = "failed";
                }
                continue;
            }
            let result = tokio::select! {
                biased;
                _=slot.cancel.cancelled()=>continue,
                _=tokio::time::sleep_until(deadline)=>continue,
                next=self.advance(step,base+elapsed(start),sessions)=>next
            };
            match result {
                Ok(Some(op)) => previous = Some(op),
                Ok(None) => (),
                Err(code) => {
                    failure = Some(code);
                    outcome = "failed"
                }
            }
        }
    }

    async fn authorized(&self) -> std::result::Result<Selection, String> {
        let model = self
            .lease
            .api
            .select(
                self.lease.actor.clone(),
                self.engine.input.connection_id.clone(),
            )
            .await
            .map_err(|_| "CONNECTION_UNAVAILABLE".to_owned())?;
        if !self.engine.matches(&model.provider) {
            return Err("CONNECTION_CHANGED".into());
        }
        if !self.engine.input.mcp_server_ids.is_empty() {
            self.selected_mcp()
                .await
                .map_err(|_| "MCP_CONNECTION_CHANGED")?;
        }
        Ok(model)
    }
    fn compacted_chat(&self) -> bool {
        !self.lease.actor.is_automation()
            && self.engine.interactive
            && self.engine.result["auto_compactions"]
                .as_array()
                .is_some_and(|checkpoints| {
                    checkpoints.iter().any(|row| row["status"] == "completed")
                })
    }

    async fn model_ledger(&self) -> Option<Message> {
        if !self.compacted_chat() {
            return None;
        }
        history::after_checkpoint(&self.lease, &self.engine.input, &self.turn).await
    }

    async fn advance(
        &mut self,
        step: Step,
        offset: u64,
        sessions: &mut external::Sessions,
    ) -> std::result::Result<Option<Execution>, String> {
        let selection = self.authorized().await?;
        let api = &self.lease.api;
        let actor = &self.lease.actor;
        let required = self.engine.needs_search();
        if required && selection.search.is_none() {
            return Err("WEB_SEARCH_UNAVAILABLE".into());
        }
        // Web search is an isolated built-in. Never forward a search tool
        // to an injected domain executor, even if its name was registered.
        if let Step::Tool(call) = &step {
            if call.function.name == "find_mcp_tools" && !required {
                let started = Instant::now();
                let result = self.discover_mcp(call, sessions).await;
                self.engine.resolve(None, result, elapsed(started));
                return Ok(None);
            }
            if call.function.name == "call_mcp_tool" && !required {
                let started = Instant::now();
                return match self.prepare_mcp(call, sessions).await {
                    Ok(op) => Ok(op),
                    Err(e) => {
                        self.engine.resolve(None, Err(e), elapsed(started));
                        Ok(None)
                    }
                };
            }
            if call.function.name == "delegate_tasks" && !required {
                self.delegate(call, &selection).await?;
                return Ok(None);
            }
            if call.function.name == "web_search" {
                self.search(call, &selection).await?;
                return Ok(None);
            }
            if required {
                return Err("WEB_SEARCH_UNVERIFIED".into());
            }
        }
        let mut defs = if required {
            vec![]
        } else {
            api.tools
                .catalog(actor, &self.engine.input)
                .await
                .map_err(|e| e.to_string())?
        };
        if !self.engine.interactive {
            defs.retain(|d| {
                d.name != conversation::ATTACH_CHAT_FILES
                    && !conversation::image_write(&d.name)
                    && !conversation::wellness_image_write(&d.name)
                    && !sources::tied_to_chat(&d.name)
            });
        }
        if let Step::Tool(call) = &step
            && call.function.name == sources::MANIFEST
        {
            let start = Instant::now();
            let web = selection.search.is_some()
                && self.engine.input.search_mode != astering_agent_runtime::Search::Off;
            let result = self.source_list(call, &defs, web).await;
            self.engine.resolve(None, result, elapsed(start));
            return Ok(None);
        }
        if let Step::Tool(call) = &step
            && self.conversation(call, &defs, selection.image).await
        {
            return Ok(None);
        }
        match step {
            Step::Model => {
                self.deliver_images(selection.image)
                    .await
                    .map_err(|e| e.to_string())?;
                let ledger = self.model_ledger().await;
                self.engine.set_ephemeral_input(ledger.as_ref());
                if compact::automatic(&self.lease, &mut self.engine, &selection, false).await? {
                    sessions.close_all().await;
                    return Ok(None);
                }
                let visible = self.engine.definitions(&defs, selection.search.is_some());
                let started = now();
                let answer = self
                    .request_model(&selection, ledger.as_ref(), &visible, required)
                    .await?;
                let answer = match answer {
                    Ok(reply) => reply,
                    Err(astering_agent_runtime::Failure::Context)
                        if compact::automatic(&self.lease, &mut self.engine, &selection, true)
                            .await? =>
                    {
                        sessions.close_all().await;
                        return Ok(None);
                    }
                    Err(e) => return Err(e.to_string()),
                };
                if required
                    && (answer.message.tool_calls.is_empty()
                        || answer
                            .message
                            .tool_calls
                            .iter()
                            .any(|c| c.function.name != "web_search"))
                {
                    return Err("WEB_SEARCH_UNVERIFIED".into());
                }
                self.engine.queued_images.clear();
                self.engine.accept(
                    answer,
                    &selection.provider,
                    &visible,
                    started,
                    offset,
                    selection.window,
                );
                self.engine.estimate_context(selection.context);
            }
            Step::Tool(call) => {
                if call.function.name == "find_tools" {
                    let result =
                        self.engine
                            .discover_enabled(&call, &defs, selection.search.is_some());
                    self.engine.resolve(None, result, 0);
                } else {
                    match self.plan(&call, &defs).await {
                        Ok(Some(op)) => return Ok(Some(op)),
                        Ok(None) => (),
                        Err(error) => self.engine.resolve(None, Err(error), 0),
                    }
                }
            }
            _ => return Err("INVALID_TRANSITION".into()),
        }
        Ok(None)
    }
    async fn request_model(
        &self,
        selection: &Selection,
        ledger: Option<&Message>,
        tools: &[crate::Definition],
        required: bool,
    ) -> std::result::Result<
        std::result::Result<astering_agent_runtime::Answer, astering_agent_runtime::Failure>,
        String,
    > {
        use astering_agent_runtime::Failure;
        let slot = &self.lease.slot;
        let gateway = &self.lease.api.gateway;
        let mut current = self.check_destination(selection).await?;
        let mut result = Err(Failure::Unavailable);
        for id in slot.credential_order(selection) {
            let Some(provider) = current.credential(&id) else {
                continue;
            };
            let mut emitted = false;
            result = {
                let mut progress = |part: &str| {
                    emitted |= !part.is_empty();
                    if required {
                        return;
                    }
                    if let Some(t) = slot.turn.lock().as_mut()
                        && let Value::String(text) = &mut t["result"]["reply"]
                    {
                        text.push_str(part)
                    }
                    slot.changed()
                };
                let request = async {
                    let messages = &self.engine.messages;
                    if let Some(ledger) = ledger {
                        gateway
                            .request_with_evidence(provider, messages, ledger, tools, &mut progress)
                            .await
                    } else {
                        gateway
                            .request(provider, messages, tools, &mut progress)
                            .await
                    }
                };
                tokio::pin!(request);
                loop {
                    tokio::select! {
                        result = &mut request => break result,
                        _ = tokio::time::sleep(Duration::from_secs(2)) => {
                            self.check_destination(selection).await?;
                        }
                    }
                }
            };
            let checked = self.check_destination(selection).await?;
            match result {
                Err(error) if retry_credential(error, emitted) => {
                    current = checked;
                    continue;
                }
                Ok(_) => slot.pin_credential(selection, id),
                Err(_) => (),
            }
            break;
        }
        Ok(result)
    }

    async fn check_destination(
        &self,
        selection: &Selection,
    ) -> std::result::Result<Selection, String> {
        let checked = self.authorized().await?;
        if selection.destination.as_ref() != checked.destination.as_ref() {
            return Err("CONNECTION_CHANGED".into());
        }
        Ok(checked)
    }

    async fn search(
        &mut self,
        call: &Call,
        selection: &Selection,
    ) -> std::result::Result<(), String> {
        let started = Instant::now();
        let required = self.engine.needs_search();
        let Some(provider) = selection.search.as_ref() else {
            self.engine.resolve(None, Err(ToolError::Denied), 0);
            return Ok(());
        };
        let query = match self.engine.public_query(call) {
            Ok(q) => q,
            Err(e) => {
                self.engine.resolve(None, Err(e), 0);
                return Ok(());
            }
        };
        let request = self.lease.api.gateway.search(provider, &query);
        tokio::pin!(request);
        let result = loop {
            tokio::select! {
                result=&mut request=>break result,
                _=tokio::time::sleep(Duration::from_secs(2))=>self.search_authorized(provider).await?,
            }
        };
        self.search_authorized(provider).await?;
        match result {
            Ok(data) => {
                let verified = data.verified;
                self.engine.resolve_search(data);
                if required && !verified {
                    return Err("WEB_SEARCH_UNVERIFIED".into());
                }
            }
            Err(e) => {
                self.engine
                    .resolve(None, Err(ToolError::Unavailable), elapsed(started));
                if required {
                    return Err(e.to_string());
                }
            }
        }
        Ok(())
    }
    async fn search_authorized(
        &self,
        before: &astering_agent_runtime::SearchProvider,
    ) -> std::result::Result<(), String> {
        let now = self.authorized().await?;
        if now.search.as_ref().is_some_and(|p| {
            p.endpoint() == before.endpoint()
                && p.model() == before.model()
                && p.protocol() == before.protocol()
        }) {
            Ok(())
        } else {
            Err("WEB_SEARCH_UNAVAILABLE".into())
        }
    }

    async fn plan(
        &mut self,
        call: &Call,
        defs: &[crate::Definition],
    ) -> std::result::Result<Option<Execution>, ToolError> {
        let def = self.engine.locate(call, defs)?;
        if self.lease.parent.is_some() && def.effect != astering_agent_runtime::Effect::Read {
            return Err(ToolError::Denied);
        }
        let mut picture = None;
        let plan = if call.function.name == conversation::ATTACH_CHAT_FILES {
            let sources = self.chat_file_sources(call).await?;
            self.lease
                .api
                .tools
                .prepare_chat_files(&self.lease.actor, call, &sources)
                .await?
        } else if conversation::wellness_image_write(&call.function.name) {
            let (sources, _) = self.wellness_sources(call, false).await?;
            self.lease
                .api
                .tools
                .prepare_wellness(&self.lease.actor, call, &sources)
                .await?
        } else if conversation::image_write(&call.function.name) {
            picture = self.image_source(call).await?;
            self.lease
                .api
                .tools
                .prepare_image(&self.lease.actor, call, picture.as_ref())
                .await?
        } else {
            self.lease
                .api
                .tools
                .prepare(&self.lease.actor, call)
                .await?
        };
        if self.compacted_chat()
            && !self.engine.requires_review(&def, &plan)?
            && let Some(original) = history::checkpoint_task_candidate(&self.turn, call, &plan)
        {
            // A normal domain GET verifies that the actor can still see the
            // exact task with the same revision and placement. It does not
            // expose the task body or allocate another write operation.
            let read = Call {
                id: "checkpoint-task-current".into(),
                kind: "function".into(),
                function: astering_agent_runtime::Function {
                    name: "get_task".into(),
                    arguments: json!({"id": original.id}).to_string(),
                },
            };
            match self
                .lease
                .api
                .tools
                .execute(&self.lease.actor, &read, &Default::default(), Uuid::nil())
                .await
            {
                Ok(task) if original.is_current(&task) => return Err(ToolError::AlreadyVerified),
                Ok(_) | Err(ToolError::Missing) => (),
                Err(error) => return Err(error),
            }
        }
        let execution = self.engine.prepare(&def, call, plan)?;
        // Bind exactly one validated thumbnail and blob to this operation.
        // Never repeat a download after the mutation has been checkpointed.
        if sources::write(&call.function.name)
            && let Some(op) = execution.as_ref()
        {
            self.lease.background = Some((op.id, picture));
        }
        Ok(execution)
    }
    async fn execute(
        &mut self,
        op: Execution,
        sessions: &mut external::Sessions,
        deadline: tokio::time::Instant,
    ) -> std::result::Result<(), String> {
        let started = Instant::now();
        if let Err(code) = self.authorized().await {
            self.engine.resolve(Some(op.id), Err(ToolError::Denied), 0);
            return Err(code);
        }
        if self.lease.slot.cancel.is_cancelled() {
            self.engine.resolve(Some(op.id), Err(ToolError::Denied), 0);
            return Err("STOPPED".into());
        }
        let result = if op.call.function.name == "call_mcp_tool" {
            self.execute_mcp(&op, sessions, deadline).await
        } else if op.call.function.name == conversation::ATTACH_CHAT_FILES {
            match self.chat_file_sources(&op.call).await {
                Ok(sources) => {
                    self.lease
                        .api
                        .tools
                        .execute_chat_files(&self.lease.actor, &op.call, &sources, &op.plan, op.id)
                        .await
                }
                Err(error) => Err(error),
            }
        } else if conversation::image_write(&op.call.function.name)
            || conversation::wellness_image_write(&op.call.function.name)
        {
            self.execute_image(&op).await
        } else {
            self.lease
                .api
                .tools
                .execute(&self.lease.actor, &op.call, &op.plan, op.id)
                .await
        };
        let unknown = matches!(result, Err(ToolError::Unknown));
        self.engine.resolve(Some(op.id), result, elapsed(started));
        if unknown {
            return Err(ToolError::Unknown.to_string());
        }
        Ok(())
    }

    async fn checkpoint(self) -> Result<Self> {
        let r = self.lease.api.directory.clone();
        // Already admitted work must wait for a disk worker, never lose a
        // receipt merely because an unrelated request is writing a file.
        let permit = r.0.writers.reserve().await.map_err(|_| Error::Cancelled)?;
        r.dispatch(permit, move |inner, cancel| {
            let (owner, id) = (self.lease.owner, self.lease.id);
            let access = self.lease.api.access(self.lease.actor.clone());
            let turn = &self.turn;
            let account = inner.account(owner);
            let _shared = account.lifecycle.read();
            let slot = account.writer(id);
            let _write = slot.lock();
            let files = inner.files(owner)?;
            let (stamp, raw) = files.load_record(id)?;
            let mut doc = Document::parse(&raw)?;
            let last = doc.last()?;
            if last["id"] != turn["id"] || last["status"] != "running" {
                return Err(Error::Changed);
            }
            doc.update(turn, &self.engine, false)?;
            self.lease.slot.save_credentials(&mut doc)?;
            let bytes = doc.encode()?;
            let record = Record::parse(&bytes, id, true)?;
            account.replace(&files, stamp, &record, bytes, cancel, || access.guard())?;
            self.lease.slot.set(self.turn.clone());
            Ok(self)
        })
        .await
    }
}
