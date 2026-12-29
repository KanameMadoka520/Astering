use super::*;
use astering_identity::{Identity, IdentityConfig};
use axum::{
    Router,
    body::{Body, to_bytes},
    extract::ConnectInfo,
    http::{Request, header},
};
use sqlx::{
    PgPool,
    postgres::{PgConnectOptions, PgPoolOptions},
};
use std::{env, net::SocketAddr};
use tower::ServiceExt;

const BASE: &str = "/api/v2/ai/conversations";
const UPLOAD: i64 = 99;

async fn api(
    app: &Router,
    auth: &str,
    method: &str,
    path: &str,
    data: Value,
    status: u16,
) -> Value {
    let mut request = Request::builder()
        .method(method)
        .uri(path)
        .extension(ConnectInfo("127.0.0.1:8080".parse::<SocketAddr>().unwrap()))
        .header("content-type", "application/json")
        .header("user-agent", "astering-conversations-test");
    if !auth.is_empty() {
        request = request.header(header::AUTHORIZATION, auth);
    }
    let body = if data.is_null() {
        Body::empty()
    } else {
        Body::from(data.to_string())
    };
    let (parts, body) = app
        .clone()
        .oneshot(request.body(body).unwrap())
        .await
        .unwrap()
        .into_parts();
    assert_eq!(parts.headers[header::CACHE_CONTROL], "no-store");
    let bytes = to_bytes(body, 1_000_000).await.unwrap();
    let raw = String::from_utf8_lossy(&bytes);
    assert!(!raw.contains("never-export"));
    assert_eq!(parts.status.as_u16(), status, "{method} {path}");
    if bytes.is_empty() {
        Value::Null
    } else {
        serde_json::from_slice(&bytes).unwrap()
    }
}

async fn user(db: &PgPool, app: &Router, owner: Owner, admin: bool) -> String {
    let name = format!("synthetic-{}", owner.0);
    sqlx::query(
        "INSERT INTO users (id,username,email,issuer,password,is_admin,created,updated)
         VALUES ($1,$2,$3,'local',$4,$5,now(),now())",
    )
    .bind(owner.0)
    .bind(&name)
    .bind(format!("{name}@example.test"))
    .bind(bcrypt::hash(&name, 4).unwrap())
    .bind(admin)
    .execute(db)
    .await
    .unwrap();
    let login = api(
        app,
        "",
        "POST",
        "/api/v2/login",
        json!({"username":name,"password":name,"long_token":true}),
        200,
    )
    .await;
    format!("Bearer {}", login["token"].as_str().unwrap())
}

async fn prep(db: &PgPool) {
    for table in [
        "users",
        "sessions",
        "totp",
        "aster_account_devices",
        "aster_remembered_accounts",
        "files",
        "drive_files",
        "drive_chat_refs",
    ] {
        sqlx::QueryBuilder::<sqlx::Postgres>::new("CREATE TABLE ")
            .push(table)
            .push(" (LIKE public.")
            .push(table)
            .push(" INCLUDING ALL)")
            .build()
            .execute(db)
            .await
            .unwrap();
    }
    for table in [
        "users",
        "totp",
        "aster_remembered_accounts",
        "files",
        "drive_chat_refs",
    ] {
        sqlx::QueryBuilder::<sqlx::Postgres>::new("CREATE SEQUENCE ")
            .push(table)
            .push("_seq")
            .build()
            .execute(db)
            .await
            .unwrap();
        sqlx::QueryBuilder::<sqlx::Postgres>::new("ALTER SEQUENCE ")
            .push(table)
            .push("_seq OWNED BY ")
            .push(table)
            .push(".id")
            .build()
            .execute(db)
            .await
            .unwrap();
        sqlx::QueryBuilder::<sqlx::Postgres>::new("ALTER TABLE ")
            .push(table)
            .push(" ALTER COLUMN id SET DEFAULT nextval('")
            .push(table)
            .push("_seq')")
            .build()
            .execute(db)
            .await
            .unwrap();
    }
}

async fn pin_count(db: &PgPool) -> i64 {
    sqlx::query_scalar("SELECT count(*) FROM drive_chat_refs WHERE owner_id=$1 AND file_id=$2")
        .bind(A.0)
        .bind(UPLOAD)
        .fetch_one(db)
        .await
        .unwrap()
}

