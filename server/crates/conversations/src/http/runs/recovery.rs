//! Last-turn migration runs under the same writer and lease as an ordinary
//! review. No caller-supplied messages, alternate model or imported approval.
//! A state whose effects cannot be proven settled stays a readable record.
use super::*;
use astering_agent_runtime::{Approval, Call};
use serde_json::value::RawValue;
use std::collections::{BTreeMap, BTreeSet};

type Raw = Box<RawValue>;
type Check<T> = std::result::Result<T, Boundary>;

#[derive(Clone, Copy)]
enum Boundary {
    Unsettled,
    External,
    Invalid,
}
impl Boundary {
    fn label(self) -> &'static str {
        match self {
            Self::Unsettled => "uncertain",
            Self::External => "external",
            Self::Invalid => "incompatible",
        }
    }
}
impl From<serde_json::Error> for Boundary {
    fn from(_: serde_json::Error) -> Self {
        Self::Invalid
    }
}

fn prior(doc: &Document) -> Result<Option<Value>> {
    let states: Vec<Raw> = doc.get("states")?;
    let turns = doc.turns()?.len();
    if turns == 0 || states.len() > turns {
        return Err(Error::Changed);
    }
    let Some(last) = states.get(turns - 1) else {
        return Ok(None);
    };
    Ok(serde_json::from_str(last.get())?)
}

pub(super) fn model_key(doc: &Document, turn_id: Uuid) -> Result<String> {
    let turn = doc.last()?;
    if turn["id"] != turn_id.to_string() {
        return Err(Error::Changed);
    }
    let state = prior(doc)?;
    let input = state
        .as_ref()
        .map(|s| &s["input"])
        .unwrap_or(&turn["result"]["configuration"]);
    if !input.is_object() {
        return Err(Error::Changed);
    }
    Ok(input["connection_id"].as_str().unwrap_or_default().into())
}

fn check_operations(result: &Value) -> Check<()> {
    if matches!(
        result["error_code"].as_str(),
        Some("SAVE_FAILED" | "WRITE_UNCERTAIN")
    ) {
        return Err(Boundary::Unsettled);
    }
    let mut ids = BTreeSet::new();
    if let Some(ops) = result["operations"].as_array() {
        for op in ops {
            let Some(id) = op["id"].as_str().filter(|s| !s.is_empty()) else {
                return Err(Boundary::Unsettled);
            };
            if !ids.insert(id)
                || result["pending"]["id"] == id
                || !matches!(
                    op["status"].as_str(),
                    Some("succeeded" | "failed" | "rejected")
                )
                || op["error_code"] == "WRITE_UNCERTAIN"
            {
                return Err(Boundary::Unsettled);
            }
        }
    } else if !result["operations"].is_null() {
        return Err(Boundary::Invalid);
    }
    Ok(())
}

pub(in crate::http) fn describe(owner: Owner, id: Uuid, raw: &[u8], chat: &mut Conversation) {
    let Some(last) = chat.turns.last() else {
        return;
    };
    if !matches!(
        last.status.as_str(),
        "awaiting_approval" | "awaiting_input" | "paused" | "failed" | "interrupted"
    ) && !(last.status == "stopped" && last.retryable)
    {
        return;
    }
    let boundary = || -> Check<&'static str> {
        let doc = Document::parse(raw).map_err(|_| Boundary::Invalid)?;
        let turn = doc.last().map_err(|_| Boundary::Invalid)?;
        check_operations(&turn["result"])?;
        let state = prior(&doc).map_err(|_| Boundary::Invalid)?;
        if state.as_ref().is_some_and(|s| s["v3_state"] == 1) {
            return Ok("");
        }
        if !last.retryable
            && !matches!(
                last.status.as_str(),
                "awaiting_approval" | "awaiting_input" | "paused"
            )
        {
            return Err(Boundary::Unsettled);
        }
        Legacy::parse(&doc, owner, id, &turn, state.as_ref())?;
        Ok("recheck")
    };
    let policy = boundary();
    let turn = chat.turns.last_mut().expect("checked above");
    turn.resume_policy = policy.unwrap_or_else(Boundary::label).into();
    if policy.is_err() {
        turn.retryable = false;
    }
}

