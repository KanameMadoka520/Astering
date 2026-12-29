use crate::{Definition, Failure, Provider, Result};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

#[derive(Clone, Serialize, Deserialize)]
pub struct Call {
    pub id: String,
    #[serde(rename = "type")]
    pub kind: String,
    pub function: Function,
}
impl Call {
    pub fn args(&self) -> std::result::Result<Value, crate::ToolError> {
        let raw = &self.function.arguments;
        if raw.len() > 256 * 1024 {
            return Err(crate::ToolError::Invalid);
        }
        let parsed: Value = serde_json::from_str(raw).map_err(|_| crate::ToolError::Invalid)?;
        if !parsed.is_object() {
            return Err(crate::ToolError::Invalid);
        }
        Ok(parsed)
    }
}

#[derive(Clone, Serialize, Deserialize)]
pub struct Function {
    pub name: String,
    pub arguments: String,
}

#[derive(Clone)]
pub struct Picture {
    pub mime: String,
    pub data: std::sync::Arc<str>,
}
impl Picture {
    pub fn encode(mime: &str, bytes: &[u8]) -> Result<Self> {
        use base64::Engine;
        if !matches!(
            mime,
            "image/png" | "image/jpeg" | "image/webp" | "image/gif"
        ) {
            return Err(Failure::Invalid);
        }
        Ok(Self {
            mime: mime.into(),
            data: base64::engine::general_purpose::STANDARD
                .encode(bytes)
                .into(),
        })
    }
    fn url(&self) -> String {
        format!("data:{};base64,{}", self.mime, self.data)
    }
}

#[derive(Clone, Default, Serialize, Deserialize)]
pub struct Message {
    pub role: String,
    pub content: String,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub tool_calls: Vec<Call>,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub tool_call_id: String,
    #[serde(skip)]
    pub pictures: Vec<Picture>,
    /// Generated at the authenticated file boundary only. Never accept inline
    /// evidence from a client or copy its contents into execution checkpoints.
    #[serde(skip)]
    pub attachment_context: String,
    #[serde(skip)]
    pub attachment_bytes: usize,
    #[serde(skip)]
    native: Option<Value>,
    #[serde(skip)]
    gemini_signatures: std::collections::BTreeMap<String, String>,
}
impl Message {
    /// The Go checkpoint kept provider-native arrays. Retain only the
    /// signature of each matching Gemini function, never arbitrary content.
    pub fn from_v81(mut raw: Value, protocol: &str) -> Result<Self> {
        let native = raw.get_mut("native").map(Value::take);
        let mut message: Self = serde_json::from_value(raw).map_err(|_| Failure::Invalid)?;
        if protocol != "gemini" || message.role != "assistant" || message.tool_calls.is_empty() {
            return Ok(message);
        }
        let Some(parts) = native.as_ref().and_then(Value::as_array) else {
            return Ok(message);
        };
        let mut calls = message.tool_calls.iter();
        for (index, part) in parts.iter().enumerate() {
            let Some(call) = part.get("functionCall") else {
                continue;
            };
            let Some(expected) = calls.next() else {
                return Err(Failure::Invalid);
            };
            let id = call["id"]
                .as_str()
                .filter(|s| !s.is_empty())
                .map(str::to_owned)
                .unwrap_or_else(|| format!("gemini-call-{index}"));
            if expected.id != id || call["name"] != expected.function.name {
                return Err(Failure::Invalid);
            }
            if let Some(signature) = part["thoughtSignature"].as_str().filter(|s| !s.is_empty()) {
                if signature.len() > 128 * 1024 {
                    return Err(Failure::Oversize);
                }
                message.gemini_signatures.insert(id, signature.into());
            }
        }
        Ok(message)
    }
    pub fn new(role: &str, content: impl Into<String>) -> Self {
        Self {
            role: role.to_owned(),
            content: content.into(),
            ..Default::default()
        }
    }
    fn text(&self) -> std::borrow::Cow<'_, str> {
        if self.role == "user" && !self.attachment_context.is_empty() {
            format!("{}{}", self.content, self.attachment_context).into()
        } else {
            self.content.as_str().into()
        }
    }
    pub fn tool(id: &str, text: impl Into<String>) -> Self {
        Self {
            tool_call_id: id.into(),
            ..Self::new("tool", text)
        }
    }
}