async fn verify(db: PgPool) {
    prep(&db).await;
    let lab = Lab::new();
    let identity = Identity::new(
        db.clone(),
        IdentityConfig::new(
            Uuid::new_v4().simple().to_string(),
            "https://synthetic.example.test/",
        )
        .unwrap(),
    );
    let app = Router::new().nest(
        "/api/v2",
        identity.router().merge(lab.1.router(identity.clone())),
    );
    let a = user(&db, &app, A, false).await;
    let admin = user(&db, &app, B, true).await;
    let chat = format!("{BASE}/{CHAT}");
    let branch_input = json!({"turn_id":TURN});
    let legacy = digest(&[5; 13]);
    let mut example = example(CHAT);
    example["turns"][0]["attachments"] = json!([
        {"id":"a".repeat(64),"name":"drive.png","mime":"image/png","size":12,"drive_file_id":UPLOAD},
        {"id":legacy,"name":"prior.png","mime":"image/png","size":13},
        {"id":"c".repeat(64),"name":"unknown.png","mime":"image/png","size":14,"drive_file_id":UPLOAD+1}
    ]);
    // A readable projection alone is insufficient to offer recovery. First
    // check the partial archive, then supply a matching .81 checkpoint.
    lab.write(A, CHAT, &example);
    let incomplete = api(&app, &a, "GET", &chat, Value::Null, 200).await;
    assert_eq!(incomplete["turns"][1]["retryable"], false);
    assert_eq!(incomplete["turns"][1]["resume_policy"], "incompatible");
    let result = &mut example["turns"][1]["result"];
    result["budget"] = json!({});
    result["usage"] = json!({});
    result["system_prompt"] = "synthetic".into();
    result["protocol"] = "openai-chat".into();
    result["requested_model"] = "lab".into();
    result["endpoint"] = "https://synthetic.example.test/v1".into();
    let state = json!({
        "owner_id":A.0, "conversation_id":CHAT, "history_start":1,
        "input":{"connection_id":"abc","mode":"read","message":"重试","request_id":"r2"},
        "messages":[{"role":"system","content":"never-export"},{"role":"user","content":"重试"}],
        "result":result,
    });
    example["states"][1] = state;
    lab.write(A, CHAT, &example);
    let folder = lab.account(A).join("attachments");
    fs::create_dir(&folder).unwrap();
    let old_content = folder.join(format!("{legacy}.enc"));
    lab.files(A).put_legacy_fixture(&legacy, &[5; 13]).unwrap();
    for (file, uid, size) in [(UPLOAD, A.0, 12i64), (UPLOAD + 1, B.0, 14)] {
        sqlx::query("INSERT INTO files(id,name,size,created,created_by_id) VALUES ($1,'fake.png',$2,now(),$3)")
            .bind(file).bind(size).bind(uid).execute(&db).await.unwrap();
        sqlx::query("INSERT INTO drive_files(file_id,owner_id) VALUES($1,$2)")
            .bind(file)
            .bind(uid)
            .execute(&db)
            .await
            .unwrap();
    }
    sqlx::query("INSERT INTO drive_chat_refs(owner_id,conversation_id,file_id,created) VALUES($1,$2,$3,now())")
       .bind(A.0).bind(CHAT.to_string()).bind(UPLOAD).execute(&db).await.unwrap();
    api(&app, "", "GET", BASE, Value::Null, 401).await;
    assert_eq!(
        api(
            &app,
            &admin,
            "GET",
            &format!("{BASE}?owner=71"),
            Value::Null,
            200
        )
        .await["total"],
        0
    );
    for (method, suffix, body) in [
        ("GET", "", Value::Null),
        ("POST", "/organization", json!({"pinned":true})),
        ("POST", "/title", json!({"title":"cross-user"})),
        ("POST", "/fork", branch_input.clone()),
        ("POST", "/compact", json!({})),
        (
            "POST",
            "/messages",
            json!({"request_id":Uuid::new_v4(),"message":"check","mode":"read"}),
        ),
        ("POST", "/read", json!({"through_reply_id":"secret"})),
        ("DELETE", "", Value::Null),
    ] {
        api(&app, &admin, method, &format!("{chat}{suffix}"), body, 404).await;
    }
    api(&app, &a, "GET", &format!("{BASE}?page=0"), Value::Null, 422).await;
    api(
        &app,
        &a,
        "POST",
        BASE,
        json!({"owner_id":B.0,"title":"forged"}),
        422,
    )
    .await;
    let created = api(&app, &a, "POST", BASE, json!({"title":"  新会话 "}), 201).await;
    assert_eq!(created["title"], "新会话");
    assert_eq!(created["turns"], json!([]));
    let detail = api(&app, &a, "GET", &chat, Value::Null, 200).await;
    for private in [
        "states",
        "requests",
        "contexts",
        "read_through_reply_id",
        "context_rebased",
    ] {
        assert!(detail.get(private).is_none());
    }
    assert!(
        detail["$schema"]
            .as_str()
            .unwrap()
            .ends_with("/Conversation.json")
    );
    assert_eq!(
        detail["turns"][1]["result"]["configuration"]["connection_id"],
        "abc"
    );
    assert_eq!(detail["turns"][1]["retryable"], true);
    assert_eq!(detail["turns"][1]["resume_policy"], "recheck");
    assert_eq!(detail["unread"], true);
    assert_eq!(detail["storage"]["attachment_count"], 3);
    assert_eq!(detail["storage"]["drive_attachment_count"], 1);
    assert_eq!(detail["storage"]["attachment_bytes"], 53);
    assert_eq!(detail["storage"]["missing_count"], 1);
    assert_eq!(detail["turns"][0]["attachments"][2]["missing"], true);
    let legacy_url = format!("{chat}/attachments/{legacy}");
    assert_eq!(
        get_file(&app, &a, &legacy_url, None, 200).await,
        vec![5; 13]
    );
    assert!(
        get_file(&app, &a, &legacy_url, Some(&legacy), 304)
            .await
            .is_empty()
    );
    get_file(&app, &admin, &legacy_url, Some(&legacy), 404).await;
    api(&app, &a, "DELETE", &legacy_url, Value::Null, 404).await;
    check_exports(&app, &a, &admin, &chat, &legacy).await;
    let receipt = &detail["latest_reply_id"];
    let read = format!("{chat}/read");
    api(
        &app,
        &a,
        "POST",
        &read,
        json!({"through_reply_id":"stale"}),
        409,
    )
    .await;
    assert_eq!(
        api(
            &app,
            &a,
            "POST",
            &read,
            json!({"through_reply_id":receipt}),
            200
        )
        .await["unread"],
        false
    );
    assert_eq!(
        api(
            &app,
            &a,
            "POST",
            &format!("{chat}/title"),
            json!({"title":"更新"}),
            201
        )
        .await["title"],
        "更新"
    );
    let meta = format!("{chat}/organization");
    api(
        &app,
        &a,
        "POST",
        &meta,
        json!({"pinned":true,"archived":true}),
        400,
    )
    .await;
    let archived = api(&app, &a, "POST", &meta, json!({"archived":true}), 201).await;
    assert_eq!(archived["archived"], true);
    let results = api(
        &app,
        &a,
        "GET",
        &format!("{BASE}?scope=archived"),
        Value::Null,
        200,
    )
    .await;
    assert_eq!(results["total"], 1);
    assert_eq!(results["items"][0]["unread"], false);
    sqlx::query("UPDATE drive_files SET purging=true WHERE file_id=$1")
        .bind(UPLOAD)
        .execute(&db)
        .await
        .unwrap();
    api(
        &app,
        &a,
        "POST",
        &format!("{chat}/fork"),
        branch_input.clone(),
        409,
    )
    .await;
    assert_eq!(pin_count(&db).await, 1);
    sqlx::query("UPDATE drive_files SET purging=false WHERE file_id=$1")
        .bind(UPLOAD)
        .execute(&db)
        .await
        .unwrap();
    let fork = api(&app, &a, "POST", &format!("{chat}/fork"), branch_input, 201).await;
    assert_eq!(fork["title"], "更新");
    assert_eq!(fork["archived"], false);
    assert_eq!(fork["unread"], false);
    assert_eq!(fork["parent_id"], CHAT.to_string());
    assert_eq!(fork["turns"].as_array().unwrap().len(), 1);
    assert_eq!(pin_count(&db).await, 2);
    let branch = Uuid::parse_str(fork["id"].as_str().unwrap()).unwrap();
    let saved: Value =
        serde_json::from_slice(&lab.files(A).load_record(branch).unwrap().1).unwrap();
    assert_eq!(saved["contexts"], json!([example["contexts"][0]]));
    assert_eq!(saved["requests"], json!({"r1":"fp1"}));
    assert!(saved.get("states").is_none());
    assert_eq!(saved["read_through_reply_id"], fork["latest_reply_id"]);
    assert_eq!(
        sqlx::query_scalar::<_, i64>("SELECT count(*) FROM drive_chat_refs WHERE file_id=$1")
            .bind(UPLOAD + 1)
            .fetch_one(&db)
            .await
            .unwrap(),
        0
    );
    api(&app, &a, "DELETE", &chat, Value::Null, 204).await;
    api(&app, &a, "GET", &chat, Value::Null, 404).await;
    assert_eq!(pin_count(&db).await, 1);
    assert!(old_content.exists());
    let fork_url = format!("{BASE}/{branch}");
    api(&app, &a, "GET", &fork_url, Value::Null, 200).await;
    api(&app, &a, "DELETE", &fork_url, Value::Null, 204).await;
    assert_eq!(pin_count(&db).await, 0);
    assert!(!old_content.exists());
    assert_eq!(
        sqlx::query_scalar::<_, i64>("SELECT count(*) FROM drive_files")
            .fetch_one(&db)
            .await
            .unwrap(),
        2
    );
    assert_eq!(
        api(&app, &a, "GET", BASE, Value::Null, 200).await["total"],
        1
    );
    let url = format!("{BASE}/{}", created["id"].as_str().unwrap());
    let stop = format!("{url}/stop");
    api(&app, &admin, "POST", &stop, Value::Null, 404).await;
    api(&app, &a, "POST", &stop, Value::Null, 201).await;
    check_draft(&app, &a, &admin, &lab, &db, &url).await;
    revoke_during_publish(&app, &a, &db, &lab).await;
    api(&app, &a, "GET", BASE, Value::Null, 401).await;
    api(&app, &a, "POST", BASE, json!({"title":"revoked"}), 401).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
#[ignore = "uses the isolated .81 conversations database and temporary files"]
async fn owner_routes_and_references() {
    isolated(|db, _| verify(db)).await;
}

async fn isolated_pool(schema: &str) -> PgPool {
    let suffix = schema.strip_prefix("test_").unwrap();
    assert_eq!(
        Uuid::parse_str(suffix).unwrap().simple().to_string(),
        suffix
    );
    let options: PgConnectOptions = env::var("ASTERING_TEST_PG").unwrap().parse().unwrap();
    assert_eq!(options.get_database(), Some("conversations"));
    assert_eq!(options.get_host(), env::var("LAB_PG").unwrap());
    PgPoolOptions::new()
        .max_connections(4)
        .connect_with(options.options([("search_path", schema)]))
        .await
        .unwrap()
}

async fn isolated<F: std::future::Future<Output = ()> + Send + 'static>(
    run: impl FnOnce(PgPool, String) -> F,
) {
    let schema = format!("test_{}", Uuid::new_v4().simple());
    let db = isolated_pool(&schema).await;
    sqlx::QueryBuilder::<sqlx::Postgres>::new("CREATE SCHEMA ")
        .push(&schema)
        .build()
        .execute(&db)
        .await
        .unwrap();
    let checked = tokio::spawn(run(db.clone(), schema.clone())).await;
    sqlx::QueryBuilder::<sqlx::Postgres>::new("DROP SCHEMA ")
        .push(&schema)
        .push(" CASCADE")
        .build()
        .execute(&db)
        .await
        .unwrap();
    db.close().await;
    checked.unwrap();
}