struct Legacy {
    input: Options,
    result: Value,
    messages: Vec<Message>,
    images: BTreeMap<usize, Vec<String>>,
    page: String,
    pending: Vec<Call>,
    available: BTreeSet<String>,
    start: usize,
}

fn options(raw: &Value) -> Check<Options> {
    let mut raw = raw.clone();
    let obj = raw.as_object_mut().ok_or(Boundary::Invalid)?;
    for item in [
        "message",
        "history",
        "page_context",
        "request_id",
        "attachment_ids",
        "read_text_attachment_ids",
    ] {
        obj.remove(item);
    }
    for key in ["approval", "search_mode"] {
        if obj.get(key).is_some_and(|v| v == "") {
            obj.remove(key);
        }
    }
    if !matches!(raw["mode"].as_str(), Some("read" | "write")) {
        return Err(Boundary::Invalid);
    }
    let options = serde_json::from_value::<Options>(raw)?
        .normalized()
        .map_err(|_| Boundary::Invalid)?;
    if !options.mcp_server_ids.is_empty() {
        return Err(Boundary::External);
    }
    Ok(options)
}

impl Legacy {
    fn parse(
        doc: &Document,
        owner: Owner,
        id: Uuid,
        turn: &Value,
        state: Option<&Value>,
    ) -> Check<Self> {
        let public = &turn["result"];
        let result = state.map(|s| &s["result"]).unwrap_or(public);
        check_operations(result)?;
        check_operations(public)?;
        // .81 records one action per attempted operation, excluding rejected
        // suggestions. The receipt must agree with the recorded outcome.
        let mut actions = BTreeMap::new();
        for action in result["actions"].as_array().into_iter().flatten() {
            if let Some(key) = action["result_ref"].as_str().filter(|s| !s.is_empty())
                && actions.insert(key, action).is_some()
            {
                return Err(Boundary::Unsettled);
            }
        }
        for op in result["operations"].as_array().into_iter().flatten() {
            if op["status"] == "rejected" {
                continue;
            }
            let before = actions
                .get(op["id"].as_str().ok_or(Boundary::Invalid)?)
                .ok_or(Boundary::Unsettled)?;
            if before["tool"] != op["tool"] || before["success"] != (op["status"] == "succeeded") {
                return Err(Boundary::Unsettled);
            }
        }
        if !result["budget"].is_object()
            || !result["usage"].is_object()
            || result["system_prompt"].as_str().is_none_or(str::is_empty)
        {
            return Err(Boundary::Invalid);
        }
        let (input, messages, pending, available, start) = if let Some(row) = state {
            if !row["v3_state"].is_null()
                || row["owner_id"] != owner.0
                || row["conversation_id"] != id.to_string()
                || row["input"]["request_id"] != turn["request_id"]
                || row["input"]["message"] != turn["prompt"]
            {
                return Err(Boundary::Invalid);
            }
            if !row["approved"].is_null()
                || row["queued_attachments"]
                    .as_array()
                    .is_some_and(|v| !v.is_empty())
            {
                return Err(Boundary::Unsettled);
            }
            if row["mcp_tickets"].as_array().is_some_and(|v| !v.is_empty()) {
                return Err(Boundary::External);
            }
            for key in [
                "trace_id",
                "requested_model",
                "endpoint",
                "protocol",
                "pause",
                "stage",
                "operations",
                "actions",
                "pending",
            ] {
                if result[key] != public[key] {
                    return Err(Boundary::Invalid);
                }
            }
            let input = options(&row["input"])?;
            if public["configuration"].is_object()
                && serde_json::to_value(&input)?
                    != serde_json::to_value(options(&public["configuration"])?)?
            {
                return Err(Boundary::Invalid);
            }
            let pending: Vec<Call> =
                serde_json::from_value::<Option<_>>(row["pending"].clone())?.unwrap_or_default();
            let available: BTreeSet<String> =
                serde_json::from_value::<Option<_>>(row["available"].clone())?.unwrap_or_default();
            let start = row["history_start"]
                .as_u64()
                .and_then(|n| usize::try_from(n).ok())
                .ok_or(Boundary::Invalid)?;
            (
                input,
                row["messages"].as_array().ok_or(Boundary::Invalid)?.clone(),
                pending,
                available,
                start,
            )
        } else {
            // Before durable retry states, a failed turn stored its complete
            // message tail only. Preserve that tail and prior public turns.
            if turn["status"] != "failed" {
                return Err(Boundary::Invalid);
            }
            let input = options(&result["configuration"])?;
            let contexts: Vec<Raw> = doc.get("contexts").map_err(|_| Boundary::Invalid)?;
            let turns = doc.turns().map_err(|_| Boundary::Invalid)?;
            if contexts.len() != turns.len() || turns.is_empty() {
                return Err(Boundary::Invalid);
            }
            let mut messages = vec![json!({"role":"system","content":""})];
            for previous in &turns[..turns.len() - 1] {
                let t: Value = serde_json::from_str(previous.get())?;
                messages.push(
                    json!({"role":"user","content":t["prompt"],"attachments":t["attachments"]}),
                );
                for s in t["steering"].as_array().into_iter().flatten() {
                    if s["status"] == "applied" {
                        messages.push(json!({"role":"user","content":s["message"]}));
                    }
                }
                if let Some(reply) = t["result"]["reply"].as_str().filter(|s| !s.is_empty()) {
                    messages.push(json!({"role":"assistant","content":reply}));
                }
            }
            let start = messages.len();
            let tail: Vec<Value> =
                serde_json::from_str(contexts.last().ok_or(Boundary::Invalid)?.get())?;
            messages.extend(tail);
            (input, messages, Vec::new(), BTreeSet::new(), start)
        };
        if start == 0
            || messages.first().is_none_or(|m| m["role"] != "system")
            || messages.get(start).is_none_or(|m| m["role"] != "user")
        {
            return Err(Boundary::Invalid);
        }
        if !pending.is_empty()
            && pending
                .iter()
                .any(|c| matches!(c.function.name.as_str(), "call_mcp_tool" | "find_mcp_tools"))
        {
            return Err(Boundary::External);
        }
        match turn["status"].as_str() {
            Some("awaiting_approval")
                if result["pause"] == "review"
                    && result["pending"]["status"] == "prepared"
                    && result["pending"]["approved"] != true
                    && !pending.is_empty() => {}
            Some("awaiting_input") if result["pause"] == "question" && !pending.is_empty() => (),
            Some("paused") if result["pause"] == "budget" => (),
            Some("failed" | "running" | "interrupted" | "stopped")
                if pending.is_empty()
                    && matches!(result["stage"].as_str(), Some("model" | "compacting"))
                    && result["pending"].is_null()
                    && result["pause"].as_str().is_none_or(str::is_empty) => {}
            _ => return Err(Boundary::Unsettled),
        }
        let page = state
            .and_then(|s| s["input"]["page_context"].as_str())
            .unwrap_or_default();
        if page.chars().count() > 2000 {
            return Err(Boundary::Invalid);
        }
        let protocol = result["protocol"].as_str().ok_or(Boundary::Invalid)?;
        let mut transcript = Vec::with_capacity(messages.len());
        let mut images = BTreeMap::new();
        for (i, stored) in messages.into_iter().enumerate() {
            if !stored["attachments"].is_null() {
                if stored["role"] != "user"
                    || !stored["attachment_owner"].is_null()
                        && stored["attachment_owner"] != owner.0
                {
                    return Err(Boundary::Invalid);
                }
                let files = stored["attachments"]
                    .as_array()
                    .ok_or(Boundary::Invalid)?
                    .iter()
                    .map(|file| {
                        file["id"]
                            .as_str()
                            .filter(|s| !s.is_empty())
                            .map(str::to_owned)
                            .ok_or(Boundary::Invalid)
                    })
                    .collect::<Check<Vec<_>>>()?;
                if !files.is_empty() {
                    images.insert(i, files);
                }
            }
            transcript.push(Message::from_v81(stored, protocol).map_err(|_| Boundary::Invalid)?)
        }
        if !transcript[start..]
            .iter()
            .any(|m| m.role == "user" && turn["prompt"] == m.content)
        {
            return Err(Boundary::Invalid);
        }
        Engine::v81_calls(&transcript, result, &pending).map_err(|_| Boundary::Unsettled)?;
        Ok(Self {
            input,
            result: result.clone(),
            messages: transcript,
            images,
            page: page.into(),
            pending,
            available,
            start,
        })
    }
    fn restore(mut self, source: &document::Source<'_>, view: &Conversation) -> Result<Engine> {
        if self.input.connection_id.is_empty() {
            self.input.connection_id = source.selection.id.clone();
        }
        self.input.approval = Approval::Review;
        // .81 always interpreted relative dates in Shanghai civil time.
        // Never reinterpret an old request relative to the retry date.
        let original = view
            .turns
            .last()
            .and_then(|t| t.started.parse::<chrono::DateTime<chrono::Utc>>().ok())
            .map(|at| anchor(at, chrono_tz::Asia::Shanghai));
        let mut engine = Engine::new_at(
            self.input,
            &source.selection.provider,
            source.selection.persona,
            Vec::new(),
            Message::new("user", ""),
            &self.page,
            original,
        );
        let context = engine.messages.swap_remove(1);
        engine.messages.truncate(1);
        let mut attachments = BTreeMap::new();
        for (i, t) in view.turns.iter().enumerate() {
            for file in &t.attachments {
                attachments.insert(file.id.as_str(), i);
            }
        }
        for (i, mut message) in self.messages.into_iter().enumerate().skip(1) {
            // A legacy summary role must not create additional system instructions.
            if message.role == "system" {
                message.role = "user".into();
                message.content = format!("Historical context only.\n{}", message.content);
            }
            if i == self.start {
                engine.history_start = engine.messages.len();
                engine.messages.push(context.clone());
            }
            // Both the original and the automatically summarized forms can
            // contain a Go permission preamble. Replace it, keeping the page
            // as data and the user's actual prompt verbatim.
            if (i == self.start || i == self.start + 1)
                && message.role == "user"
                && message
                    .content
                    .starts_with("Current execution_context (supersedes historical run settings;")
                && !self.images.contains_key(&i)
                && view
                    .turns
                    .last()
                    .is_none_or(|t| t.prompt != message.content)
            {
                continue;
            }
            for id in self.images.remove(&i).into_iter().flatten() {
                let turn = attachments.get(id.as_str()).ok_or(Error::Changed)?;
                engine.image_refs.push((engine.messages.len(), *turn, id));
            }
            engine.messages.push(message);
        }
        engine.available = self.available;
        engine
            .with_v81_checkpoint(self.result, self.pending)
            .map_err(|_| Error::Changed)
    }
}

