use super::*;
use futures_util::{SinkExt, StreamExt};
use tokio::{
    net::{TcpListener, TcpStream},
    time::timeout,
};
use tokio_tungstenite::{
    WebSocketStream, client_async,
    tungstenite::{Message, client::IntoClientRequest},
};

type Client = WebSocketStream<TcpStream>;

async fn serve(service: &Router) -> (SocketAddr, tokio::task::JoinHandle<()>) {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let running = service.clone();
    let server = tokio::spawn(async move {
        axum::serve(
            listener,
            running.into_make_service_with_connect_info::<SocketAddr>(),
        )
        .await
        .unwrap();
    });
    (addr, server)
}

async fn connect(addr: SocketAddr, path: &str) -> Client {
    let request = format!("ws://{addr}/api/v2{path}");
    let socket = TcpStream::connect(addr).await.unwrap();
    client_async(request, socket).await.unwrap().0
}
async fn send(client: &mut Client, json: Value) {
    client
        .send(Message::Text(json.to_string().into()))
        .await
        .unwrap();
}
async fn read(client: &mut Client, kind: &str) -> Value {
    let next = timeout(Duration::from_secs(8), client.next())
        .await
        .unwrap()
        .unwrap()
        .unwrap();
    let data = next.to_text().unwrap();
    assert!(!data.contains("never-export"));
    let value: Value = serde_json::from_str(data).unwrap();
    assert_eq!(value["type"], kind, "{}", value["code"]);
    value
}
async fn audio(client: &mut Client) {
    client
        .send(Message::Binary(vec![1; 3200].into()))
        .await
        .unwrap();
}
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
#[ignore = "uses the isolated .81 conversations database and an offline speech fixture"]
async fn audio_contract() {
    isolated(contract).await
}
fn command(rate: u32) -> Value {
    use base64::{Engine as _, engine::general_purpose::STANDARD};
    let size = rate / 5;
    let mut wav = Vec::new();
    wav.extend(b"RIFF");
    wav.extend((36 + size).to_le_bytes());
    wav.extend(b"WAVEfmt ");
    wav.extend([16, 0, 0, 0, 1, 0, 1, 0]);
    wav.extend(rate.to_le_bytes());
    wav.extend((rate * 2).to_le_bytes());
    wav.extend([2, 0, 16, 0]);
    wav.extend(b"data");
    wav.extend(size.to_le_bytes());
    wav.resize((44 + size) as usize, 0);
    json!({"audio":STANDARD.encode(wav),"source":"personal","connection_id":"live"})
}
async fn contract(app: Application) {
    let db = &app.0.pool;
    let service = app.routes();
    let a = user(db, &service, 71).await;
    let b = user(db, &service, 72).await;
    let cfg = json!({"transcription":"live","cleanup":"clean","connections":[
        {"id":"live","base_url":"wss://synthetic.example.test","protocol":"dashscope-asr","name":"mic","kind":"transcription","model":"synthetic-asr","api_key":"never-export"},
        {"id":"file","base_url":"https://synthetic.example.test/v1","name":"wav","kind":"transcription","model":"synthetic-asr"},
        {"id":"stopped","base_url":"wss://synthetic.example.test","protocol":"qwen-asr-realtime","name":"mic 2","kind":"transcription","model":"synthetic-asr","speech":{"disabled":true}},
        {"id":"clean","base_url":"https://synthetic.example.test","name":"text","kind":"chat","model":"synthetic"}
    ]});
    api(&service, &a, "POST", "/ai/settings", cfg, 200).await;
    let list = api(
        &service,
        &a,
        "GET",
        "/notes/live-connections",
        Value::Null,
        200,
    )
    .await;
    assert_eq!(list.as_array().unwrap().len(), 1);
    assert_eq!(list[0]["default"], true);
    assert_eq!(list[0]["sample_rate"], 16000);
    assert_eq!(list[0]["id"], "live");
    assert_eq!(
        api(
            &service,
            &b,
            "GET",
            "/notes/live-connections",
            Value::Null,
            200
        )
        .await,
        json!([])
    );
    let path = "/ai/navigation/transcribe";
    let words = api(&service, &a, "POST", path, command(16000), 200).await;
    assert_eq!(words["text"], "你好");
    assert!(!words.to_string().contains("synthetic"));
    api(&service, &a, "POST", path, command(24000), 400).await;
    api(&service, &b, "POST", path, command(16000), 503).await;
    let input = json!({"audio":"Zml4dHVyZQ==","filename":"sample.wav","cleanup":true});
    let result = api(&service, &a, "POST", "/ai/transcribe", input.clone(), 200).await;
    assert_eq!(result["original"], "你好");
    assert_eq!(result["text"], "你好。");
    api(&service, &b, "POST", "/ai/transcribe", input, 400).await;
    api(
        &service,
        &a,
        "POST",
        "/ai/cleanup",
        json!({"expected_id":"another","text":"正文"}),
        409,
    )
    .await;
    let cleanup = api(
        &service,
        &a,
        "POST",
        "/ai/cleanup",
        json!({"expected_id":"clean","text":"正文"}),
        200,
    )
    .await;
    assert_eq!(cleanup["text"], "正文。");
    let note = api(
        &service,
        &a,
        "POST",
        "/notes",
        json!({"title":"voice","content":"start"}),
        201,
    )
    .await;
    let id = note["id"].as_i64().unwrap();
    let (addr, server) = serve(&service).await;
    for (path, origin) in [
        ("/notes/live", "https://evil.example"),
        ("/notes/live?token=forbidden", "http://127.0.0.1:13789"),
    ] {
        let mut req = format!("ws://{addr}/api/v2{path}")
            .into_client_request()
            .unwrap();
        req.headers_mut().insert("origin", origin.parse().unwrap());
        assert!(
            client_async(req, TcpStream::connect(addr).await.unwrap())
                .await
                .is_err()
        );
    }
    let initial = |auth: &str| json!({"action":"start","token":&auth[7..],"connection_id":"live","note_id":id,"recording_id":Uuid::new_v4().to_string(),"timezone":"Asia/Shanghai","append_to_article":true});
    let mut other = connect(addr, "/notes/live").await;
    send(&mut other, initial(&b)).await;
    assert_eq!(read(&mut other, "error").await["code"], "note_unavailable");

    let mut client = connect(addr, "/notes/live").await;
    send(&mut client, initial(&a)).await;
    assert_eq!(read(&mut client, "ready").await["sample_rate"], 16000);
    let mut duplicate = connect(addr, "/notes/live").await;
    send(&mut duplicate, initial(&a)).await;
    assert_eq!(
        read(&mut duplicate, "error").await["code"],
        "already_recording"
    );
    send(
        &mut client,
        json!({"action":"capture_started","recording_started_at":"2026-03-01T10:00:00+08:00"}),
    )
    .await;
    audio(&mut client).await;
    let partial = read(&mut client, "partial").await;
    send(&mut client, json!({"action":"stop"})).await;
    let segment = read(&mut client, "segment").await;
    assert_eq!(segment["id"], partial["id"]);
    assert_eq!(segment["segment"]["text"], "语音转写");
    assert_eq!(segment["segment"]["article_appended"], true);
    assert_eq!(segment["segment"]["end_ms"], 90);
    assert_eq!(segment["stats"]["segment_count"], 1);
    let done = read(&mut client, "done").await;
    assert_eq!(done["diagnostics"]["saved_segments"], 1);
    assert_eq!(done["diagnostics"]["received_bytes"], 3200);
    assert!(!done.to_string().contains("语音"));

    let mut assistant = connect(addr, "/ai/speech/live").await;
    send(&mut assistant, json!({"action":"start","token":&a[7..]})).await;
    assert_eq!(read(&mut assistant, "ready").await["max_seconds"], 180);
    audio(&mut assistant).await;
    assert_eq!(read(&mut assistant, "transcript").await["final"], false);
    send(&mut assistant, json!({"action":"stop"})).await;
    assert_eq!(read(&mut assistant, "transcript").await["final"], true);
    assert_eq!(read(&mut assistant, "done").await["text"], "语音转写");

    let mut client = connect(addr, "/notes/live").await;
    send(&mut client, initial(&a)).await;
    assert_eq!(read(&mut client, "ready").await["offset_ms"], 90);
    client.send(Message::Binary(vec![1].into())).await.unwrap();
    assert_eq!(read(&mut client, "error").await["code"], "invalid_audio");

    let mut client = connect(addr, "/notes/live").await;
    send(&mut client, initial(&a)).await;
    read(&mut client, "ready").await;
    audio(&mut client).await;
    read(&mut client, "partial").await;
    sqlx::query("DELETE FROM sessions WHERE user_id=71")
        .execute(db)
        .await
        .unwrap();
    send(&mut client, json!({"action":"stop"})).await;
    assert_eq!(read(&mut client, "error").await["code"], "authentication");
    let count: i64 =
        sqlx::query_scalar("SELECT COUNT(*) FROM aster_note_segments WHERE note_id=$1")
            .bind(id)
            .fetch_one(db)
            .await
            .unwrap();
    assert_eq!(count, 1);
    server.abort();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
#[ignore = "uses the isolated .81 conversations database and synthetic operator 72"]
async fn audio_sharing() {
    assert_eq!(std::env::var("ASTERING_SUPERADMIN_IDS").unwrap(), "72");
    isolated(sharing).await
}
async fn sharing(app: Application) {
    let db = &app.0.pool;
    let service = app.routes();
    let a = user(db, &service, 71).await;
    let b = user(db, &service, 72).await;
    let mut cfg = json!({"connections":[
        {"id":"live","base_url":"wss://{workspace_id}.example.test","speech":{"workspace_id":"owner-only","hotwords":["owner-term"]},
        "protocol":"dashscope-asr","name":"mic","kind":"transcription","model":"synthetic-asr","api_key":"never-export"}
    ]});
    let settings = api(&service, &b, "POST", "/ai/settings", cfg.clone(), 200).await;
    let version = &settings["share_controls"][0]["version"];
    assert!(version.is_string());
    let grant = json!({"connection_id":"live","version":version,"recipients":[{"id":71,"username":"synthetic-71"}],"days":0,"allow_automations":false});
    api(&service, &b, "POST", "/ai/connection-shares", grant, 201).await;
    let shared = api(&service, &a, "GET", "/ai/settings", Value::Null, 200).await;
    assert_eq!(shared["shared_connections"][0]["notes_live"], true);
    assert_eq!(shared["shared_connections"][0]["short_live"], true);
    let list = api(
        &service,
        &a,
        "GET",
        "/notes/live-connections",
        Value::Null,
        200,
    )
    .await;
    assert_eq!(list.as_array().unwrap().len(), 1);
    let id = list[0]["id"].as_str().unwrap();
    let key = id.strip_prefix("shared-").unwrap();
    assert_eq!(list[0]["endpoint"], format!("shared:{key}"));
    assert_eq!(list[0]["shared_by"], "synthetic-72");
    assert!(!list.to_string().contains("owner-"));
    let input =
        json!({"connection_id":id,"audio":"Zml4dHVyZQ==","filename":"sample.wav","cleanup":false});
    let result = api(&service, &a, "POST", "/ai/transcribe", input.clone(), 200).await;
    assert_eq!(result["endpoint"], format!("shared:{key}"));
    assert!(!result.to_string().contains("owner-"));
    let mut headers = axum::http::HeaderMap::new();
    headers.insert(header::AUTHORIZATION, a.parse().unwrap());
    let actor = Actor(app.0.auth.authenticate(&headers).await.unwrap());
    let model = super::super::audio::session(&app, &actor)
        .speech(id)
        .await
        .unwrap();
    model.authorize().await.unwrap();
    let (addr, server) = serve(&service).await;
    let mut client = connect(addr, "/ai/speech/live").await;
    send(
        &mut client,
        json!({"action":"start","token":&a[7..],"connection_id":id}),
    )
    .await;
    let ready = read(&mut client, "ready").await;
    assert_eq!(ready["endpoint"], format!("shared:{key}"));
    assert!(!ready.to_string().contains("owner-"));
    audio(&mut client).await;
    assert_eq!(read(&mut client, "transcript").await["final"], false);
    cfg["connections"][0]["name"] = "mic renamed".into();
    api(&service, &b, "POST", "/ai/settings", cfg, 200).await;
    // A rename keeps the grant and must not interrupt an ongoing stream.
    model.authorize().await.unwrap();
    sqlx::query("DELETE FROM ai_connection_shares WHERE id=$1")
        .bind(key)
        .execute(db)
        .await
        .unwrap();
    assert!(model.authorize().await.is_err());
    send(&mut client, json!({"action":"stop"})).await;
    let failure = read(&mut client, "error").await;
    assert_eq!(failure["code"], "authentication");
    assert!(!failure.to_string().contains("语音"));
    server.abort();
    api(&service, &a, "POST", "/ai/transcribe", input, 400).await;
    assert_eq!(
        api(
            &service,
            &a,
            "GET",
            "/notes/live-connections",
            Value::Null,
            200
        )
        .await,
        json!([])
    );
}
