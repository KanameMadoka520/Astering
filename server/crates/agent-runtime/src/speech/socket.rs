use super::*;
use futures_util::{SinkExt, StreamExt};
use tokio::{
    io::{AsyncRead, AsyncWrite},
    net::TcpStream,
    time::timeout,
};
use tokio_tungstenite::{
    MaybeTlsStream, WebSocketStream, client_async_tls_with_config,
    tungstenite::{
        client::IntoClientRequest,
        protocol::{Message, WebSocketConfig},
    },
};
mod ali;
mod file_only;
use turns::Turns;

fn id() -> String {
    uuid::Uuid::new_v4().to_string()
}
fn event(v: Value) -> Message {
    Message::Text(v.to_string().into())
}
async fn connect(c: &Speech) -> Result<Wire<MaybeTlsStream<TcpStream>>> {
    let mut request = c
        .url
        .as_str()
        .into_client_request()
        .map_err(|_| Failure::Destination)?;
    request.headers_mut().extend(c.headers()?);
    let (addrs, connector) = match &c.peer {
        Some(peer) => (
            vec![peer.address],
            Some(tokio_tungstenite::Connector::Rustls(peer.tls.clone())),
        ),
        None => (transport::addresses(&c.url).await?, None),
    };
    let tcp = TcpStream::connect(&addrs[..])
        .await
        .map_err(|_| Failure::Transport)?;
    tcp.set_nodelay(true).map_err(|_| Failure::Transport)?;
    let config = WebSocketConfig::default()
        .max_message_size(Some(MAX_BODY))
        .max_frame_size(Some(MAX_BODY));
    let (ws, _) = client_async_tls_with_config(request, tcp, Some(config), connector)
        .await
        .map_err(|e| match e {
            tokio_tungstenite::tungstenite::Error::Http(r) => Failure::Http(r.status().as_u16()),
            _ => Failure::Transport,
        })?;
    Ok(Wire { ws, total: 0 })
}
struct Wire<S> {
    ws: WebSocketStream<S>,
    total: usize,
}
impl<S: AsyncRead + AsyncWrite + Unpin> Wire<S> {
    async fn send(&mut self, frame: Message) -> Result<()> {
        timeout(Duration::from_secs(5), self.ws.send(frame))
            .await
            .map_err(|_| Failure::Interrupted)?
            .map_err(|_| Failure::Interrupted)
    }
    async fn read(&mut self) -> Result<Message> {
        loop {
            let frame = self
                .ws
                .next()
                .await
                .ok_or(Failure::Interrupted)?
                .map_err(|_| Failure::Interrupted)?;
            self.total += frame.len() + 1;
            if self.total > 32 * 1024 * 1024 || frame.len() > MAX_BODY {
                return Err(Failure::Oversize);
            }
            match frame {
                Message::Text(_) | Message::Binary(_) => return Ok(frame),
                Message::Ping(_) | Message::Pong(_) => continue,
                _ => return Err(Failure::Interrupted),
            }
        }
    }
    async fn json(&mut self) -> Result<Value> {
        let Message::Text(text) = self.read().await? else {
            return Err(Failure::Malformed);
        };
        let v: Value = serde_json::from_str(&text).map_err(|_| Failure::Malformed)?;
        if !v.is_object() {
            return Err(Failure::Malformed);
        }
        if v["type"] == "error"
            || v["type"] == "conversation.item.input_audio_transcription.failed"
            || v["header"]["event"] == "task-failed"
        {
            return Err(Failure::Unavailable);
        }
        Ok(v)
    }
}
pub(super) async fn file(
    c: &Speech,
    pcm: &[u8],
    rate: u32,
    started: Instant,
) -> Result<(String, Option<u64>)> {
    if c.protocol == "dashscope-asr" {
        if c.live_rate().is_none() {
            return Err(Failure::Invalid);
        }
    } else if c.protocol == "qwen-asr-realtime" {
        if !matches!(rate, 8000 | 16000) {
            return Err(Failure::Invalid);
        }
    } else if c.protocol != "soniox-realtime" && Some(rate) != c.rate {
        return Err(Failure::Invalid);
    }
    let mut wire = timeout(Duration::from_secs(15), connect(c))
        .await
        .map_err(|_| Failure::Transport)??;
    if matches!(
        c.protocol.as_str(),
        "soniox-realtime" | "elevenlabs-realtime" | "volcengine-asr"
    ) {
        return file_only::transcribe(&mut wire, c, pcm, rate, started).await;
    }
    let (source, frames) = mpsc::channel(8);
    let (sink, mut events) = mpsc::channel(8);
    let send = async {
        for piece in pcm.chunks(rate as usize / 5) {
            if source
                .send(SpeechFrame::Pcm(piece.to_owned()))
                .await
                .is_err()
            {
                return;
            }
        }
        let _ = source.send(SpeechFrame::Finish).await;
    };
    let receive = async {
        let mut sentences = vec![];
        let mut first = None;
        while let Some(event) = events.recv().await {
            if let SpeechEvent::Caption(delta) = event {
                if !delta.text.is_empty() {
                    first.get_or_insert_with(|| elapsed(started));
                }
                if delta.complete {
                    sentences.push(delta);
                }
            }
        }
        sentences.sort_by_key(|s| s.start_ms);
        let text = sentences.into_iter().map(|s| s.text).collect::<String>();
        (text, first)
    };
    let (res, _, out) = tokio::join!(
        exchange(&mut wire, c, SpeechMode::Short, rate, frames, sink),
        send,
        receive
    );
    res?;
    Ok(out)
}

