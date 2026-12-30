use super::*;
use reqwest::multipart::{Form, Part};

fn media_type(ext: &str) -> Result<&'static str> {
    Ok(match ext {
        "wav" => "audio/wav",
        "mp3" => "audio/mpeg",
        "flac" => "audio/flac",
        "webm" => "audio/webm",
        "mp4" | "m4a" => "audio/mp4",
        "ogg" => "audio/ogg",
        "aac" => "audio/aac",
        _ => return Err(Failure::Invalid),
    })
}

fn payload(c: &Speech, ext: &str, audio: &[u8]) -> Result<Value> {
    let mime = media_type(ext)?;
    let o = &c.options;
    if c.protocol == "gemini" {
        if audio.len() > 14 * 1024 * 1024 {
            return Err(Failure::Oversize);
        }
        return Ok(
            json!({"contents":[{"role":"user","parts":[{"text":PROMPT},{"inlineData":{"mimeType":mime,"data":STANDARD.encode(audio)}}]}]}),
        );
    }
    if !matches!(ext, "wav" | "mp3") {
        return Err(Failure::Invalid);
    }
    let mut data = STANDARD.encode(audio);
    if c.protocol != "openai-audio" {
        data = format!("data:{mime};base64,{data}")
    }
    let mut content = json!({"type":"input_audio","input_audio":{"data":data}});
    if c.protocol == "dashscope-file-asr" {
        let mut params = json!({"format":ext});
        if let Some((_, rate)) = pcm(audio) {
            params["sample_rate"] = json!(rate);
        }
        if let Some(lang) = o.hint() {
            params["language_hints"] = json!([lang]);
        }
        if !o.vocabulary_id.is_empty() {
            params["vocabulary_id"] = json!(o.vocabulary_id);
        }
        let mut messages = vec![];
        let text = format!("{} {}", o.prompt, o.hotwords.join(" "));
        let text = text.trim();
        if text.chars().count() > 400 {
            return Err(Failure::Invalid);
        }
        if !text.is_empty() {
            messages.push(json!({"role":"user","content":[{"type":"input_text","text":text}]}))
        }
        messages.push(json!({"role":"user","content":[content]}));
        return Ok(json!({"model":c.model,"input":{"messages":messages},"parameters":params}));
    }
    content["input_audio"]["format"] = json!(ext);
    let mut body = json!({"model":c.model,"stream":c.file_streaming()});
    let mut parts = vec![];
    if c.protocol == "openai-audio" {
        body["modalities"] = json!(["text"]);
        parts.push(json!({"type":"text","text":PROMPT}));
    } else if !o.language.is_empty() {
        body["asr_options"] = json!({"language":o.language});
    }
    parts.push(content);
    body["messages"] = json!([{"role":"user","content":parts}]);
    Ok(body)
}
fn multipart(c: &Speech, filename: &str, audio: &[u8]) -> Form {
    let mut f = Form::new();
    let mut file = "file";
    let o = &c.options;
    match c.protocol.as_str() {
        "sensevoice" => {
            file = "files";
            f = f
                .text("lang", o.hint().unwrap_or("auto").to_owned())
                .text("use_itn", "true");
        }
        "elevenlabs-transcription" => {
            f = f
                .text("model_id", c.model.clone())
                .text("timestamps_granularity", "none")
                .text("tag_audio_events", "false");
            if let Some(lang) = o.hint() {
                f = f.text("language_code", lang.to_owned())
            }
            for term in &o.hotwords {
                f = f.text("keyterms", term.clone());
            }
        }
        _ => {
            f = f
                .text("model", c.model.clone())
                .text("response_format", "json");
            if let Some(lang) = o.hint() {
                f = f.text("language", lang.to_owned())
            }
            if !o.prompt.is_empty() {
                f = f.text("prompt", o.prompt.clone())
            }
        }
    }
    f.part(
        file,
        Part::bytes(audio.to_owned()).file_name(filename.to_owned()),
    )
}
pub(super) async fn send(
    client: &Client,
    c: &Speech,
    filename: &str,
    audio: &[u8],
    started: Instant,
) -> Result<(String, Option<u64>)> {
    let name = filename
        .rsplit(['/', '\\'])
        .next()
        .ok_or(Failure::Invalid)?;
    if name.trim().is_empty()
        || name.len() > 512
        || name.contains(char::is_control)
        || name.contains('"')
    {
        return Err(Failure::Invalid);
    }
    let req = client.post(c.url.clone()).headers(c.headers()?);
    let req = match c.protocol.as_str() {
        "sensevoice" | "elevenlabs-transcription" | "openai-transcription" => {
            req.multipart(multipart(c, name, audio))
        }
        _ => {
            let ext = name
                .rsplit_once('.')
                .ok_or(Failure::Invalid)?
                .1
                .to_ascii_lowercase();
            req.json(&payload(c, &ext, audio)?)
        }
    };
    let mut resp = req.send().await.map_err(|_| Failure::Transport)?;
    if !resp.status().is_success() {
        return Err(Failure::Http(resp.status().as_u16()));
    }
    if c.protocol == "mimo-asr"
        && resp
            .headers()
            .get("content-type")
            .and_then(|h| h.to_str().ok())
            .and_then(|content_type| content_type.split(';').next())
            .is_some_and(|media_type| media_type.trim().eq_ignore_ascii_case("text/event-stream"))
    {
        return mimo_stream(resp, started).await;
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = resp.chunk().await.map_err(|_| Failure::Interrupted)? {
        if bytes.len() + chunk.len() > MAX_BODY {
            return Err(Failure::Oversize);
        }
        bytes.extend(chunk);
    }
    let body: Value = serde_json::from_slice(&bytes).map_err(|_| Failure::Malformed)?;
    Ok((parse(&c.protocol, &body)?, None))
}

#[derive(Default)]
struct MimoTranscript {
    text: String,
    first_text_ms: Option<u64>,
    stopped: bool,
}
impl MimoTranscript {
    fn add(&mut self, data: &[u8], started: Instant) -> Result<bool> {
        if data.trim_ascii() == b"[DONE]" {
            return Ok(true);
        }
        let frame: Value = serde_json::from_slice(data).map_err(|_| Failure::Malformed)?;
        if !frame.is_object() {
            return Err(Failure::Malformed);
        }
        if !frame["error"].is_null() || frame["type"] == "error" {
            return Err(Failure::Interrupted);
        }
        let choice = &frame["choices"][0];
        if let Some(text) = choice["delta"]["content"].as_str() {
            if !text.trim().is_empty() {
                self.first_text_ms.get_or_insert(elapsed(started));
            }
            self.text.push_str(text);
        }
        match choice["finish_reason"].as_str() {
            Some("stop") => self.stopped = true,
            Some("length") => return Err(Failure::Limit),
            Some(_) => return Err(Failure::Interrupted),
            None => {}
        }
        Ok(false)
    }

    fn finish(self) -> Result<(String, Option<u64>)> {
        if self.text.trim().is_empty() || self.text.contains('\0') {
            return Err(Failure::Malformed);
        }
        Ok((self.text, self.first_text_ms))
    }
}

async fn mimo_stream(
    mut response: reqwest::Response,
    started: Instant,
) -> Result<(String, Option<u64>)> {
    let mut transcript = MimoTranscript::default();
    let mut total = 0;
    let mut line = Vec::new();
    let mut event = Vec::new();
    let mut provider_error = false;
    loop {
        let chunk = response.chunk().await.map_err(|_| Failure::Interrupted)?;
        let bytes = if let Some(chunk) = &chunk {
            if chunk.len() > MAX_BODY - total {
                return Err(Failure::Oversize);
            }
            total += chunk.len();
            chunk.as_ref()
        } else {
            // Some compatible servers close immediately after their final data line.
            b"\n\n"
        };
        for part in bytes.split_inclusive(|byte| *byte == b'\n') {
            line.extend_from_slice(part);
            if line.last() != Some(&b'\n') {
                continue;
            }
            line.pop();
            let field = line.strip_suffix(b"\r").unwrap_or(&line);
            if field.is_empty() {
                if provider_error {
                    return Err(Failure::Interrupted);
                }
                if !event.is_empty() && transcript.add(&event, started)? {
                    return transcript.finish();
                }
                event.clear();
            } else if let Some(data) = field.strip_prefix(b"data:") {
                event.extend_from_slice(data.strip_prefix(b" ").unwrap_or(data));
                event.push(b'\n');
            } else if let Some(kind) = field.strip_prefix(b"event:") {
                provider_error = kind.trim_ascii() == b"error";
            }
            line.clear();
        }
        if chunk.is_none() {
            return if transcript.stopped {
                transcript.finish()
            } else {
                Err(Failure::Interrupted)
            };
        }
    }
}
fn parse(protocol: &str, v: &Value) -> Result<String> {
    let text = match protocol {
        "gemini" | "sensevoice" => {
            let (items, separator) = if protocol == "gemini" {
                (&v["candidates"][0]["content"]["parts"], "")
            } else {
                (&v["result"], "\n")
            };
            items
                .as_array()
                .ok_or(Failure::Malformed)?
                .iter()
                .filter(|v| v["thought"] != true)
                .filter_map(|v| v["text"].as_str())
                .collect::<Vec<_>>()
                .join(separator)
        }
        "openai-audio" | "mimo-asr" => v["choices"][0]["message"]["content"]
            .as_str()
            .ok_or(Failure::Malformed)?
            .to_owned(),
        "dashscope-file-asr" => v["output"]["text"]
            .as_str()
            .ok_or(Failure::Malformed)?
            .to_owned(),
        _ => v["text"].as_str().ok_or(Failure::Malformed)?.to_owned(),
    };
    if text.trim().is_empty() || text.contains('\0') {
        return Err(Failure::Malformed);
    }
    Ok(text)
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::{
        Json, Router,
        body::{Body, Bytes},
        routing::post,
    };
    use futures_util::{StreamExt, stream};

    async fn mimo_fixture(
        non_streaming: bool,
        content_type: &'static str,
        chunks: Vec<Bytes>,
        keep_open: bool,
    ) -> Result<(String, Option<u64>)> {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        let service = Router::new().route(
            "/v1/chat/completions",
            post(move |Json(body): Json<Value>| {
                let chunks = chunks.clone();
                async move {
                    assert_eq!(body["stream"], !non_streaming);
                    assert_eq!(body["model"], "mimo-v2.5-asr");
                    assert_eq!(body["asr_options"], json!({"language":"zh"}));
                    assert_eq!(body["messages"], json!([{"role":"user","content":[{
                        "type":"input_audio",
                        "input_audio":{"data":"data:audio/wav;base64,Zml4dHVyZQ==","format":"wav"}
                    }]}]));
                    let chunks = stream::iter(chunks.into_iter().map(Ok::<_, std::io::Error>));
                    let tail = stream::pending().take(usize::from(keep_open));
                    (
                        [("content-type", content_type)],
                        Body::from_stream(chunks.chain(tail)),
                    )
                }
            }),
        );
        let server = tokio::spawn(async move {
            axum::serve(listener, service).await.unwrap();
        });
        let mut speech = Speech::new(
            "https://speech.example.test/v1",
            "mimo-asr",
            "mimo-v2.5-asr",
            String::new(),
            SpeechOptions {
                language: "zh".into(),
                ..Default::default()
            },
        )
        .unwrap()
        .with_non_streaming(non_streaming);
        speech.url.set_scheme("http").unwrap();
        speech.url.set_ip_host(address.ip()).unwrap();
        speech.url.set_port(Some(address.port())).unwrap();
        let client = Client::builder().no_proxy().build().unwrap();
        let result = tokio::time::timeout(
            Duration::from_secs(3),
            send(&client, &speech, "voice.wav", b"fixture", Instant::now()),
        )
        .await;
        server.abort();
        result.expect("MiMo request must complete without waiting for the open stream to close")
    }

    #[tokio::test]
    async fn mimo_accepts_json_when_streaming_is_off_or_the_provider_replies_with_json() {
        for non_streaming in [false, true] {
            assert_eq!(
                mimo_fixture(
                    non_streaming,
                    "application/json",
                    vec![Bytes::from_static(
                        br#"{"choices":[{"message":{"content":"Hello world"}}]}"#,
                    )],
                    false,
                )
                .await,
                Ok(("Hello world".into(), None)),
            );
        }
    }

    #[tokio::test]
    async fn mimo_stream_reports_first_text_and_finishes_before_the_upstream_closes() {
        let frames = concat!(
            ": keepalive\r\n\r\n",
            "data: {\"choices\":[\r\n",
            "data: {\"delta\":{\"content\":\"转写\"}}]}\r\n\r\n",
            "data: {\"choices\":[{\"delta\":{\"content\":\" world\"},\"finish_reason\":\"stop\"}]}\n\n",
            "data: {\"choices\":[],\"usage\":{\"completion_tokens\":2}}\n\n",
            "data: [DONE]\n\n",
        );
        let chunks = frames
            .as_bytes()
            .chunks(17)
            .map(Bytes::from_static)
            .collect();
        let (text, first_text_ms) =
            mimo_fixture(false, "text/event-stream; charset=utf-8", chunks, true)
                .await
                .unwrap();
        assert_eq!(text, "转写 world");
        assert!(first_text_ms.is_some_and(|ms| ms > 0));
    }

    #[tokio::test]
    async fn mimo_stream_requires_completion_and_keeps_failures_bounded() {
        let completed = Bytes::from_static(
            b"data: {\"choices\":[{\"delta\":{\"content\":\"confirmed\"},\"finish_reason\":\"stop\"}]}",
        );
        let (text, _) = mimo_fixture(false, "text/event-stream", vec![completed], false)
            .await
            .unwrap();
        assert_eq!(text, "confirmed");
        for (frame, expected) in [
            (
                "data: {\"choices\":[{\"delta\":{\"content\":\"partial\"}}]}\n\n",
                Failure::Interrupted,
            ),
            (
                "data: {\"choices\":[{\"delta\":{\"content\":\"partial\"},\"finish_reason\":\"length\"}]}\n\n",
                Failure::Limit,
            ),
            (
                "event: error\ndata: {\"message\":\"private-text\"}\n\n",
                Failure::Interrupted,
            ),
            ("data: not json\n\n", Failure::Malformed),
        ] {
            let result = mimo_fixture(
                false,
                "text/event-stream",
                vec![Bytes::from_static(frame.as_bytes())],
                false,
            )
            .await;
            assert_eq!(result, Err(expected));
        }
        let result = mimo_fixture(
            false,
            "text/event-stream",
            vec![Bytes::from(vec![b'x'; MAX_BODY + 1])],
            false,
        )
        .await;
        assert_eq!(result, Err(Failure::Oversize));
    }

    #[tokio::test]
    async fn synthetic_transcribers() {
        for protocol in [
            "openai-transcription",
            "gemini",
            "openai-audio",
            "sensevoice",
            "elevenlabs-transcription",
            "dashscope-file-asr",
            "mimo-asr",
        ] {
            let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            let addr = listener.local_addr().unwrap();
            let service=Router::new().route("/",post(move|headers:HeaderMap,data:Bytes|async move{
                let got=String::from_utf8_lossy(&data);
                let body=match protocol{
                    "gemini"=>{
                        assert_eq!(headers["x-goog-api-key"],"test");
                        assert!(got.contains("inlineData"));
                        json!({"candidates":[{"content":{"parts":[{"text":"ignore","thought":true},{"text":"转写"}]}}]})
                    }
                    "openai-audio"|"mimo-asr"=>{
                        assert!(got.contains("input_audio"));
                        assert_eq!(got.contains("data:audio/wav;base64,"),protocol=="mimo-asr");
                        json!({"choices":[{"message":{"content":"转写"}}]})
                    }
                    "dashscope-file-asr"=>{assert!(got.contains("language_hints"));json!({"output":{"text":"转写"}})}
                    "sensevoice"=>{assert!(got.contains("use_itn"));json!({"result":[{"text":"转写"}]})}
                    "elevenlabs-transcription"=>{assert_eq!(headers["xi-api-key"],"test");assert!(got.contains("model_id"));json!({"text":"转写"})}
                    _=>{assert_eq!(headers["authorization"],"Bearer test");assert!(got.contains("response_format"));json!({"text":"转写"})}
                };
                Json(body)
            }));
            let task = tokio::spawn(async move {
                axum::serve(listener, service).await.unwrap();
            });
            let mut c = Speech::new(
                "https://speech.example",
                protocol,
                "model",
                "test".into(),
                SpeechOptions {
                    language: "zh".into(),
                    ..Default::default()
                },
            )
            .unwrap();
            c.url = Url::parse(&format!("http://{addr}/")).unwrap();
            let client = Client::builder().no_proxy().build().unwrap();
            assert_eq!(
                send(&client, &c, "../x.wav", b"fixture", Instant::now())
                    .await
                    .unwrap(),
                ("转写".into(), None)
            );
            task.abort();
        }
    }
}
