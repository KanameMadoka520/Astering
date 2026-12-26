//! A child runs with a separate read-only State. The parent owns the JoinSet;
//! closing, timing out or dropping the parent immediately aborts every child.
use super::*;
use tokio::task::JoinSet;

pub(super) struct Parent {
    slot: Arc<Slot>,
    index: usize,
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
        for (i, engine) in engines.into_iter().enumerate() {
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
                    }),
                    slot: Arc::new(Slot {
                        cancel: lease.slot.cancel.child_token(),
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