pub(super) async fn stream(
    c: &Speech,
    mode: SpeechMode,
    frames: mpsc::Receiver<SpeechFrame>,
    events: mpsc::Sender<SpeechEvent>,
) -> Result<()> {
    let mut wire = timeout(Duration::from_secs(15), connect(c))
        .await
        .map_err(|_| Failure::Transport)??;
    exchange(
        &mut wire,
        c,
        mode,
        c.short_rate().ok_or(Failure::Invalid)?,
        frames,
        events,
    )
    .await
}
fn openai(c: &Speech) -> Value {
    let o = &c.options;
    let mut config = json!({"model":c.model});
    if !o.prompt.is_empty() && c.model != "gpt-realtime-whisper" {
        config["prompt"] = json!(o.prompt);
    }
    if !o.delay.is_empty() && c.live_rate().is_some() {
        config["delay"] = json!(o.delay);
    }
    if c.model == "gpt-live-transcribe" {
        if let Some(lang) = o.hint() {
            config["languages"] = json!([lang]);
        }
        if !o.hotwords.is_empty() {
            config["keywords"] = json!(o.hotwords);
        }
    } else if let Some(lang) = o.hint() {
        config["language"] = json!(lang);
    }
    json!({"type":"session.update","session":{"type":"transcription","audio":{"input":{
        "format":{"type":"audio/pcm","rate":24000},"transcription":config,"turn_detection":null
    }}}})
}
async fn exchange<S: AsyncRead + AsyncWrite + Unpin>(
    wire: &mut Wire<S>,
    c: &Speech,
    mode: SpeechMode,
    rate: u32,
    mut frames: mpsc::Receiver<SpeechFrame>,
    events: mpsc::Sender<SpeechEvent>,
) -> Result<()> {
    let open = c.protocol == "openai-realtime";
    let dash = c.protocol == "dashscope-asr";
    let task = id();
    let command = if open {
        openai(c)
    } else {
        ali::config(c, rate, mode, &task)
    };
    timeout(Duration::from_secs(15), async {
        wire.send(event(command)).await?;
        loop {
            let v = wire.json().await?;
            if !dash && v["type"] == "session.created" {
                continue;
            }
            if dash && v["header"]["task_id"] == task && v["header"]["event"] == "task-started"
                || !dash && v["type"] == "session.updated"
            {
                break Ok(());
            }
            return Err(Failure::Malformed);
        }
    })
    .await
    .map_err(|_| Failure::Interrupted)??;
    events
        .send(SpeechEvent::Ready)
        .await
        .map_err(|_| Failure::Interrupted)?;
    let mut turns = Turns::new(mode);
    let mut captions = ali::Captions::default();
    let mut bytes = 0u64;
    let mut end = None;
    loop {
        let wait = turns.deadline().or(end);
        if open && end.is_some() && turns.deadline().is_none() {
            return Ok(());
        }
        let left = wait.map_or(Duration::from_secs(600), |at| {
            at.saturating_duration_since(Instant::now())
        });
        if left.is_zero() {
            return Err(Failure::Interrupted);
        }
        tokio::select! {
            _=events.closed()=>return Err(Failure::Interrupted),
            _=tokio::time::sleep(left)=>return Err(Failure::Interrupted),
            frame=frames.recv(),if end.is_none()=>{
                let frame=frame.ok_or(Failure::Interrupted)?;
                if let SpeechFrame::Pcm(data)=&frame{
                    if data.is_empty() || data.len()>32768 || !data.len().is_multiple_of(2){return Err(Failure::Invalid)}
                    bytes+=data.len() as u64;
                    if bytes>480*rate as u64*2{return Err(Failure::Limit)}
                }else if matches!(frame,SpeechFrame::Finish){
                    end=Some(Instant::now()+Duration::from_secs(30));
                }
                if open{
                    for output in turns.push(frame)?{wire.send(event(output)).await?}
                }else{
                    for output in ali::encode(frame,dash,mode,&task)?{wire.send(output).await?}
                }
            }
            packet=wire.json()=>{
                let packet=packet?;
                let deltas=if open{turns.receive(&packet)?}else{
                    let done=if dash{
                        if packet["header"]["task_id"]!=task{return Err(Failure::Malformed)}
                        packet["header"]["event"]=="task-finished"
                    }else{packet["type"]=="session.finished"};
                    if done{
                        if end.is_none(){return Err(Failure::Malformed)}
                        return captions.finish()
                    }
                    captions.consume(&packet,dash,bytes*500/rate as u64)?.into_iter().collect()
                };
                for delta in deltas{events.send(SpeechEvent::Caption(delta)).await.map_err(|_|Failure::Interrupted)?;}
            }
        }
    }
}
pub(super) async fn probe(c: &Speech) -> Result<()> {
    if !matches!(c.protocol.as_str(), "dashscope-asr" | "qwen-asr-realtime") {
        return Err(Failure::Invalid);
    }
    timeout(Duration::from_secs(15), async {
        let mut wire = connect(c).await?;
        handshake(&mut wire, c).await
    })
    .await
    .map_err(|_| Failure::Interrupted)?
}
async fn handshake<S: AsyncRead + AsyncWrite + Unpin>(
    wire: &mut Wire<S>,
    c: &Speech,
) -> Result<()> {
    let dash = c.protocol == "dashscope-asr";
    let task = id();
    wire.send(event(ali::config(c, 16000, SpeechMode::Short, &task)))
        .await?;
    let mut started = false;
    for _ in 0..64 {
        let v = wire.json().await?;
        if dash && v["header"]["task_id"] != task {
            return Err(Failure::Malformed);
        }
        let action = if dash {
            &v["header"]["event"]
        } else {
            &v["type"]
        };
        if action
            == if dash {
                "task-started"
            } else {
                "session.updated"
            }
        {
            if started {
                return Err(Failure::Malformed);
            }
            started = true;
            // Do not commit any audio for a no-audio test.
            for message in ali::encode(SpeechFrame::Finish, dash, SpeechMode::Note, &task)? {
                wire.send(message).await?;
            }
        } else if action
            == if dash {
                "task-finished"
            } else {
                "session.finished"
            }
        {
            return if started {
                Ok(())
            } else {
                Err(Failure::Malformed)
            };
        }
    }
    Err(Failure::Malformed)
}

#[cfg(test)]
mod tests;