fn digest(data: &[u8]) -> String {
    ring::digest::digest(&ring::digest::SHA256, data)
        .as_ref()
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}

async fn get_file(
    app: &Router,
    auth: &str,
    path: &str,
    etag: Option<&str>,
    status: u16,
) -> Vec<u8> {
    let mut request = Request::builder()
        .method("GET")
        .uri(path)
        .header(header::AUTHORIZATION, auth);
    if let Some(tag) = etag {
        request = request.header(header::IF_NONE_MATCH, format!("W/\"{tag}\""));
    }
    let (parts, body) = app
        .clone()
        .oneshot(request.body(Body::empty()).unwrap())
        .await
        .unwrap()
        .into_parts();
    assert_eq!(parts.status.as_u16(), status);
    if matches!(status, 200 | 304)
        && parts.headers[header::CONTENT_TYPE]
            .to_str()
            .unwrap()
            .starts_with("image/")
    {
        assert_eq!(parts.headers[header::CACHE_CONTROL], "private, no-cache");
        assert_eq!(parts.headers[header::VARY], "Authorization, Cookie");
        assert_eq!(parts.headers[header::X_CONTENT_TYPE_OPTIONS], "nosniff");
        if let Some(tag) = etag {
            assert_eq!(parts.headers[header::ETAG], format!("\"{tag}\""));
        }
    } else {
        assert_eq!(parts.headers[header::CACHE_CONTROL], "no-store");
    }
    to_bytes(body, 1_000_000).await.unwrap().to_vec()
}

