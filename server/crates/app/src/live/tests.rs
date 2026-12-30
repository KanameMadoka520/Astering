use astering_conversations::{TextModel, TextReply};
pub(super) async fn fixture_reply(
    model: &TextModel,
    system: &str,
    prompt: String,
) -> astering_conversations::Result<TextReply> {
    assert_eq!(model.model(), "synthetic");
    assert!(prompt.starts_with("<SOURCE>") && !system.is_empty());
    let ms = if prompt.contains("synthetic slow checkpoint") {
        3600
    } else {
        100
    };
    tokio::time::sleep(std::time::Duration::from_millis(ms)).await;
    Ok(TextReply {
        text: "整理结果".into(),
        model: "synthetic".into(),
        input: 10,
        output: 4,
        partial: false,
    })
}

use super::*;
use astering_identity::IdentityConfig;
use axum::{
    body::{Body, to_bytes},
    extract::ConnectInfo,
    http::{Request, header},
};
use sqlx::{
    PgPool,
    postgres::{PgConnectOptions, PgPoolOptions},
};
use std::{env, net::SocketAddr, time::Duration};
use tower::ServiceExt;
use uuid::Uuid;

pub(crate) async fn isolated<F: std::future::Future<Output = ()> + Send + 'static>(
    run: impl FnOnce(Application) -> F + Send + 'static,
) {
    let options: PgConnectOptions = env::var("ASTERING_TEST_PG").unwrap().parse().unwrap();
    assert_eq!(options.get_database(), Some("conversations"));
    assert_eq!(options.get_host(), env::var("LAB_PG").unwrap());
    let schema = format!("live_{}", Uuid::new_v4().simple());
    let options = options.options([("search_path", schema.clone())]);
    let db = PgPoolOptions::new()
        .max_connections(2)
        .connect_with(options.clone())
        .await
        .unwrap();
    let test_schema = schema.clone();
    sqlx::QueryBuilder::<sqlx::Postgres>::new("CREATE SCHEMA ")
        .push(&schema)
        .build()
        .execute(&db)
        .await
        .unwrap();
    let checked = tokio::spawn(async move {
        let dir = tempfile::tempdir().unwrap();
        let secret = Uuid::new_v4().simple().to_string();
        let url = "http://127.0.0.1:13789/";
        let app = Application::connect(crate::Config {
            address: "127.0.0.1:13789".parse().unwrap(),
            auth: IdentityConfig::new(secret.clone(), url).unwrap(),
            secret,
            public_url: url.into(),
            database: options,
            connections: 6,
            files: dir.path().to_owned(),
            page_max: 50,
            web_root: None,
            openid_images: None,
        })
        .await
        .unwrap();
        for table in [
            "users",
            "sessions",
            "totp",
            "aster_account_devices",
            "aster_remembered_accounts",
            "ai_connection_shares",
            "aster_notes",
            "aster_note_segments",
            "aster_note_organizations",
            "astering_note_members",
            "astering_note_activity",
        ] {
            sqlx::QueryBuilder::<sqlx::Postgres>::new("CREATE TABLE ")
                .push(table)
                .push(" (LIKE public.")
                .push(table)
                .push(" INCLUDING ALL)")
                .build()
                .execute(&app.0.pool)
                .await
                .unwrap();
            if !matches!(
                table,
                "sessions" | "aster_account_devices" | "ai_connection_shares" | "astering_note_members"
            ) {
                let suffix = if table == "astering_note_activity" { "_id_seq" } else { "_seq" };
                sqlx::QueryBuilder::<sqlx::Postgres>::new("CREATE SEQUENCE ")
                    .push(table)
                    .push(suffix)
                    .push(" OWNED BY ")
                    .push(table)
                    .push(".id")
                    .build()
                    .execute(&app.0.pool)
                    .await
                    .unwrap();
                sqlx::QueryBuilder::<sqlx::Postgres>::new("ALTER TABLE ")
                    .push(table)
                    .push(" ALTER COLUMN id SET DEFAULT nextval('")
                    .push(table)
                    .push(suffix)
                    .push("')")
                    .build()
                    .execute(&app.0.pool)
                    .await
                    .unwrap();
            }
        }
        let role: String = sqlx::query_scalar(
            "SELECT pg_get_functiondef('public.astering_note_role(bigint,bigint,bigint)'::regprocedure)",
        )
        .fetch_one(&app.0.pool)
        .await
        .unwrap();
        // The DDL is the installed fixture definition and the namespace is a UUID.
        sqlx::raw_sql(sqlx::AssertSqlSafe(
            role.replace("public.", &format!("{test_schema}.")),
        ))
            .execute(&app.0.pool)
            .await
            .unwrap();
        run(app.clone()).await;
        app.close().await;
    })
    .await;
    sqlx::QueryBuilder::<sqlx::Postgres>::new("DROP SCHEMA ")
        .push(&schema)
        .push(" CASCADE")
        .build()
        .execute(&db)
        .await
        .unwrap();
    db.close().await;
    checked.unwrap()
}
pub(crate) async fn api(
    app: &Router,
    auth: &str,
    method: &str,
    path: &str,
    data: Value,
    status: u16,
) -> Value {
    with_header(app, auth, method, path, data, status, None).await
}
async fn with_header(
    app: &Router,
    auth: &str,
    method: &str,
    path: &str,
    data: Value,
    status: u16,
    extra: Option<(&str, &str)>,
) -> Value {
    let request = Request::builder();
    let request = if let Some((key, value)) = extra {
        request.header(key, value)
    } else {
        request
    };
    let request = request
        .method(method)
        .uri(format!("/api/v2{path}"))
        .extension(ConnectInfo(
            "127.0.0.1:13789".parse::<SocketAddr>().unwrap(),
        ))
        .header("content-type", "application/json")
        .header("authorization", auth);
    let response = app
        .clone()
        .oneshot(
            request
                .body(if data.is_null() {
                    Body::empty()
                } else {
                    Body::from(data.to_string())
                })
                .unwrap(),
        )
        .await
        .unwrap();
    let (parts, body) = response.into_parts();
    assert!(
        parts.headers[header::CACHE_CONTROL]
            .to_str()
            .unwrap()
            .contains("no-store")
    );
    let bytes = to_bytes(body, 1024 * 1024).await.unwrap();
    let raw = String::from_utf8_lossy(&bytes);
    assert!(!raw.contains("never-export"));
    assert_eq!(parts.status.as_u16(), status, "{method} {path}, {raw}");
    if bytes.is_empty() {
        Value::Null
    } else {
        serde_json::from_slice(&bytes).unwrap()
    }
}

