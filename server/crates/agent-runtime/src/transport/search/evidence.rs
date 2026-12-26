//! Only protocol-defined fields can attest to a search. Textual URLs,
//! fabricated JSON in a message and unrelated tool calls are not evidence.
use super::Source;
use crate::{Failure, Result};
use reqwest::Url;
use serde_json::Value;
use std::collections::BTreeSet;

#[derive(Default)]
pub(in crate::transport) struct Evidence {
    pub(in crate::transport) verified: bool,
    pub(super) sources: Vec<Source>,
    pub(super) entry_point: String,
    seen: BTreeSet<String>,
}

fn text<'a>(v: &'a Value, k: &str) -> &'a str {
    v[k].as_str().unwrap_or_default()
}
fn list(v: &Value) -> &[Value] {
    v.as_array().map(Vec::as_slice).unwrap_or_default()
}
impl Evidence {
    fn source(&mut self, row: &Value, address: &str, snippet: &str) {
        let s = text(row, address);
        if self.sources.len() >= 24 || s.len() > 4096 || s.contains(char::is_control) {
            return;
        }
        let Ok(url) = Url::parse(s) else { return };
        if !matches!(url.scheme(), "https" | "http")
            || url.host_str().is_none()
            || !url.username().is_empty()
            || url.password().is_some()
            || !self.seen.insert(url.to_string())
        {
            return;
        }
        self.verified = true;
        let mut title = text(row, "title");
        if title.trim().is_empty() {
            title = url.host_str().unwrap_or("")
        }
        self.sources.push(Source {
            url: s.into(),
            title: title.chars().take(512).collect(),
            snippet: text(row, snippet).chars().take(512).collect(),
        });
    }
    fn citation(&mut self, c: &Value) {
        if c["type"] == "url_citation" {
            let item = if c["url_citation"].is_object() {
                &c["url_citation"]
            } else {
                c
            };
            self.source(item, "url", "cited_text");
        }
        if c["type"] == "web_search_result_location" {
            self.source(c, "url", "cited_text")
        }
    }
    fn response(&mut self, item: &Value) -> Result<()> {
        match text(item, "type") {
            "web_search_call" => {
                match text(item, "status") {
                    "completed" => self.verified = true,
                    "failed" | "incomplete" => return Err(Failure::Interrupted),
                    _ => return Ok(()),
                }
                for src in list(&item["action"]["sources"]) {
                    self.source(src, "url", "cited_text")
                }
            }
            "message" => {
                for part in list(&item["content"]) {
                    for c in list(&part["annotations"]) {
                        self.citation(c)
                    }
                }
            }
            _ => (),
        }
        Ok(())
    }
    fn anthropic(&mut self, b: &Value) -> Result<()> {
        if b["type"] == "web_search_tool_result" {
            let sources = b["content"].as_array().ok_or(Failure::Interrupted)?;
            self.verified = true;
            for c in sources {
                if c["type"] == "web_search_tool_result_error" {
                    return Err(Failure::Interrupted);
                }
                if c["type"] == "web_search_result" {
                    self.source(c, "url", "cited_text")
                }
            }
        }
        for c in list(&b["citations"]) {
            self.citation(c)
        }
        Ok(())
    }
    pub(in crate::transport) fn observe(&mut self, protocol: &str, v: &Value) -> Result<()> {
        if !v["error"].is_null() {
            return Err(Failure::Interrupted);
        }
        match protocol {
            "deepseek" => {
                let sources = v["results"].as_array().ok_or(Failure::Malformed)?;
                self.verified = true;
                for src in sources {
                    self.source(src, "url", "summary")
                }
            }
            "openai-chat" => {
                for field in ["message", "delta"] {
                    for c in list(&v["choices"][0][field]["annotations"]) {
                        self.citation(c)
                    }
                }
            }
            "openai-responses" => {
                match text(v, "type") {
                    "response.output_item.done" => self.response(&v["item"])?,
                    "response.output_text.annotation.added" => self.citation(&v["annotation"]),
                    _ => (),
                }
                let done = if v["type"] == "response.completed" {
                    &v["response"]
                } else {
                    v
                };
                for item in list(&done["output"]) {
                    self.response(item)?
                }
            }
            "anthropic" => {
                self.anthropic(&v["content_block"])?;
                for b in list(&v["content"]) {
                    self.anthropic(b)?
                }
                if v["delta"]["type"] == "citations_delta" {
                    self.citation(&v["delta"]["citation"])
                }
            }
            "gemini" => {
                let meta = &v["candidates"][0]["groundingMetadata"];
                for c in list(&meta["groundingChunks"]) {
                    self.source(&c["web"], "uri", "snippet")
                }
                if let Some(raw) = meta["searchEntryPoint"]["renderedContent"].as_str() {
                    if raw.len() > 128 * 1024 {
                        return Err(Failure::Oversize);
                    }
                    self.entry_point = raw.into();
                }
            }
            _ => return Err(Failure::Invalid),
        }
        Ok(())
    }
}