async fn upload(app: &Router, auth: &str, path: &str, data: &[u8], status: u16) -> Value {
    let request = Request::builder()
        .method("POST")
        .uri(path)
        .header(header::AUTHORIZATION, auth)
        .header(header::CONTENT_TYPE, "multipart/form-data; boundary=TEST");
    let body=[
        b"--TEST\r\nContent-Disposition: form-data; name=\"file\"; filename=\"../sample.png\"\r\nContent-Type: text/html\r\n\r\n".as_slice(),
        data,
        b"\r\n--TEST--\r\n"
    ].concat();
    let (parts, body) = app
        .clone()
        .oneshot(request.body(Body::from(body)).unwrap())
        .await
        .unwrap()
        .into_parts();
    assert_eq!(parts.status.as_u16(), status);
    assert_eq!(parts.headers[header::CACHE_CONTROL], "no-store");
    serde_json::from_slice(&to_bytes(body, 1_000_000).await.unwrap()).unwrap()
}

async fn check_draft(app: &Router, a: &str, b: &str, lab: &Lab, db: &PgPool, chat: &str) {
    let attachments = format!("{chat}/attachments");
    let add = format!("{attachments}/from-drive");
    let mut png = std::io::Cursor::new(Vec::new());
    image::DynamicImage::new_rgba8(2, 2)
        .write_to(&mut png, image::ImageFormat::Png)
        .unwrap();
    let raw = png.into_inner();
    let hash = digest(&raw);
    let url = format!("{attachments}/{hash}");
    upload(app, a, &attachments, &raw[..12], 422).await;
    upload(app, b, &attachments, &raw, 404).await;
    let (first, second) = tokio::join!(
        upload(app, a, &attachments, &raw, 201),
        upload(app, a, &attachments, &raw, 201)
    );
    assert_eq!(first, second);
    assert_eq!(first["mime"], "image/png");
    assert_eq!(first["name"], "sample.png");
    assert_eq!(first["id"], hash);
    let id = first["drive_file_id"].as_i64().unwrap();
    let path = lab.0.path().join(id.to_string());
    assert_eq!(fs::read(&path).unwrap(), raw);
    assert_eq!(get_file(app, a, &url, None, 200).await, raw);
    get_file(app, a, &url, Some(&hash), 304).await;
    get_file(app, b, &url, Some(&hash), 404).await;
    fs::write(&path, vec![0; raw.len()]).unwrap();
    get_file(app, a, &url, Some(&hash), 404).await;
    fs::write(&path, &raw).unwrap();
    api(app, a, "POST", &add, json!({"file_id":UPLOAD+1}), 404).await;
    let from_drive = json!({"file_id":id});
    assert_eq!(
        api(app, a, "POST", &add, from_drive.clone(), 201).await,
        first
    );
    assert_eq!(
        sqlx::query_scalar::<_, i64>("SELECT count(*) FROM drive_files")
            .fetch_one(db)
            .await
            .unwrap(),
        3
    );
    sqlx::query("UPDATE drive_files SET trashed_at=now() WHERE file_id=$1")
        .bind(id)
        .execute(db)
        .await
        .unwrap();
    get_file(app, a, &url, None, 200).await;
    api(app, a, "DELETE", &url, Value::Null, 204).await;
    get_file(app, a, &url, Some(&hash), 404).await;
    assert_eq!(fs::read(&path).unwrap(), raw);
    assert_eq!(
        sqlx::query_scalar::<_, i64>("SELECT count(*) FROM drive_chat_refs WHERE file_id=$1")
            .bind(id)
            .fetch_one(db)
            .await
            .unwrap(),
        0
    );
    api(app, a, "POST", &add, from_drive.clone(), 409).await;
    sqlx::query("UPDATE drive_files SET trashed_at=NULL WHERE file_id=$1")
        .bind(id)
        .execute(db)
        .await
        .unwrap();
    assert_eq!(api(app, a, "POST", &add, from_drive, 201).await, first);
    for n in 1..16 {
        upload(app, a, &attachments, format!("Plain {n}").as_bytes(), 201).await;
    }
    upload(app, a, &attachments, b"overflow", 422).await;
    assert_eq!(upload(app, a, &attachments, &raw, 201).await, first);
    assert_eq!(
        api(app, a, "GET", chat, Value::Null, 200).await["draft_attachments"]
            .as_array()
            .unwrap()
            .len(),
        16
    );
    api(app, a, "DELETE", chat, Value::Null, 204).await;
    get_file(app, a, &url, Some(&hash), 404).await;
    assert_eq!(fs::read(&path).unwrap(), raw);
}

