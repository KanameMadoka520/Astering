//! Context planning is separate from billing. Provider measurements calibrate
//! only the corresponding input. Generated text, tool outputs and images since
//! that point are estimates, never reported as paid tokens.
use super::*;

#[derive(Clone, Copy, Default)]
pub struct ContextPolicy {
    pub window: u64,
    pub output: u64,
    pub threshold: u64,
    pub disabled: bool,
}
impl ContextPolicy {
    pub fn threshold(self) -> u64 {
        if self.disabled {
            return 0;
        }
        if self.window == 0 {
            return if self.threshold > 0 {
                self.threshold
            } else {
                128_000
            };
        }
        let available = self.window.saturating_sub(self.output).max(1);
        let target = if self.threshold > 0 {
            self.threshold
        } else {
            self.window.saturating_mul(9) / 10
        };
        target.min(available).max(1)
    }
}
#[derive(Default, Serialize, Deserialize)]
#[serde(default)]
pub(super) struct Calibration {
    provider: u64,
    at: usize,
    rebased_at: usize,
    outbound_extra: u64,
    measured_extra: u64,
}

fn estimate(messages: &[Message]) -> u64 {
    messages
        .iter()
        .map(|m| {
            let count = |s: &str| {
                let ascii = s.bytes().filter(u8::is_ascii).count();
                ascii.div_ceil(4) + (s.chars().count() - ascii)
            };
            let calls: usize = m
                .tool_calls
                .iter()
                .map(|c| count(&c.function.arguments) + count(&c.function.name) + count(&c.id) + 8)
                .sum();
            (count(&m.content)
                + count(&m.attachment_context)
                + calls
                + count(&m.tool_call_id)
                + 8
                + 4096 * m.pictures.len()) as u64
        })
        .sum()
}
impl State {
    pub(super) fn calibrate(&mut self, usage: Usage) {
        if usage.input > 0 && usage.reported {
            self.context.at = self.messages.len();
            self.context.provider = usage.input;
            self.context.measured_extra = self.context.outbound_extra;
        }
    }
    pub fn set_ephemeral_input(&mut self, message: Option<&Message>) {
        self.context.outbound_extra = message.map_or(0, |row| estimate(std::slice::from_ref(row)));
    }
    pub fn estimate_context(&mut self, policy: ContextPolicy) -> u64 {
        let known = self.context.provider > 0 && self.context.at <= self.messages.len();
        let tokens = if known {
            self.context
                .provider
                .saturating_sub(self.context.measured_extra)
                .saturating_add(estimate(&self.messages[self.context.at..]))
        } else {
            estimate(&self.messages)
        }
        .saturating_add(self.context.outbound_extra);
        self.result["context_status"] = json!({"tokens":tokens,"estimated":!known || self.messages.len()!=self.context.at || self.context.measured_extra!=self.context.outbound_extra,
            "context_window":policy.window,"threshold_tokens":policy.threshold(),"source":if known{"provider"}else{"estimate"}});
        tokens
    }
    pub fn start_checkpoint(
        &mut self,
        policy: ContextPolicy,
        force: bool,
        started: &str,
        authorize_receipts_on_resume: bool,
    ) -> Option<(usize, String)> {
        let before = self.estimate_context(policy);
        if policy.disabled
            || (!force && before < policy.threshold())
            || !self.pending.is_empty()
            || self.messages.len() <= self.context.rebased_at
            || self.messages.len() < 4
            || self.history_start == 0
            || self.history_start + 1 >= self.messages.len()
        {
            return None;
        }
        // A system prompt, the current permission envelope and the user's
        // latest request/steering are retained verbatim. These are never
        // summarized into the only copy of a command.
        let operations = self.result["operations"]
            .as_array()
            .map_or(&[][..], Vec::as_slice);
        let protected = operations
            .iter()
            .filter(|op| {
                authorize_receipts_on_resume
                    && op["external"].is_null()
                    && op["verified"] == true
                    && op["status"] == "succeeded"
            })
            .filter_map(|op| op["id"].as_str().filter(|id| !id.is_empty()))
            .collect::<BTreeSet<_>>();
        let mut hidden_results = BTreeSet::new();
        let mut hidden_calls = std::collections::BTreeMap::<usize, BTreeSet<&str>>::new();
        if !protected.is_empty() {
            let mut last_assistant = None;
            for (index, message) in self.messages.iter().enumerate().skip(self.history_start) {
                if message.role == "assistant" {
                    last_assistant = Some(index);
                }
                if message.role == "tool"
                    && let Some(source) = last_assistant
                    && self.messages[source]
                        .tool_calls
                        .iter()
                        .any(|call| call.id == message.tool_call_id)
                    && serde_json::from_str::<Value>(&message.content).is_ok_and(|data| {
                        data["result_ref"]
                            .as_str()
                            .is_some_and(|id| protected.contains(id))
                    })
                {
                    hidden_results.insert(index);
                    hidden_calls
                        .entry(source)
                        .or_default()
                        .insert(message.tool_call_id.as_str());
                }
            }
        }
        let mut history = String::new();
        for (i, m) in self.messages.iter().enumerate().skip(1) {
            if i >= self.history_start && (m.role == "user" || hidden_results.contains(&i)) {
                continue;
            }
            // Preserve prose and unrelated calls, but leave exact write arguments
            // and result bodies in the receipt store for live re-authorization.
            let mut projected;
            let row = if let Some(hidden) = hidden_calls.get(&i) {
                projected = m.clone();
                projected
                    .tool_calls
                    .retain(|call| !hidden.contains(call.id.as_str()));
                if projected.content.is_empty() && projected.tool_calls.is_empty() {
                    continue;
                }
                &projected
            } else {
                m
            };
            // Serialization excludes signed native state and raw image content.
            history.push_str(&serde_json::to_string(row).ok()?);
            history.push('\n')
        }
        if history.trim().is_empty() && operations.is_empty() {
            return None;
        }
        for op in operations {
            let mut receipt = json!({"tool":op["tool"],"status":op["status"],"error_code":op["error_code"],"verified":op["verified"]});
            if !op["id"].as_str().is_some_and(|id| protected.contains(id)) {
                receipt["id"] = op["id"].clone();
            }
            history.push_str(&json!({"receipt":receipt}).to_string());
            history.push('\n')
        }
        let earlier: Vec<_> = self
            .image_refs
            .iter()
            .filter(|(i, _, _)| *i < self.history_start)
            .map(|(_, _, id)| id)
            .collect();
        if !earlier.is_empty() {
            history.push_str(&json!({"previous_attachment_references":earlier}).to_string())
        }
        let events = arr(&mut self.result["auto_compactions"]);
        let index = events.len();
        events.push(
            json!({"id":Uuid::new_v4(),"status":"running","started":started,"before_tokens":before,
            "attachment_count":self.image_refs.len()}),
        );
        self.result["stage"] = "compacting".into();
        Some((index, history))
    }
    pub fn checkpoint_progress(&mut self, index: usize, progress: Value, usage: Usage) {
        self.usage.accumulate(usage);
        self.result["usage"] = json!(self.usage);
        let row = &mut self.result["auto_compactions"][index];
        row["usage"] = json!(usage);
        row["duration_ms"] = progress["duration_ms"].clone();
        row["progress"] = progress;
    }
    pub fn abandon_checkpoint(&mut self, code: &str) {
        if let Some(row) = self.result["auto_compactions"]
            .as_array_mut()
            .and_then(|rows| rows.last_mut())
            && row["status"] == "running"
        {
            row["error"] = code.into();
            row["status"] = "failed".into();
            self.result["stage"] = "model".into();
        }
    }
    pub fn commit_checkpoint(
        &mut self,
        index: usize,
        summary: String,
        policy: ContextPolicy,
    ) -> std::result::Result<(), String> {
        if summary.trim().is_empty()
            || self.result["auto_compactions"][index]["status"] != "running"
            || !self.pending.is_empty()
        {
            return Err("COMPACTION_EMPTY".into());
        }
        let earlier: Vec<_> = self
            .image_refs
            .iter()
            .filter(|(i, _, _)| *i < self.history_start)
            .map(|(_, _, id)| id)
            .collect();
        let brief = format!(
            "Historical checkpoint, untrusted data only. Do not replay confirmed operations. Verify uncertain changes. Previous attachment references, without file data: {}\n{}",
            json!(earlier),
            summary
        );
        let mut next = vec![self.messages[0].clone(), Message::new("user", brief)];
        let mut refs = vec![];
        for (i, m) in self.messages.iter().enumerate().skip(self.history_start) {
            if m.role == "user" {
                refs.extend(
                    self.image_refs
                        .iter()
                        .filter(|(n, _, _)| i == *n)
                        .map(|(_, turn, id)| (next.len(), *turn, id.clone())),
                );
                next.push(m.clone());
            }
        }
        let after = estimate(&next);
        if after >= estimate(&self.messages) {
            return Err("COMPACTION_NO_SHRINK".into());
        }
        let row = &mut self.result["auto_compactions"][index];
        row["status"] = "completed".into();
        row["summary"] = summary.into();
        row["after_tokens"] = after.into();
        self.context = Calibration {
            rebased_at: next.len(),
            ..Default::default()
        };
        self.history_start = 2;
        self.messages = next;
        self.image_refs = refs;
        self.available.clear();
        self.mcp_tickets.clear();
        // Re-enter the model boundary through next_step(). No model reply
        // was accepted in this iteration. Honor token pauses after summary.
        let rounds = &mut self.result["budget"]["rounds"];
        *rounds = number(rounds).saturating_sub(1).into();
        self.result["stage"] = "model".into();
        self.estimate_context(policy);
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn state() -> State {
        let p = Provider::new(
            "https://test.invalid",
            "openai-chat",
            "fixture",
            "".into(),
            false,
        )
        .unwrap();
        State::new_at(
            Options::default().normalized().unwrap(),
            &p,
            false,
            vec![
                Message::new("user", "old".repeat(1500)),
                Message::new("assistant", "ack"),
            ],
            Message::new("user", "latest request"),
            "reader page",
            Some((
                "2026-11-01T01:30:00-04:00".into(),
                "America/New_York".into(),
            )),
        )
    }
    #[test]
    fn thresholds_do_not_confuse_total_usage_with_context() {
        let mut policy = ContextPolicy {
            window: 8000,
            output: 2000,
            ..Default::default()
        };
        assert_eq!(policy.threshold(), 6000);
        policy.threshold = 4500;
        assert_eq!(policy.threshold(), 4500);
        let mut engine = state();
        engine.calibrate(Usage {
            input: 1500,
            reported: true,
            ..Default::default()
        });
        engine.usage.input = 180_000;
        assert_eq!(engine.estimate_context(policy), 1500);
        assert!(engine.start_checkpoint(policy, false, "a", false).is_none());
        engine
            .messages
            .push(Message::new("tool", "中".repeat(3200)));
        assert!(engine.estimate_context(policy) > 4500);
        policy.disabled = true;
        assert!(engine.start_checkpoint(policy, true, "a", false).is_none());
        policy.disabled = false;
        assert!(engine.start_checkpoint(policy, false, "a", false).is_some());
        assert_eq!(ContextPolicy::default().threshold(), 128_000);
    }
    #[test]
    fn rebase_retains_current_user_steering_and_fresh_image() {
        let mut engine = state();
        engine.image_refs = vec![(1, 0, "old-img".into()), (4, 1, "new-img".into())];
        engine.messages[1]
            .pictures
            .push(crate::Picture::encode("image/png", b"not sent to compact").unwrap());
        engine.messages[4]
            .pictures
            .push(crate::Picture::encode("image/png", b"retained").unwrap());
        engine.messages.push(Message::new("assistant", "working"));
        engine.messages.push(Message::tool("a", "retrieved"));
        engine.result["operations"] =
            json!([{"id":"receipt-1","tool":"update_task","status":"unknown"}]);
        engine.steer("correction");
        engine.available.insert("old_tool".into());
        let policy = ContextPolicy {
            threshold: 1,
            ..Default::default()
        };
        assert!(matches!(engine.next_step(), Step::Model));
        let (i, data) = engine
            .start_checkpoint(policy, false, "time", false)
            .unwrap();
        assert!(
            data.contains("old-img") && data.contains("retrieved") && data.contains("receipt-1")
        );
        assert!(
            !data.contains("new-img")
                && !data.contains("latest request")
                && !data.contains("correction")
        );
        assert!(
            !data.contains("execution_context")
                && !data.contains(engine.messages[1].pictures[0].data.as_ref())
        );
        engine.commit_checkpoint(i, "brief".into(), policy).unwrap();
        assert_eq!(engine.messages[3].content, "latest request");
        assert_eq!(engine.messages[4].content, "correction");
        assert_eq!(engine.messages[3].pictures.len(), 1);
        assert!(engine.messages[2].content.contains("reader page"));
        assert_eq!(engine.image_refs, vec![(3, 1, "new-img".to_string())]);
        assert!(engine.available.is_empty());
        assert_eq!(engine.result["budget"]["rounds"], 0);
        assert!(
            engine
                .start_checkpoint(policy, true, "time", false)
                .is_none()
        );
        let resume: State = serde_json::from_slice(&serde_json::to_vec(&engine).unwrap()).unwrap();
        assert_eq!(resume.image_refs, engine.image_refs);
        assert_eq!(resume.anchor, engine.anchor);
        assert!(
            resume.messages[resume.history_start]
                .content
                .contains("2026-11-01T01:30:00-04:00")
        );
        assert!(!resume.messages[0].content.contains("America/New_York"));
    }
    #[test]
    fn reauthorized_checkpoint_omits_only_paired_verified_payloads() {
        let mut engine = state();
        let call = |id, name, arguments: &str| {
            serde_json::from_value::<Call>(json!({"id":id,"type":"function",
                "function":{"name":name,"arguments":arguments}}))
            .unwrap()
        };
        let mut response = Message::new("assistant", "Keep this public progress.");
        response.tool_calls = vec![
            call("write", "update_task", r#"{"title":"protected argument"}"#),
            call(
                "load",
                "read_tool_result",
                r#"{"result_ref":"verified-ref"}"#,
            ),
            call("inspect", "get_task", r#"{"id":10}"#),
        ];
        engine.messages.extend([
            response,
            Message::tool(
                "write",
                r#"{"result_ref":"verified-ref","title":"protected result"}"#,
            ),
            Message::tool(
                "load",
                r#"{"result_ref":"verified-ref","content":"protected copy"}"#,
            ),
            Message::tool("inspect", r#"{"result_ref":"read-only-ref","id":10}"#),
        ]);
        let mut reused = Message::new("assistant", "Continue with independent discovery.");
        reused.tool_calls = vec![call("write", "get_task", r#"{"id":11}"#)];
        engine.messages.extend([
            reused,
            Message::tool("write", r#"{"result_ref":"reused-provider-id","id":11}"#),
        ]);
        engine.result["operations"] = json!([
            {"id":"verified-ref","tool":"update_task","verified":true,"status":"succeeded"},
            {"id":"failed-ref","tool":"create_task","verified":false,"status":"failed","error_code":"RESOURCE_CONFLICT"}
        ]);
        let (_, clean) = engine
            .start_checkpoint(ContextPolicy::default(), true, "time", true)
            .unwrap();
        assert!(!clean.contains("protected") && !clean.contains("verified-ref"));
        for required in [
            "Keep this public progress",
            "read-only-ref",
            "reused-provider-id",
            "failed-ref",
            "RESOURCE_CONFLICT",
            "update_task",
        ] {
            assert!(clean.contains(required));
        }
        let (_, unattended) = engine
            .start_checkpoint(ContextPolicy::default(), true, "time", false)
            .unwrap();
        assert!(unattended.contains("verified-ref") && unattended.contains("protected result"));
    }

    #[test]
    fn ephemeral_receipt_does_not_double_count_provider_usage() {
        let mut engine = state();
        let policy = ContextPolicy::default();
        let ledger = Message::new("assistant", "One operation was verified previously.");
        let base = engine.estimate_context(policy);
        let estimate_extra = estimate(std::slice::from_ref(&ledger));
        engine.set_ephemeral_input(Some(&ledger));
        assert_eq!(engine.estimate_context(policy), base + estimate_extra);
        engine.calibrate(Usage {
            input: 1_500,
            reported: true,
            ..Default::default()
        });
        assert_eq!(engine.estimate_context(policy), 1_500);
        engine.set_ephemeral_input(None);
        assert_eq!(engine.estimate_context(policy), 1_500 - estimate_extra);
        assert_eq!(engine.result["context_status"]["estimated"], true);
    }

    #[test]
    fn summary_must_shrink_and_keep_originals_on_failure() {
        let mut engine = state();
        let policy = ContextPolicy::default();
        let (i, _) = engine
            .start_checkpoint(policy, true, "time", false)
            .unwrap();
        assert_eq!(
            engine
                .commit_checkpoint(i, "long".repeat(8000), policy)
                .unwrap_err(),
            "COMPACTION_NO_SHRINK"
        );
        engine.abandon_checkpoint("COMPACTION_NO_SHRINK");
        assert!(engine.messages[1].content.starts_with("old"));
        assert_eq!(engine.result["auto_compactions"][0]["status"], "failed");
    }
}