#[derive(Default, Copy, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct Usage {
    pub input: u64,
    pub output: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub input_reported: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub output_reported: Option<bool>,
    pub cached: u64,
    /// Explicit writes only. Absence and a reported zero are different.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cache_created: Option<u64>,
    pub reasoning: u64,
    pub partial: bool,
    pub reported: bool,
    pub cache_reported: bool,
    pub reasoning_reported: bool,
}
impl Usage {
    fn observed_counts(&self) -> (bool, bool) {
        (
            self.input_reported.unwrap_or(self.reported),
            self.output_reported.unwrap_or(self.reported),
        )
    }

    fn record_counts(&mut self, input: bool, output: bool) {
        self.reported = input || output;
        // Full records use the original wire shape. An explicit false
        // distinguishes omitted counters from measured zero in partial ones.
        self.input_reported = (self.reported && !input).then_some(false);
        self.output_reported = (self.reported && !output).then_some(false);
    }

    pub fn accumulate(&mut self, more: Self) {
        let (input, output) = self.observed_counts();
        let (more_input, more_output) = more.observed_counts();
        self.input = self.input.saturating_add(more.input);
        self.output = self.output.saturating_add(more.output);
        self.cached = self.cached.saturating_add(more.cached);
        // Keep the aggregate absent if any contributing request lacks a
        // counter. Individual steps still expose every reported observation.
        self.cache_created = if self.reported || self.partial {
            self.cache_created
                .zip(more.cache_created)
                .map(|(a, b)| a.saturating_add(b))
        } else {
            more.cache_created
        };
        self.reasoning = self.reasoning.saturating_add(more.reasoning);
        self.partial |= more.partial || !more_input || !more_output;
        self.record_counts(input || more_input, output || more_output);
        self.cache_reported |= more.cache_reported;
        self.reasoning_reported |= more.reasoning_reported;
    }
    fn update(&mut self, data: &Value, uncached_input: Option<&mut Option<u64>>) {
        let n = |name: &str| {
            data.pointer(name)
                .and_then(Value::as_u64)
                .filter(|n| *n <= u32::MAX as u64)
        };
        let first = |paths: &[&str]| paths.iter().find_map(|s| n(s));
        let input = first(&["/input_tokens", "/prompt_tokens", "/promptTokenCount"]);
        let output = first(&[
            "/output_tokens",
            "/completion_tokens",
            "/candidatesTokenCount",
        ]);
        let created = first(&[
            "/input_tokens_details/cache_write_tokens",
            "/prompt_tokens_details/cache_write_tokens",
            "/cache_creation_input_tokens",
        ]);
        let cached = first(&[
            "/input_tokens_details/cached_tokens",
            "/prompt_tokens_details/cached_tokens",
            "/cache_read_input_tokens",
            "/cachedContentTokenCount",
            "/prompt_cache_hit_tokens",
        ]);
        let reasoning = first(&[
            "/output_tokens_details/reasoning_tokens",
            "/completion_tokens_details/reasoning_tokens",
            "/thoughtsTokenCount",
        ]);
        // A streamed usage block is cumulative, not a delta. Messages
        // expresses reads, writes and ordinary input as disjoint counters.
        // Chat/Responses report reads and writes *within* total input.
        if created.is_some() {
            self.cache_created = created;
        }
        if let Some(base) = uncached_input {
            if input.is_some() {
                *base = input;
            }
            if let Some(ordinary) = *base {
                self.input =
                    ordinary + cached.unwrap_or(self.cached) + self.cache_created.unwrap_or(0);
            }
        } else if let Some(v) = input {
            self.input = v;
        }
        if let Some(v) = output {
            self.output = v + n("/thoughtsTokenCount").unwrap_or(0)
        }
        if let Some(v) = cached {
            self.cached = v;
            self.cache_reported = true
        }
        if let Some(v) = reasoning {
            self.reasoning = v;
            self.reasoning_reported = true
        }
        let (seen_input, seen_output) = self.observed_counts();
        self.record_counts(
            seen_input || input.is_some(),
            seen_output || output.is_some(),
        );
    }
}