async fn check_exports(app: &Router, owner: &str, admin: &str, chat: &str, hash: &str) {
    use std::io::{Cursor, Read};
    let url = format!("{chat}/export");
    get_file(app, admin, &url, None, 404).await;
    get_file(app, owner, &format!("{url}?format=unknown"), None, 422).await;
    let exported = get_file(app, owner, &format!("{url}?format=json"), None, 200).await;
    assert!(!String::from_utf8_lossy(&exported).contains("never-export"));
    let plain: Value = serde_json::from_slice(&exported).unwrap();
    assert!(plain.get("contexts").is_none());
    let text =
        String::from_utf8(get_file(app, owner, &format!("{url}?format=md"), None, 200).await)
            .unwrap();
    assert!(text.contains("GMT+8"));
    assert!(text.contains("附件已丢失"));
    assert!(text.contains(&format!("![prior.png](<attachments/{hash}/prior.png>)")));
    let bytes = get_file(app, owner, &url, None, 200).await;
    let mut zip = zip::ZipArchive::new(Cursor::new(bytes)).unwrap();
    assert_eq!(zip.len(), 3);
    let mut payload = Vec::new();
    zip.by_name(&format!("attachments/{hash}/prior.png"))
        .unwrap()
        .read_to_end(&mut payload)
        .unwrap();
    assert_eq!(payload, [5; 13]);
    let mut markdown = String::new();
    zip.by_name("conversation.md")
        .unwrap()
        .read_to_string(&mut markdown)
        .unwrap();
    assert!(markdown.contains("附件已丢失"));
    let zipped: Value = serde_json::from_reader(zip.by_name("conversation.json").unwrap()).unwrap();
    assert_eq!(zipped, plain);
}

