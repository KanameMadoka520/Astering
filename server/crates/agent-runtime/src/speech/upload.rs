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
    let mut body = json!({"model":c.model,"stream":false});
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
) -> Result<String> {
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
    let mut bytes = Vec::new();
    while let Some(chunk) = resp.chunk().await.map_err(|_| Failure::Interrupted)? {
        if bytes.len() + chunk.len() > MAX_BODY {
            return Err(Failure::Oversize);
        }
        bytes.extend(chunk);
    }
    let body: Value = serde_json::from_slice(&bytes).map_err(|_| Failure::Malformed)?;
    parse(&c.protocol, &body)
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
    use axum::{Json, Router, body::Bytes, routing::post};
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
                send(&client, &c, "../x.wav", b"fixture").await.unwrap(),
                "转写"
            );
            task.abort();
        }
    }
}