#[cfg(test)]
#[test]
fn usage_observations_keep_measured_zero_and_partial_totals() {
    let mut measurements = Usage::default();
    measurements.update(&json!({"input_tokens":0}), None);
    assert_eq!(measurements.observed_counts(), (true, false));
    assert_eq!(
        serde_json::to_value(measurements).unwrap()["output_reported"],
        false
    );
    let mut totals = Usage::default();
    totals.accumulate(measurements);
    assert!(totals.partial);
    assert_eq!(totals.observed_counts(), (true, false));
    assert_eq!(totals.input, 0);
    measurements.update(&json!({"output_tokens":4}), None);
    assert_eq!(measurements.observed_counts(), (true, true));
    assert_eq!(measurements.input, 0);
    totals.accumulate(measurements);
    assert!(totals.partial);
    assert_eq!(totals.observed_counts(), (true, true));
    assert_eq!(totals.output, 4);
    assert_eq!(totals.input, 0);
    assert!(
        serde_json::to_value(totals)
            .unwrap()
            .get("output_reported")
            .is_none()
    );
}

#[derive(Default)]
pub struct Answer {
    pub message: Message,
    pub model: String,
    pub usage: Usage,
    pub stop_reason: String,
    pub streaming: bool,
    pub first_text_ms: Option<u64>,
    pub duration_ms: u64,
    pub http_status: u16,
}

impl Answer {
    /// Only known provider stop categories may enter diagnostic records.
    pub fn diagnostic_stop(&self) -> Option<&'static str> {
        Some(match self.stop_reason.as_str() {
            "stop" => "stop",
            "stop_sequence" => "stop_sequence",
            "end_turn" => "end_turn",
            "length" => "length",
            "max_tokens" => "max_tokens",
            "max_output_tokens" => "max_output_tokens",
            "tool_calls" => "tool_calls",
            "tool_use" => "tool_use",
            "content_filter" => "content_filter",
            "completed" => "completed",
            "failed" => "failed",
            "incomplete" => "incomplete",
            "STOP" => "STOP",
            "MAX_TOKENS" => "MAX_TOKENS",
            "SAFETY" => "SAFETY",
            "BLOCKLIST" => "BLOCKLIST",
            _ => return None,
        })
    }
}

