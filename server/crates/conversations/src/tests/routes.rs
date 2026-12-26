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
        sqlx::query(&format!(
            "CREATE TABLE {table} (LIKE public.{table} INCLUDING ALL)"
        ))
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
        sqlx::query(&format!("CREATE SEQUENCE {table}_seq"))
            .execute(db)
            .await
            .unwrap();
        sqlx::query(&format!(
            "ALTER TABLE {table} ALTER COLUMN id SET DEFAULT nextval('{table}_seq')"
        ))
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
    let legacy = "b".repeat(64);
    let mut example = example(CHAT);
    example["turns"][0]["attachments"] = json!([
        {"id":"a".repeat(64),"name":"drive.png","mime":"image/png","size":12,"drive_file_id":UPLOAD},
        {"id":legacy,"name":"prior.png","mime":"image/png","size":13},
        {"id":"c".repeat(64),"name":"unknown.png","mime":"image/png","size":14,"drive_file_id":UPLOAD+1}
    ]);
    lab.write(A, CHAT, &example);
    let folder = lab.account(A).join("attachments");
    fs::create_dir(&folder).unwrap();
    let old_content = folder.join(format!("{legacy}.enc"));
    fs::write(&old_content, [5; 41]).unwrap();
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
    let created = api(&app, &a, "POST", BASE, json!({"title":"  新会话 "}), 200).await;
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
    assert_eq!(detail["unread"], true);
    assert_eq!(detail["storage"]["attachment_count"], 3);
    assert_eq!(detail["storage"]["drive_attachment_count"], 1);
    assert_eq!(detail["storage"]["attachment_bytes"], 53);
    assert_eq!(detail["storage"]["missing_count"], 1);
    assert_eq!(detail["turns"][0]["attachments"][2]["missing"], true);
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
            200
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
    let archived = api(&app, &a, "POST", &meta, json!({"archived":true}), 200).await;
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
    let fork = api(&app, &a, "POST", &format!("{chat}/fork"), branch_input, 200).await;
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
    sqlx::query("DELETE FROM sessions WHERE user_id=$1")
        .bind(A.0)
        .execute(&db)
        .await
        .unwrap();
    api(&app, &a, "GET", BASE, Value::Null, 401).await;
    api(&app, &a, "POST", BASE, json!({"title":"revoked"}), 401).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
#[ignore = "uses the isolated .81 conversations database and temporary files"]
async fn owner_routes_and_references() {
    let options: PgConnectOptions = env::var("ASTERING_TEST_PG").unwrap().parse().unwrap();
    assert_eq!(options.get_database(), Some("conversations"));
    assert_eq!(options.get_host(), env::var("LAB_PG").unwrap());
    let schema = format!("test_{}", Uuid::new_v4().simple());
    let db = PgPoolOptions::new()
        .max_connections(4)
        .connect_with(options.options([("search_path", schema.clone())]))
        .await
        .unwrap();
    sqlx::query(&format!("CREATE SCHEMA {schema}"))
        .execute(&db)
        .await
        .unwrap();
    let checked = tokio::spawn(verify(db.clone())).await;
    sqlx::query(&format!("DROP SCHEMA {schema} CASCADE"))
        .execute(&db)
        .await
        .unwrap();
    db.close().await;
    checked.unwrap();
}
