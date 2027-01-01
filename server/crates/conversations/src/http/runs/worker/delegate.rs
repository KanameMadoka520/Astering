//! A child runs with a separate read-only State. The parent owns the JoinSet;
//! closing, timing out or dropping the parent immediately aborts every child.
use super::*;
use tokio::task::JoinSet;

pub(super) struct Parent {
    slot: Arc<Slot>,
    index: usize,
    pub(super) read_servers: Vec<String>,
}

impl Parent {
    pub(super) fn step(&self, result: &Value) {
        if let Some(turn) = self.slot.turn.lock().as_mut()
            && let Some(row) = turn["result"]["subagents"].get_mut(self.index)
        {
            for k in ["stage", "duration_ms", "model", "usage"] {
                if !result[k].is_null() {
                    row[k] = result[k].clone()
                }
            }
        }
        self.slot.changed();
    }
}

impl Worker {
    fn publish_group(&self) {
        let slot = &self.lease.slot;
        if let Some(turn) = slot.turn.lock().as_mut() {
            turn["result"]["subagents"] = self.engine.result["subagents"].clone();
            turn["result"]["usage"] = self.engine.result["usage"].clone()
        }
        slot.changed();
    }
    // Resolve only the IDs explicitly attached to this turn. An older image
    // must be re-referenced by ID at admission. Reopen it here so removal,
    // a broken reference, or a concurrent account change fails closed.
    async fn child_images(&self, vision: bool) -> std::result::Result<Option<Message>, ToolError> {
        let ids = self.engine.subagent_access.image_ids.clone();
        if ids.is_empty() {
            return Ok(None);
        }
        let turn = self.turn["id"]
            .as_str()
            .ok_or(ToolError::Denied)?
            .to_owned();
        if !self.engine.interactive || !vision {
            return Err(ToolError::Denied);
        }
        self.lease
            .read_chat(move |inner, files, access, chat| {
                let current = chat
                    .turns
                    .last()
                    .filter(|row| row.id == turn)
                    .ok_or(Error::Changed)?;
                let mut evidence = resources::attachments::Evidence::open(
                    inner,
                    files,
                    access,
                    &chat,
                    true,
                    Default::default(),
                )?;
                let mut message = Message::new("user", "");
                for id in ids {
                    let item = current
                        .attachments
                        .iter()
                        .find(|a| a.id == id && resources::attachments::is_image(&a.mime))
                        .ok_or(Error::Missing)?;
                    evidence.load(&mut message, &id, Some(item), false)?;
                }
                Ok(Some(message))
            })
            .await
    }
    pub(super) async fn delegate(
        &mut self,
        call: &Call,
        selection: &Selection,
    ) -> std::result::Result<(), String> {
        let started = Instant::now();
        if self.lease.parent.is_some() {
            self.engine.resolve(None, Err(ToolError::Denied), 0);
            return Ok(());
        }
        let evidence = match self.child_images(selection.image).await {
            Ok(data) => data,
            Err(error) => {
                self.engine.resolve(None, Err(error), elapsed(started));
                return Ok(());
            }
        };
        let first = self.engine.result["subagents"]
            .as_array()
            .map_or(0, Vec::len);
        let engines =
            match self
                .engine
                .children(call, &selection.provider, selection.persona, &now())
            {
                Ok(workers) => workers,
                Err(e) => {
                    self.engine.resolve(None, Err(e), 0);
                    return Ok(());
                }
            };
        self.publish_group();
        let lease = &self.lease;
        let mut running = JoinSet::new();
        for (i, mut engine) in engines.into_iter().enumerate() {
            if let Some(selected) = evidence.as_ref() {
                let Some(goal) = engine.messages.last_mut().filter(|m| m.role == "user") else {
                    return Err("DELEGATION_INTERRUPTED".into());
                };
                goal.pictures.clone_from(&selected.pictures);
                goal.attachment_bytes = selected.attachment_bytes;
                goal.attachment_context
                    .clone_from(&selected.attachment_context);
            }
            let index = first + i;
            let worker = Worker {
                engine,
                turn: json!({}),
                lease: Lease {
                    background: None,
                    owner: lease.owner,
                    id: lease.id,
                    actor: lease.actor.clone(),
                    api: lease.api.clone(),
                    parent: Some(Parent {
                        slot: lease.slot.clone(),
                        index,
                        read_servers: self.engine.subagent_access.mcp_server_ids.clone(),
                    }),
                    slot: Arc::new(Slot {
                        cancel: lease.slot.cancel.child_token(),
                        credentials: Arc::clone(&lease.slot.credentials),
                        ..Default::default()
                    }),
                },
            };
            let job = worker.transient();
            running.spawn(async move { (index, job.await) });
        }
        while let Some(done) = running.join_next().await {
            let (index, result) = done.map_err(|_| "DELEGATION_INTERRUPTED")?;
            self.engine.record_child(
                index,
                result.unwrap_or_else(|_| json!({"error_code":"DELEGATION_INTERRUPTED"})),
            );
            self.publish_group();
        }
        self.authorized().await?;
        self.engine.join_children(first, elapsed(started));
        Ok(())
    }
}