pub(crate) fn body<'a>(
    p: &Provider,
    messages: impl IntoIterator<Item = &'a Message>,
    tools: &[Definition],
) -> Result<Value> {
    let defs: Vec<_> = tools.iter().map(Definition::schema).collect();
    let mut req = json!({"model":p.model,"stream":p.streaming});
    let max = p.max_output_tokens;
    match p.protocol.as_str() {
        "openai-chat" => {
            let mut list = Vec::new();
            for m in messages {
                let mut raw = json!(m);
                if !m.pictures.is_empty() {
                    let mut parts = vec![json!({"type":"text","text":m.text()})];
                    for file in &m.pictures {
                        parts.push(json!({"type":"image_url","image_url":{"url":file.url()}}));
                    }
                    raw["content"] = parts.into();
                } else if !m.attachment_context.is_empty() {
                    raw["content"] = m.text().as_ref().into();
                }
                list.push(raw)
            }
            req["messages"] = list.into();
            if p.streaming {
                req["stream_options"] = json!({"include_usage":true})
            }
            if max > 0 {
                req[&p.output_field] = max.into();
            }
            if !defs.is_empty() {
                req["tools"] = defs
                    .iter()
                    .map(|d| json!({"type":"function","function":d}))
                    .collect()
            }
        }
        "openai-responses" => {
            let mut input = vec![];
            for m in messages {
                if let Some(items) = m.native.as_ref().and_then(Value::as_array) {
                    input.extend(items.iter().cloned());
                    continue;
                }
                if m.role == "tool" {
                    input.push(json!({"type":"function_call_output","call_id":m.tool_call_id,"output":m.content}));
                    continue;
                }
                if !m.content.is_empty()
                    || !m.attachment_context.is_empty()
                    || !m.pictures.is_empty()
                {
                    let content = if m.pictures.is_empty() {
                        Value::from(m.text().into_owned())
                    } else {
                        let mut parts = vec![json!({"type":"input_text","text":m.text()})];
                        for file in &m.pictures {
                            parts.push(json!({"type":"input_image","image_url":file.url()}))
                        }
                        parts.into()
                    };
                    input.push(json!({"role":m.role,"content":content}))
                }
                for call in &m.tool_calls {
                    input.push(json!({"type":"function_call","call_id":call.id,"name":call.function.name,"arguments":call.function.arguments}))
                }
            }
            req["input"] = input.into();
            req["store"] = false.into();
            req["include"] = json!(["reasoning.encrypted_content"]);
            if max > 0 {
                req["max_output_tokens"] = max.into()
            }
            if !defs.is_empty() {
                req["tools"] = defs
                    .into_iter()
                    .map(|mut d| {
                        d["type"] = "function".into();
                        d["strict"] = false.into();
                        d
                    })
                    .collect()
            }
        }
        "anthropic" | "gemini" => {
            let anthropic = p.protocol == "anthropic";
            let mut system = String::new();
            let mut groups: Vec<Value> = vec![];
            let key = if anthropic { "content" } else { "parts" };
            let mut names = std::collections::BTreeMap::new();
            for m in messages {
                if m.role == "system" {
                    system.push_str(&m.content);
                    system.push('\n');
                    continue;
                }
                let role = match m.role.as_str() {
                    "tool" | "user" => "user",
                    "assistant" if anthropic => "assistant",
                    "assistant" => "model",
                    _ => return Err(Failure::Invalid),
                };
                let mut parts = vec![];
                if m.role == "tool" {
                    if anthropic {
                        parts.push(json!({"type":"tool_result","tool_use_id":m.tool_call_id,"content":m.content}));
                    } else {
                        let mut result = json!({"name":names.get(&m.tool_call_id).ok_or(Failure::Invalid)?,"response":{"result":m.content}});
                        if !m.tool_call_id.starts_with("gemini-call-") {
                            result["id"] = m.tool_call_id.clone().into()
                        }
                        parts.push(json!({"functionResponse":result}));
                    }
                } else if !m.content.is_empty() || !m.attachment_context.is_empty() {
                    parts.push(if anthropic {
                        json!({"type":"text","text":m.text()})
                    } else {
                        json!({"text":m.text()})
                    });
                }
                for file in &m.pictures {
                    parts.push(if anthropic{json!({"type":"image","source":{"type":"base64","media_type":file.mime,"data":file.data.as_ref()}})}
                    else{json!({"inlineData":{"mimeType":file.mime,"data":file.data.as_ref()}})});
                }
                for call in &m.tool_calls {
                    let args = call.args().map_err(|_| Failure::Malformed)?;
                    names.insert(call.id.clone(), call.function.name.clone());
                    if anthropic {
                        parts.push(json!({"type":"tool_use","id":call.id,"name":call.function.name,"input":args}));
                    } else {
                        let mut part =
                            json!({"functionCall":{"name":call.function.name,"args":args}});
                        if !call.id.starts_with("gemini-call-") {
                            part["functionCall"]["id"] = call.id.clone().into()
                        }
                        if let Some(signature) = m.gemini_signatures.get(&call.id) {
                            part["thoughtSignature"] = signature.clone().into()
                        }
                        parts.push(part);
                    }
                }
                if let Some(last) = groups.last_mut().filter(|x| x["role"] == role) {
                    last[key]
                        .as_array_mut()
                        .ok_or(Failure::Invalid)?
                        .append(&mut parts);
                } else {
                    groups.push(json!({"role":role,key:parts}))
                }
            }
            if anthropic {
                req["system"] = system.into();
                req["messages"] = groups.into();
                req["max_tokens"] = if max == 0 { 128000 } else { max }.into();
                if !defs.is_empty() {
                    req["tools"]=defs.iter().map(|d|json!({"name":d["name"],"description":d["description"],"input_schema":d["parameters"]})).collect()
                }
            } else {
                req = json!({"systemInstruction":{"parts":[{"text":system}]},"contents":groups});
                if !defs.is_empty() {
                    let declarations:Vec<_>=defs.iter().map(|d|json!({"name":d["name"],"description":d["description"],"parametersJsonSchema":d["parameters"]})).collect();
                    req["tools"] = json!([{"functionDeclarations":declarations}])
                }
                if max > 0 {
                    req["generationConfig"] = json!({"maxOutputTokens":max})
                }
            }
        }
        _ => return Err(Failure::Invalid),
    }
    Ok(req)
}

