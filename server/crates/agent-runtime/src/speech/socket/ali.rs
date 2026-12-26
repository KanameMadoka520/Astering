use super::*;
use std::collections::HashMap;
pub(super) fn config(c: &Speech, rate: u32, mode: SpeechMode, task: &str) -> Value {
    let o = &c.options;
    if c.protocol == "dashscope-asr" {
        let mut parameters = json!({"format":"pcm","sample_rate":rate});
        if mode == SpeechMode::Note {
            parameters["heartbeat"] = json!(true);
            parameters["multi_threshold_mode_enabled"] = json!(true);
        }
        if let Some(lang) = o.hint() {
            parameters["language_hints"] = json!([lang]);
        }
        if !o.vocabulary_id.is_empty() {
            parameters["vocabulary_id"] = json!(o.vocabulary_id);
        }
        for word in &o.hotwords {
            parameters["vocabulary"][word] = json!(3);
        }
        let mut input = json!({});
        if !o.prompt.is_empty() {
            input["context"] =
                json!([{"role":"user","content":[{"type":"input_text","text":o.prompt}]}]);
        }
        return json!({"header":{"action":"run-task","task_id":task,"streaming":"duplex"},
            "payload":{"task_group":"audio","task":"asr","function":"recognition","model":c.model,"parameters":parameters,"input":input}});
    }
    let mut session = json!({"input_audio_format":"pcm","sample_rate":rate,"turn_detection":null});
    if mode == SpeechMode::Note {
        session["turn_detection"] =
            json!({"type":"server_vad","threshold":0.0,"silence_duration_ms":400});
    }
    if let Some(lang) = o.hint() {
        session["input_audio_transcription"] = json!({"language":lang});
    }
    json!({"type":"session.update","event_id":id(),"session":session})
}
pub(super) fn encode(
    frame: SpeechFrame,
    dash: bool,
    mode: SpeechMode,
    task: &str,
) -> Result<Vec<Message>> {
    Ok(match frame {
        SpeechFrame::Pcm(data) if dash => vec![Message::Binary(data.into())],
        SpeechFrame::Pcm(data) => vec![event(
            json!({"type":"input_audio_buffer.append","event_id":id(),"audio":STANDARD.encode(data)}),
        )],
        SpeechFrame::Commit => return Err(Failure::Invalid),
        SpeechFrame::Finish if dash => vec![event(
            json!({"header":{"action":"finish-task","task_id":task,"streaming":"duplex"},"payload":{"input":{}}}),
        )],
        SpeechFrame::Finish => {
            let mut messages = vec![];
            if mode == SpeechMode::Short {
                messages.push(event(
                    json!({"type":"input_audio_buffer.commit","event_id":id()}),
                ));
            }
            messages.push(event(json!({"type":"session.finish","event_id":id()})));
            messages
        }
    })
}
struct Caption {
    uid: String,
    text: String,
    begin: Option<u64>,
    end: Option<u64>,
    done: bool,
}
#[derive(Default)]
pub(super) struct Captions {
    list: HashMap<String, Caption>,
    bytes: usize,
    last: u64,
}
fn timestamp(v: &Value) -> Result<Option<u64>> {
    if v.is_null() {
        return Ok(None);
    }
    Ok(Some(
        v.as_u64()
            .filter(|x| *x <= 480000)
            .ok_or(Failure::Malformed)?,
    ))
}
impl Captions {
    pub fn consume(&mut self, v: &Value, dash: bool, duration: u64) -> Result<Option<Delta>> {
        let (key, text, complete, start, end) = if dash {
            let s = &v["payload"]["output"]["sentence"];
            if v["header"]["event"] != "result-generated" || s.is_null() || s["heartbeat"] == true {
                return Ok(None);
            }
            let key = s["sentence_id"]
                .as_u64()
                .filter(|k| *k != 0)
                .ok_or(Failure::Malformed)?;
            (
                key.to_string(),
                Some(s["text"].as_str().ok_or(Failure::Malformed)?.to_owned()),
                s["sentence_end"] == true,
                timestamp(&s["begin_time"])?,
                timestamp(&s["end_time"])?,
            )
        } else {
            let (text, done) = match v["type"].as_str() {
                Some("conversation.item.input_audio_transcription.text") => (
                    Some(format!(
                        "{}{}",
                        v["text"].as_str().unwrap_or(""),
                        v["stash"].as_str().unwrap_or("")
                    )),
                    false,
                ),
                Some("conversation.item.input_audio_transcription.completed") => (
                    Some(
                        v["transcript"]
                            .as_str()
                            .ok_or(Failure::Malformed)?
                            .to_owned(),
                    ),
                    true,
                ),
                Some("input_audio_buffer.speech_started" | "input_audio_buffer.speech_stopped") => {
                    (None, false)
                }
                _ => return Ok(None),
            };
            let key = v["item_id"]
                .as_str()
                .filter(|s| !s.is_empty() && s.len() <= 256)
                .ok_or(Failure::Malformed)?;
            (
                key.to_owned(),
                text,
                done,
                timestamp(&v["audio_start_ms"])?,
                timestamp(&v["audio_end_ms"])?,
            )
        };
        if self.list.len() >= 4096 && !self.list.contains_key(&key) {
            return Err(Failure::Oversize);
        }
        let item = self.list.entry(key).or_insert_with(|| Caption {
            uid: id(),
            text: String::new(),
            begin: None,
            end: None,
            done: false,
        });
        item.begin = start.or(item.begin);
        item.end = end.or(item.end);
        if let (Some(a), Some(b)) = (item.begin, item.end)
            && b < a
        {
            return Err(Failure::Malformed);
        }
        let Some(text) = text else { return Ok(None) };
        if item.done || !complete && text == item.text {
            if complete && item.text != text {
                return Err(Failure::Malformed);
            }
            return Ok(None);
        }
        self.bytes = self.bytes - item.text.len() + text.len();
        if self.bytes > MAX_BODY || text.contains('\0') {
            return Err(Failure::Oversize);
        }
        item.text = text.clone();
        item.done = complete;
        let start_ms = item.begin.unwrap_or(self.last.min(duration));
        let end_ms = item.end.unwrap_or(duration);
        if complete {
            self.last = self.last.max(end_ms.max(start_ms));
        }
        Ok(Some(Delta {
            id: item.uid.clone(),
            text,
            start_ms,
            end_ms: end_ms.max(start_ms),
            complete,
            timing_estimated: item.begin.is_none() || item.end.is_none() || end_ms < start_ms,
        }))
    }
    pub fn finish(self) -> Result<()> {
        if self
            .list
            .values()
            .any(|item| !item.done && !item.text.trim().is_empty())
        {
            return Err(Failure::Interrupted);
        }
        Ok(())
    }
}
