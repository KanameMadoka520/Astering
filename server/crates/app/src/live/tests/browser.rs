//! Browser integration runs only on the synthetic schema. The port is the
//! origin wired into the synthetic app to exercise an actual WebSocket.
use super::*;
use std::path::PathBuf;
pub(crate) async fn run_page(
    routes: Router,
    script: &str,
    width: u32,
    pass: &str,
    fields: &[(&str, String)],
) {
    static LISTENER: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
    let _guard = LISTENER.lock().await;
    let root = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("../../..")
        .canonicalize()
        .unwrap();
    let web = PathBuf::from(std::env::var_os("A3_WEB").unwrap())
        .canonicalize()
        .unwrap();
    assert!(web.join("index.html").is_file());
    let router = crate::resources::attach(routes, &web, None);
    let listener = tokio::net::TcpListener::bind("127.0.0.1:13789")
        .await
        .unwrap();
    let server = tokio::spawn(async move {
        axum::serve(
            listener,
            router.into_make_service_with_connect_info::<std::net::SocketAddr>(),
        )
        .await
        .unwrap();
    });
    let mut cmd = std::process::Command::new("timeout");
    cmd.current_dir(root.join("web"))
        .args(["-k", "5", "90", "node", script]);
    cmd.env_clear();
    for name in [
        "HOME",
        "PATH",
        "BROWSER_PATH",
        "WALK_OUTPUT",
        "LANG",
        "PLAYWRIGHT_BROWSERS_PATH",
    ] {
        if let Some(value) = std::env::var_os(name) {
            cmd.env(name, value);
        }
    }
    cmd.env("PROFILE_WIDTH", width.to_string())
        .env("PASS", pass);
    for (key, value) in fields {
        cmd.env(key, value);
    }
    let result = tokio::task::spawn_blocking(move || cmd.status()).await;
    server.abort();
    let _ = server.await;
    assert!(result.unwrap().unwrap().success());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
#[ignore = "isolated conversations DB, web build and Chromium with fake microphone"]
async fn notes_browser_journey() {
    isolated(check).await
}

async fn check(app: Application) {
    install_domains(&app).await;
    let service = app.routes();
    let db = &app.0.pool;
    let token = user(db, &service, 71).await;
    let pass = Uuid::new_v4().simple().to_string();
    sqlx::query("UPDATE users SET password=$1,language='zh-CN' WHERE id=71")
        .bind(bcrypt::hash(&pass, 4).unwrap())
        .execute(db)
        .await
        .unwrap();
    let settings = json!({"transcription":"live","assistant":"only","connections":[
        {"id":"live","name":"海岸站 · 测试录音","base_url":"wss://synthetic.example.test","protocol":"dashscope-asr","kind":"transcription","model":"synthetic-asr","api_key":"never-export"},
        {"id":"only","kind":"chat","name":"阿罗娜 · 本地验收","model":"synthetic","base_url":"https://synthetic.example.test/v1","context_window":8192,"max_output_tokens":2048}
    ]});
    api(&service, &token, "POST", "/ai/settings", settings, 200).await;
    for width in [1366, 390, 320] {
        let article = "## 交接清单\n\n巡查完东岸，再到码头集合。";
        let note = api(
            &service,
            &token,
            "POST",
            "/notes",
            json!({"title":"海岸观测 · 夜班交接","content":article}),
            201,
        )
        .await;
        let key = note["id"].as_i64().unwrap();
        run_page(
            service.clone(),
            "tests/notes-live.mjs",
            width,
            &pass,
            &[("NOTE", key.to_string())],
        )
        .await;
        let stored = api(
            &service,
            &token,
            "GET",
            &format!("/notes/{key}"),
            Value::Null,
            200,
        )
        .await;
        assert_eq!(stored["segment_count"], 1);
        let text = stored["content"].as_str().unwrap();
        assert!(text.starts_with(article));
        assert_eq!(text.matches("整理结果").count(), 1);
        let segments = api(
            &service,
            &token,
            "GET",
            &format!("/notes/{key}/segments"),
            Value::Null,
            200,
        )
        .await;
        assert_eq!(segments["items"][0]["text"], "语音转写");
    }
}