#[derive(Default)]
pub(crate) struct Decoder {
    pub answer: Answer,
    pub complete: bool,
    observe_failure: bool,
    uncached_input: Option<u64>,
    calls: std::collections::BTreeMap<u64, Call>,
}
fn text<'a>(v: &'a Value, path: &str) -> &'a str {
    v.pointer(path).and_then(Value::as_str).unwrap_or_default()
}
fn list<'a>(v: &'a Value, path: &str) -> &'a [Value] {
    v.pointer(path)
        .and_then(Value::as_array)
        .map(Vec::as_slice)
        .unwrap_or_default()
}
impl Decoder {
    pub fn new(observe_failure: bool) -> Self {
        Self {
            observe_failure,
            ..Self::default()
        }
    }
    pub fn observes_failure(&self) -> bool {
        self.observe_failure
    }
    fn append_call(&mut self, index: u64, id: &str, name: &str, args: &str) -> Result<()> {
        if index >= 128 {
            return Err(Failure::Oversize);
        }
        let entry = self.calls.entry(index).or_insert_with(|| Call {
            id: String::new(),
            kind: "function".into(),
            function: Function {
                name: String::new(),
                arguments: String::new(),
            },
        });
        entry.id.push_str(id);
        entry.function.name.push_str(name);
        entry.function.arguments.push_str(args);
        if entry.id.len() > 256
            || entry.function.name.len() > 128
            || entry.function.arguments.len() > 256 * 1024
        {
            return Err(Failure::Oversize);
        }
        Ok(())
    }
    fn push(&mut self, s: &str) {
        self.answer.message.content.push_str(s)
    }
    fn stop(&mut self, s: &str) -> Result<()> {
        if !s.is_empty() {
            self.answer.stop_reason = s.into()
        }
        if matches!(
            s,
            "length" | "max_tokens" | "MAX_TOKENS" | "max_output_tokens"
        ) {
            return Err(Failure::Limit);
        }
        if matches!(
            s,
            "content_filter" | "SAFETY" | "BLOCKLIST" | "failed" | "incomplete"
        ) {
            return Err(Failure::Interrupted);
        }
        Ok(())
    }
    // Chat Completions can place billing in an empty-choices trailer after
    // the terminal choice. Only inspect that trailer after rejecting output.
    pub fn chat_usage_trailer(&mut self, value: &Value) {
        if value["choices"].as_array().is_some_and(Vec::is_empty) {
            self.answer.usage.update(&value["usage"], None);
        }
    }
    pub fn parse(&mut self, protocol: &str, v: Value, stream: bool) -> Result<()> {
        if self.observe_failure
            && protocol == "openai-responses"
            && matches!(text(&v, "/type"), "response.failed" | "response.incomplete")
        {
            let result = &v["response"];
            self.answer.usage.update(&result["usage"], None);
            self.stop(text(result, "/incomplete_details/reason"))?;
            self.stop(text(result, "/status"))?;
        }
        if !v["error"].is_null()
            || matches!(
                text(&v, "/type"),
                "error" | "response.failed" | "response.incomplete"
            )
        {
            return Err(Failure::Interrupted);
        }
        self.answer.usage.update(
            &v["usage"],
            (protocol == "anthropic").then_some(&mut self.uncached_input),
        );
        if let Some(model) = v["model"].as_str() {
            self.answer.model = model.into()
        }
        match protocol {
            "openai-chat" => {
                let choice = &v["choices"][0];
                let data = if stream {
                    &choice["delta"]
                } else {
                    &choice["message"]
                };
                self.push(text(data, "/content"));
                for (i, c) in list(data, "/tool_calls").iter().enumerate() {
                    let index = if stream {
                        c["index"].as_u64().ok_or(Failure::Malformed)?
                    } else {
                        i as u64
                    };
                    self.append_call(
                        index,
                        text(c, "/id"),
                        text(c, "/function/name"),
                        text(c, "/function/arguments"),
                    )?;
                }
                self.stop(text(choice, "/finish_reason"))?;
            }
            "openai-responses" => {
                if stream {
                    match text(&v, "/type") {
                        "response.output_text.delta" => {
                            self.push(text(&v, "/delta"));
                            return Ok(());
                        }
                        "response.completed" => self.complete = true,
                        _ => return Ok(()),
                    }
                }
                let result = if stream { &v["response"] } else { &v };
                self.answer.usage.update(&result["usage"], None);
                self.stop(text(result, "/incomplete_details/reason"))?;
                self.stop(text(result, "/status"))?;
                if let Some(model) = result["model"].as_str() {
                    self.answer.model = model.into()
                }
                let mut all = String::new();
                for (i, item) in list(result, "/output").iter().enumerate() {
                    if item["type"] == "function_call" {
                        self.append_call(
                            i as u64,
                            text(item, "/call_id"),
                            text(item, "/name"),
                            text(item, "/arguments"),
                        )?
                    }
                    for part in list(item, "/content") {
                        if part["type"] == "output_text" {
                            all.push_str(text(part, "/text"))
                        }
                    }
                }
                if !all.is_empty() {
                    self.answer.message.content = all
                }
                self.answer.message.native = Some(result["output"].clone());
            }
            "anthropic" => {
                if stream {
                    let i = v["index"].as_u64().unwrap_or(0);
                    match text(&v, "/type") {
                        "message_start" => {
                            self.answer
                                .usage
                                .update(&v["message"]["usage"], Some(&mut self.uncached_input));
                            self.answer.model = text(&v, "/message/model").into()
                        }
                        "content_block_start" => {
                            if v["content_block"]["type"] == "tool_use" {
                                self.append_call(
                                    i,
                                    text(&v, "/content_block/id"),
                                    text(&v, "/content_block/name"),
                                    "",
                                )?
                            } else if v["content_block"]["type"] == "text" {
                                self.push(text(&v, "/content_block/text"))
                            }
                        }
                        "content_block_delta" => match text(&v, "/delta/type") {
                            "text_delta" => self.push(text(&v, "/delta/text")),
                            "input_json_delta" => {
                                self.append_call(i, "", "", text(&v, "/delta/partial_json"))?
                            }
                            _ => (),
                        },
                        "content_block_stop" => {
                            if let Some(c) = self.calls.get_mut(&i)
                                && c.function.arguments.is_empty()
                            {
                                c.function.arguments = "{}".into()
                            }
                        }
                        "message_delta" => self.stop(text(&v, "/delta/stop_reason"))?,
                        "message_stop" => self.complete = true,
                        _ => (),
                    }
                } else {
                    self.stop(text(&v, "/stop_reason"))?;
                    for (i, b) in list(&v, "/content").iter().enumerate() {
                        if b["type"] == "text" {
                            self.push(text(b, "/text"))
                        }
                        if b["type"] == "tool_use" {
                            self.append_call(
                                i as u64,
                                text(b, "/id"),
                                text(b, "/name"),
                                &b["input"].to_string(),
                            )?
                        }
                    }
                }
            }
            "gemini" => {
                self.answer.usage.update(&v["usageMetadata"], None);
                if let Some(name) = v["modelVersion"].as_str() {
                    self.answer.model = name.into()
                }
                for part in list(&v, "/candidates/0/content/parts") {
                    if part["thought"] == true {
                        continue;
                    }
                    self.push(text(part, "/text"));
                    if let Some(f) = part.get("functionCall") {
                        let id = f["id"]
                            .as_str()
                            .filter(|v| !v.is_empty())
                            .map(str::to_owned)
                            .unwrap_or_else(|| format!("gemini-call-{}", uuid::Uuid::new_v4()));
                        let args = f
                            .get("args")
                            .map(Value::to_string)
                            .unwrap_or_else(|| "{}".into());
                        self.append_call(self.calls.len() as u64, &id, text(f, "/name"), &args)?;
                        if let Some(signature) =
                            part["thoughtSignature"].as_str().filter(|x| !x.is_empty())
                        {
                            if signature.len() > 128 * 1024 {
                                return Err(Failure::Oversize);
                            }
                            self.answer
                                .message
                                .gemini_signatures
                                .insert(id, signature.to_owned());
                        }
                    }
                }
                let reason = text(&v, "/candidates/0/finishReason");
                self.stop(reason)?;
                self.complete |= reason == "STOP";
            }
            _ => return Err(Failure::Invalid),
        }
        Ok(())
    }
    pub fn finish(mut self, p: &Provider, stream: bool, verified_search: bool) -> Result<Answer> {
        if stream && !self.complete {
            return Err(Failure::Interrupted);
        }
        let mut ids = std::collections::BTreeSet::new();
        for call in self.calls.values() {
            if call.id.is_empty()
                || !ids.insert(&call.id)
                || call.function.name.is_empty()
                || call.args().is_err()
            {
                return Err(Failure::Malformed);
            }
        }
        let a = &mut self.answer;
        a.message.role = "assistant".into();
        a.message.tool_calls = self.calls.into_values().collect();
        if !verified_search
            && a.message.content.trim().is_empty()
            && a.message.tool_calls.is_empty()
        {
            return Err(Failure::Malformed);
        }
        if a.model.is_empty() {
            a.model = p.model.clone()
        }
        a.streaming = stream;
        Ok(self.answer)
    }
}