pub(crate) async fn user(db: &PgPool, app: &Router, id: i64) -> String {
    let name = format!("synthetic-{id}");
    let secret = Uuid::new_v4().simple().to_string();
    sqlx::query(
        "INSERT INTO users (id,username,email,issuer,password,is_admin,created,updated)
         VALUES ($1,$2,$3,'local',$4,$5,now(),now())",
    )
    .bind(id)
    .bind(&name)
    .bind(format!("{name}@example.test"))
    .bind(bcrypt::hash(&secret, 4).unwrap())
    .bind(id == 72)
    .execute(db)
    .await
    .unwrap();
    let data = api(
        app,
        "",
        "POST",
        "/login",
        json!({"username":name,"password":secret}),
        200,
    )
    .await;
    format!("Bearer {}", data["token"].as_str().unwrap())
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
#[ignore = "uses the isolated .81 conversations database and an offline model fixture"]
async fn organization_contract() {
    isolated(contract).await
}

async fn wait(app: &Router, auth: &str, path: &str, kind: &str) -> Value {
    for _ in 0..120 {
        tokio::time::sleep(Duration::from_millis(45)).await;
        let result = api(app, auth, "GET", path, Value::Null, 200).await;
        let job = &result["job"];
        assert!(
            job["work"].is_null()
                && job["source_article"].is_null()
                && job["session_id"].is_null()
                && job["owner_id"].is_null()
        );
        if kind == "progress" && job["completed_steps"].as_i64().unwrap_or_default() > 0
            || job["status"] == kind
        {
            return job.clone();
        }
        if job["status"] == "failed" {
            panic!("job failed {:?}", job["error"])
        }
    }
    panic!("worker timeout")
}

async fn contract(app: Application) {
    let db = &app.0.pool;
    let service = app.routes();
    let a = user(db, &service, 71).await;
    let b = user(db, &service, 72).await;
    let article = "记录 data 🐟".repeat(900);
    let cfg = json!({"assistant":"only","connections":[{"id":"only","base_url":"https://synthetic.example.test/v1","kind":"chat","name":"test","model":"synthetic","context_window":8192,"max_output_tokens":2048}]});
    api(&service, &a, "POST", "/ai/settings", cfg.clone(), 200).await;
    api(&service, &b, "POST", "/ai/settings", cfg, 200).await;
    // A second router has an independent registry. Give the first worker
    // a slow request, simulate a 45s-old checkpoint and wait for its real
    // polling loop to refresh that checkpoint before the reply arrives.
    let peer = app.routes();
    let slow = api(
        &service,
        &a,
        "POST",
        "/notes",
        json!({"title":"slow","content":"synthetic slow checkpoint"}),
        201,
    )
    .await;
    let slow_id = slow["id"].as_i64().unwrap();
    let status_path = format!("/notes/{slow_id}/organization");
    api(
        &service,
        &a,
        "POST",
        &status_path,
        json!({"source":"article","connection_id":"only"}),
        201,
    )
    .await;
    wait(&service, &a, &status_path, "running").await;
    sqlx::query("UPDATE aster_note_organizations SET updated=(clock_timestamp() AT TIME ZONE 'UTC')-interval '45 seconds' WHERE note_id=$1")
        .bind(slow_id).execute(db).await.unwrap();
    let observed = api(&peer, &a, "GET", &status_path, Value::Null, 200).await;
    assert_eq!(observed["job"]["status"], "running");
    assert!(observed["step"].is_null());
    tokio::time::sleep(Duration::from_millis(2400)).await;
    let renewed = api(&peer, &a, "GET", &status_path, Value::Null, 200).await;
    assert_eq!(renewed["job"]["status"], "running");
    assert_ne!(observed["job"]["updated"], renewed["job"]["updated"]);
    assert_eq!(
        wait(&peer, &a, &status_path, "completed").await["result"],
        "整理结果"
    );
    let note = api(
        &service,
        &a,
        "POST",
        "/notes",
        json!({"title":"n","content":article}),
        201,
    )
    .await;
    let key = note["id"].as_i64().unwrap();
    let path = format!("/notes/{key}");
    let org = format!("{path}/organization");
    let source = json!({"source":"article","connection_id":"only"});
    api(&service, &b, "GET", &org, Value::Null, 404).await;
    api(&service, &b, "POST", &org, source.clone(), 404).await;
    api(&service, &a, "POST", &org, json!({}), 422).await;
    assert!(api(&service, &a, "GET", &org, Value::Null, 200).await["job"].is_null());
    let queued = api(&service, &a, "POST", &org, source.clone(), 201).await;
    assert_eq!(queued["job"]["status"], "queued");
    let job = queued["job"]["id"].as_i64().unwrap();
    let control = format!("{org}/{job}/control");
    let apply = format!("{org}/{job}/apply");
    api(&service, &a, "POST", &org, source.clone(), 409).await;
    api(
        &service,
        &a,
        "POST",
        &control,
        json!({"action":"discard"}),
        409,
    )
    .await;
    let progress = wait(&service, &a, &org, "progress").await;
    assert!(progress["processed_bytes"].as_i64().unwrap() > 0);
    api(
        &service,
        &b,
        "POST",
        &control,
        json!({"action":"cancel"}),
        404,
    )
    .await;
    let status = api(
        &service,
        &a,
        "POST",
        &control,
        json!({"action":"cancel"}),
        201,
    )
    .await;
    assert_eq!(status["job"]["status"], "cancelled");
    tokio::time::sleep(Duration::from_millis(170)).await;
    let retry = api(
        &service,
        &a,
        "POST",
        &control,
        json!({"action":"retry"}),
        201,
    )
    .await;
    assert_eq!(retry["job"]["attempt"], 2);
    assert_eq!(
        retry["job"]["processed_bytes"],
        status["job"]["processed_bytes"]
    );
    api(
        &service,
        &a,
        "PUT",
        &path,
        json!({"title":"n","content":"new","expected_revision":1}),
        200,
    )
    .await;
    let done = wait(&service, &a, &org, "completed").await;
    assert_eq!(done["result"], "整理结果");
    assert_eq!(done["source_bytes"], article.len());
    assert_eq!(done["processed_bytes"], article.len());
    assert_eq!(done["storage_bytes"], "整理结果".len());
    assert!(done["completed_steps"].as_i64().unwrap() > 3 && done["level"].as_i64().unwrap() >= 2);
    assert_eq!(
        api(&service, &a, "GET", &path, Value::Null, 200).await["content"],
        "new"
    );
    api(
        &service,
        &a,
        "POST",
        &apply,
        json!({"mode":"replace","expected_revision":1}),
        409,
    )
    .await;
    api(
        &service,
        &b,
        "POST",
        &apply,
        json!({"mode":"replace","expected_revision":2}),
        404,
    )
    .await;
    let merged = api(
        &service,
        &a,
        "POST",
        &apply,
        json!({"mode":"append","expected_revision":2}),
        201,
    )
    .await;
    assert_eq!(merged["content"], "new\n\n整理结果");
    let replaced = api(
        &service,
        &a,
        "POST",
        &apply,
        json!({"mode":"replace","expected_revision":3}),
        201,
    )
    .await;
    assert_eq!(replaced["content"], "整理结果");
    api(
        &service,
        &a,
        "POST",
        &control,
        json!({"action":"discard"}),
        201,
    )
    .await;
    assert!(api(&service, &a, "GET", &org, Value::Null, 200).await["job"].is_null());
    let sentences = format!("{path}/segments");
    let input = |text: &str| json!({"client_id":Uuid::new_v4().to_string(),"start_ms":0,"end_ms":3500,"text":text});
    let prior = api(&service, &a, "POST", &sentences, input(&article), 201).await;
    let run = api(&service, &a, "POST", &org, json!({}), 201).await;
    assert_eq!(run["job"]["source_end_id"], prior["id"]);
    api(&service, &a, "POST", &sentences, input("later"), 201).await;
    let done = wait(&service, &a, &org, "completed").await;
    assert_eq!(done["source_bytes"], article.len());
    assert_eq!(done["processed_bytes"], article.len());
    sqlx::query("UPDATE aster_note_organizations SET status='running',
                       updated=(clock_timestamp() AT TIME ZONE 'UTC')-interval '2 minutes' WHERE note_id=$1")
        .bind(key)
        .execute(db)
        .await
        .unwrap();
    let stale = api(&service, &a, "GET", &org, Value::Null, 200).await;
    assert_eq!(stale["job"]["status"], "interrupted");
    let next = api(&service, &a, "POST", &org, json!({}), 201).await;
    assert_eq!(next["job"]["status"], "queued");
    sqlx::query("DELETE FROM sessions WHERE user_id=71")
        .execute(db)
        .await
        .unwrap();
    tokio::time::sleep(Duration::from_millis(380)).await;
    let final_status = sqlx::query_as::<_, (String, String)>(
        "SELECT status,result FROM aster_note_organizations WHERE note_id=$1",
    )
    .bind(key)
    .fetch_one(db)
    .await
    .unwrap();
    assert_eq!(final_status, ("failed".to_string(), String::new()));
}

use astering_conversations::{SpeechDelta, SpeechEvent, SpeechFrame, SpeechModel};
pub(super) async fn microphone(
    model: &SpeechModel,
    mut frames: tokio::sync::mpsc::Receiver<SpeechFrame>,
    events: tokio::sync::mpsc::Sender<SpeechEvent>,
) -> socket::StreamResult<()> {
    model.authorize().await.map_err(|_| "authentication")?;
    events
        .send(SpeechEvent::Ready)
        .await
        .map_err(|_| "disconnected")?;
    let mut id = Uuid::new_v4().to_string();
    let mut sent = false;
    while let Some(frame) = frames.recv().await {
        let (text, complete) = match &frame {
            SpeechFrame::Pcm(_) => {
                sent = true;
                ("语音", false)
            }
            SpeechFrame::Finish if !sent => return Ok(()),
            _ => ("语音转写", true),
        };
        let delta = SpeechDelta {
            id: id.clone(),
            text: text.into(),
            start_ms: 20,
            end_ms: 90,
            complete,
            timing_estimated: false,
        };
        events
            .send(SpeechEvent::Caption(delta))
            .await
            .map_err(|_| "disconnected")?;
        if matches!(frame, SpeechFrame::Finish) {
            return Ok(());
        }
        if complete {
            id = Uuid::new_v4().to_string();
            sent = false;
        }
    }
    Err("disconnected")
}
mod audio;
pub(crate) mod browser;
mod diagnostics;
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
#[ignore = "uses the isolated .81 conversations database and an offline model fixture"]
async fn navigation_contract() {
    isolated(|app|async move{
        let service=app.routes();
        let a=user(&app.0.pool,&service,71).await;
        let b=user(&app.0.pool,&service,72).await;
        let cfg=json!({"assistant":"only","transcription":"live","connections":[
            {"id":"only","base_url":"https://synthetic.example.test/v1","kind":"chat","name":"text","model":"synthetic"},
            {"id":"live","base_url":"wss://synthetic.example.test/v1","kind":"transcription","name":"live","model":"gpt-live-transcribe","protocol":"openai-realtime"}
        ]});
        api(&service,&a,"POST","/ai/settings",cfg,200).await;
        let aliases="/ai/navigation/aliases";
        let book=json!({"revision":0,"aliases":[{"phrase":"Ａｓｔｅｒ 组","page":"board","resource_id":14}]});
        let saved=api(&service,&a,"POST",aliases,book.clone(),200).await;
        assert_eq!(saved["revision"],1);
        assert_eq!(saved["aliases"][0]["phrase"],"Aster 组");
        api(&service,&a,"POST",aliases,book,409).await;
        api(&service,&a,"POST",aliases,json!({"revision":1,"aliases":[{"phrase":"test","page":"https://example.com/"}]}),400).await;
        api(&service,&a,"POST",aliases,json!({"revision":1,"aliases":[{"phrase":"会议","page":"note"}]}),400).await;
        api(&service,&a,"POST",aliases,json!({"revision":1,"aliases":[{"phrase":"T E St","page":"notes"},{"phrase":"test","page":"calendar"}]}),400).await;
        assert_eq!(api(&service,&b,"GET",aliases,Value::Null,200).await["aliases"],json!([]));
        let caps=api(&service,&a,"GET","/ai/navigation",Value::Null,200).await;
        assert_eq!(caps["has_aliases"],true);assert_eq!(caps["assistant"],true);assert_eq!(caps["personal"],true);
        assert_eq!(caps["local"],false);
        let options=api(&service,&a,"GET","/ai/navigation/options",Value::Null,200).await;
        assert_eq!(options["speech"][0]["sample_rate"],24000);
        assert_eq!(options["profiles"][0]["connection_id"],"only");
        assert!(!options.to_string().contains("example.test"));
        let path="/ai/navigation/intent";
        let command=json!({"method":"assistant","connection_id":"only","text":"打开会议笔记"});
        assert!(options["profiles"][0].get("connection_version").is_none());
        let signed=with_header(&service,&a,"GET","/ai/navigation/options",Value::Null,200,
            Some(("x-astering-speech-binding","1"))).await;
        let version=signed["profiles"][0]["connection_version"].as_str().unwrap();
        assert_eq!(version.len(),64);
        for (binding,code) in [(version,200),(&"0".repeat(64),503),("bad",400)] {
            with_header(&service,&a,"POST",path,command.clone(),code,Some(("x-astering-voice-binding",binding))).await;
        }
        let chosen=api(&service,&a,"POST",path,command.clone(),200).await;
        assert_eq!(chosen["intent"]["page"],"note");
        let other=api(&service,&a,"POST",path,json!({"method":"assistant","text":"打开日历"}),200).await;
        assert_eq!(other["reason"],"ungrounded");
        api(&service,&b,"POST",path,command,503).await;
        api(&service,&a,"POST",path,json!({"method":"local","text":"今日","surface":"board"}),400).await;
        api(&service,&a,"POST",path,json!({"method":"assistant","text":"今日","connection_id":"stale"}),503).await;
        api(&service,&a,"POST","/ai/navigation/transcribe",json!({"source":"personal","audio":"YQ=="}),400).await;
    }).await;
}

pub(crate) async fn install_domains(app: &Application) {
    // live::tests::isolated creates a fresh, random schema on the designated
    // conversations database, removes it on panic, and creates identity tables.
    // Copy DDL only. Never share sequence counters or rows with public.
    sqlx::raw_sql(r#"
    DO $block$
    DECLARE tbl text;
    BEGIN
      IF current_schema !~ '^live_[0-9a-f]{32}$' THEN RAISE EXCEPTION 'expected isolated schema'; END IF;
      FOR tbl IN SELECT tablename FROM pg_tables WHERE schemaname='public'
        AND tablename<>'astering_compass_audiences' AND NOT EXISTS
        (SELECT FROM pg_tables own WHERE own.schemaname=current_schema AND own.tablename=pg_tables.tablename)
      LOOP
        EXECUTE format('CREATE TABLE %I (LIKE public.%I INCLUDING ALL)',tbl,tbl);
        IF EXISTS(SELECT FROM information_schema.columns WHERE table_schema='public' AND table_name=tbl AND column_name='id' AND column_default LIKE 'nextval%') THEN
          EXECUTE format('CREATE SEQUENCE %I OWNED BY %I.id',tbl||'_seq',tbl);
          EXECUTE format('ALTER TABLE %I ALTER COLUMN id SET DEFAULT nextval(%L)',tbl,tbl||'_seq');
        END IF;
      END LOOP;
    END $block$;"#).execute(&app.0.pool).await.unwrap();
    let compass =
        include_str!("../../../../migrations/0013_compass_audience.up.sql").replace("public.", "");
    sqlx::raw_sql(sqlx::AssertSqlSafe(compass))
        .execute(&app.0.pool)
        .await
        .unwrap();
}