async fn revoke_during_publish(app: &Router, auth: &str, db: &PgPool, lab: &Lab) {
    let before = api(app, auth, "POST", BASE, json!({"title":"initial"}), 201).await;
    let id = Uuid::parse_str(before["id"].as_str().unwrap()).unwrap();
    let bytes = lab.files(A).load_record(id).unwrap().1;
    let mut tx = db.begin().await.unwrap();
    sqlx::query("SELECT id FROM users WHERE id=$1 FOR UPDATE")
        .bind(A.0)
        .fetch_one(&mut *tx)
        .await
        .unwrap();
    let changed = app.clone();
    let token = auth.to_string();
    let write = tokio::spawn(async move {
        api(
            &changed,
            &token,
            "POST",
            &format!("{BASE}/{id}/title"),
            json!({"title":"revoked"}),
            401,
        )
        .await
    });
    let staged = || {
        fs::read_dir(lab.account(A)).unwrap().any(|e| {
            e.unwrap()
                .file_name()
                .to_string_lossy()
                .starts_with(".conversation-")
        })
    };
    tokio::time::timeout(Duration::from_secs(5), async {
        while !staged() {
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
    })
    .await
    .unwrap();
    sqlx::query("DELETE FROM sessions WHERE user_id=$1")
        .bind(A.0)
        .execute(&mut *tx)
        .await
        .unwrap();
    tx.commit().await.unwrap();
    write.await.unwrap();
    assert_eq!(lab.files(A).load_record(id).unwrap().1, bytes);
    assert!(!staged());
}

mod agent;
mod browser;