/// Provider-issued call signatures are required when an encrypted, suspended
/// run resumes. They never enter public messages, exports, model summaries,
/// tool receipts, completed contexts or another protocol's wire format.
pub(crate) mod checkpoint {
    use super::*;
    use std::collections::BTreeMap;
    #[derive(Serialize)]
    struct Borrowed<'a> {
        #[serde(flatten)]
        message: &'a Message,
        #[serde(skip_serializing_if = "BTreeMap::is_empty")]
        gemini_signatures: &'a BTreeMap<String, String>,
    }
    #[derive(Deserialize)]
    struct Owned {
        #[serde(flatten)]
        message: Message,
        #[serde(default)]
        gemini_signatures: BTreeMap<String, String>,
    }
    pub fn serialize<S: serde::Serializer>(
        messages: &[Message],
        serializer: S,
    ) -> std::result::Result<S::Ok, S::Error> {
        serializer.collect_seq(messages.iter().map(|message| Borrowed {
            message,
            gemini_signatures: &message.gemini_signatures,
        }))
    }
    pub fn deserialize<'de, D: serde::Deserializer<'de>>(
        deserializer: D,
    ) -> std::result::Result<Vec<Message>, D::Error> {
        let rows = Vec::<Owned>::deserialize(deserializer)?;
        Ok(rows
            .into_iter()
            .map(|row| {
                let mut message = row.message;
                message.gemini_signatures = row.gemini_signatures;
                message
            })
            .collect())
    }
}
#[cfg(test)]
mod gemini_tests {
    use super::*;
    use crate::{Options, State};
    #[test]
    fn v81_only_restores_signatures_of_matching_gemini_calls() {
        let raw = json!({"role":"assistant","content":"","tool_calls":[{"id":"gemini-call-1","type":"function","function":{"name":"ask_user","arguments":"{}"}}],
            "native":[{"thought":true,"text":"not-for-history"},{"functionCall":{"name":"ask_user","args":{}},"thoughtSignature":"opaque-signature"}]});
        let m = Message::from_v81(raw.clone(), "gemini").unwrap();
        assert_eq!(m.gemini_signatures["gemini-call-1"], "opaque-signature");
        let text = serde_json::to_string(&m).unwrap();
        assert!(!text.contains("opaque-signature") && !text.contains("not-for-history"));
        assert!(
            Message::from_v81(raw.clone(), "openai-chat")
                .unwrap()
                .gemini_signatures
                .is_empty()
        );
        let mut wrong = raw;
        wrong["native"][1]["functionCall"]["name"] = "other".into();
        assert!(Message::from_v81(wrong, "gemini").is_err());
    }
    #[test]
    fn wire_contract_and_private_signature_survive_an_approval_checkpoint() {
        let p = Provider::new(
            "https://test.invalid",
            "gemini",
            "fixture",
            "".into(),
            false,
        )
        .unwrap();
        let mut decoder = Decoder::default();
        let part = json!({"functionCall":{"id":"real-id","name":"invoke_tool","args":{"name":"history","arguments":{"id":1}}},"thoughtSignature":"opaque-signature"});
        let second = json!({"functionCall":{"name":"ask_user","args":{"question":"who?"}}});
        decoder.parse("gemini",json!({"candidates":[{"content":{"parts":[{"thought":true,"text":"hidden-fixture"},part,second]},"finishReason":"STOP"}]}),false).unwrap();
        let answer = decoder.finish(&p, false, false).unwrap();
        let mut state = State::new(
            Options::default().normalized().unwrap(),
            &p,
            false,
            vec![],
            Message::new("user", "task"),
            "",
        );
        state.interactive = true;
        let defs = state.definitions(&[], false);
        state.accept(answer, &p, &defs, String::new(), 0, 0);
        let sealed = serde_json::to_string(&state).unwrap();
        assert!(sealed.contains("opaque-signature"));
        assert!(!sealed.contains("hidden-fixture"));
        let mut checkpoint: State = serde_json::from_str(&sealed).unwrap();
        checkpoint.messages.push(Message::tool("real-id", "1"));
        let second_id = checkpoint.pending[1].id.clone();
        checkpoint.messages.push(Message::tool(&second_id, "2"));
        let messages = &checkpoint.messages;
        assert!(
            !serde_json::to_string(messages)
                .unwrap()
                .contains("opaque-signature")
        );
        assert!(!checkpoint.result.to_string().contains("opaque-signature"));
        let req = body(&p, messages, &defs).unwrap();
        let groups = req["contents"].as_array().unwrap();
        let model = &groups[groups.len() - 2]["parts"];
        assert_eq!(model[0], part);
        assert_eq!(model[1], second);
        let results = &groups.last().unwrap()["parts"];
        assert_eq!(results[0]["functionResponse"]["name"], "invoke_tool");
        assert_eq!(results[0]["functionResponse"]["id"], "real-id");
        assert!(results[1]["functionResponse"].get("id").is_none());
        let defs = req["tools"][0]["functionDeclarations"].as_array().unwrap();
        assert!(
            defs.iter()
                .all(|d| d["parametersJsonSchema"].is_object() && d.get("parameters").is_none())
        );
    }
}