pub(super) fn review(
    source: &document::Source<'_>,
    owner: Owner,
    doc: &Document,
    turn: &mut Value,
    input: &Review,
) -> Result<Engine> {
    if turn["id"] != input.turn_id.to_string() {
        return Err(Error::Changed);
    }
    let record = Record::from_bytes(source.raw, source.id)?;
    let chat = Conversation::from_record(&record, source.raw)?;
    let last = chat.turns.last().ok_or(Error::Changed)?;
    if (input.decision == "retry" && !last.retryable)
        || (input.decision != "retry"
            && !matches!(
                last.status.as_str(),
                "awaiting_approval" | "awaiting_input" | "paused"
            ))
    {
        return Err(Error::Changed);
    }
    let raw = prior(doc)?;
    let mut state = if raw.as_ref().is_some_and(|s| s["v3_state"] == 1) {
        doc.resume()?
    } else {
        Legacy::parse(doc, owner, source.id, turn, raw.as_ref())
            .map_err(|_| Error::Changed)?
            .restore(source, &chat)?
    };
    if !state.matches(&source.selection.provider)
        || state.input.connection_id != source.selection.id
    {
        return Err(Error::Changed);
    }
    state.review(input).map_err(|_| Error::Changed)?;
    if input.decision == "retry" {
        for s in turn["steering"].as_array_mut().into_iter().flatten() {
            if s["status"] == "pending" {
                let msg = s["message"].as_str().ok_or(Error::Changed)?;
                state.steer(msg);
                s["status"] = "applied".into();
                s["applied_at"] = now().into();
            }
        }
    }
    source.restore_evidence(&mut state)?;
    Ok(state)
}