#[cfg(test)]
mod usage_tests {
    use super::*;
    #[test]
    fn messages_usage_is_disjoint_and_streaming_stats_are_cumulative() {
        let mut d = Decoder::default();
        d.parse("anthropic",json!({"type":"message_start","message":{"usage":{"input_tokens":8,"cache_read_input_tokens":250,"cache_creation_input_tokens":100,"cache_creation":{"ephemeral_5m_input_tokens":100}}}}),true).unwrap();
        assert_eq!(d.answer.usage.input, 358);
        assert_eq!(d.answer.usage.cache_created, Some(100));
        for n in [7, 11, 11] {
            d.parse(
                "anthropic",
                json!({"type":"message_delta","usage":{"input_tokens":8,"output_tokens":n}}),
                true,
            )
            .unwrap();
        }
        let usage = d.answer.usage;
        assert_eq!(
            (usage.input, usage.output, usage.cached, usage.cache_created),
            (358, 11, 250, Some(100))
        );
        let mut total = Usage::default();
        total.accumulate(usage);
        total.accumulate(usage);
        assert_eq!(total.cache_created, Some(200));
        total.accumulate(Usage {
            input: 3,
            reported: true,
            ..Default::default()
        });
        assert_eq!(total.cache_created, None);
        total.accumulate(usage);
        assert_eq!(total.cache_created, None);
        assert!(
            serde_json::to_value(total)
                .unwrap()
                .get("cache_created")
                .is_none()
        );
    }
    #[test]
    fn responses_usage_never_counts_lifetimes_or_writes_twice() {
        let mut d = Decoder::default();
        d.parse("openai-responses",json!({"type":"response.completed","response":{"status":"completed","usage":{"input_tokens":210,"input_tokens_details":{"cached_tokens":100,"cache_write_tokens":80,"cache_write_tokens_details":{"ttl_30m_tokens":5,"ttl_12h_tokens":75}}}}}),true).unwrap();
        let usage = d.answer.usage;
        assert_eq!(
            (usage.input, usage.cached, usage.cache_created),
            (210, 100, Some(80))
        );
        let mut old: Usage = serde_json::from_value(json!({"input":12,"reported":true})).unwrap();
        assert_eq!(old.cache_created, None);
        old.update(&json!({"input_tokens":47,"input_tokens_details":{"cached_tokens":10,"cache_write_tokens":0}}),None);
        assert_eq!(old.cache_created, Some(0));
        assert_eq!(old.input, 47);
        assert_eq!(serde_json::to_value(old).unwrap()["cache_created"], 0);
    }
}
