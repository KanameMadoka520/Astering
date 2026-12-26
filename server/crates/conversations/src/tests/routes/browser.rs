//! Start real Rust and Vite processes bound only to loopback. The app can only
//! see the new random schema and fixture root, never the main candidate.
use super::*;
use std::process::Command;

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
#[ignore = "runs a local browser against a new schema on the conversations lab"]
async fn browser_journey() {
    isolated(go).await;
}

fn seed(lab: &Lab, count: usize, kind: &str) {
    let result = Command::new(env::var_os("ASTERING_TEST_ORACLE").unwrap())
        .arg(lab.0.path())
        .arg(count.to_string())
        .arg(kind)
        .stdout(std::process::Stdio::null())
        .status()
        .unwrap();
    assert!(result.success());
}

async fn go(db: PgPool, schema: String) {
    prep(&db).await;
    for table in sqlx::query_scalar::<_,String>("SELECT tablename::text FROM pg_tables WHERE schemaname='public' AND tablename NOT IN (SELECT tablename FROM pg_tables WHERE schemaname=current_schema())").fetch_all(&db).await.unwrap(){
        assert!(table.bytes().all(|b|b.is_ascii_alphanumeric()||b==b'_'));
        sqlx::query(&format!("CREATE TABLE \"{table}\" (LIKE public.\"{table}\" INCLUDING ALL)")).execute(&db).await.unwrap();
    }
    let password = Uuid::new_v4().simple().to_string();
    sqlx::query("INSERT INTO users (id,username,email,issuer,password,is_admin,created,updated)
                  VALUES ($1,'synthetic-reader','reader@example.test','local',$2,false,now(),now())")
        .bind(A.0).bind(bcrypt::hash(&password,4).unwrap()).execute(&db).await.unwrap();

    let lab = Lab::new();
    let replay = Lab::new();
    seed(&lab, 70, "1");
    seed(&replay, 1, "detail");
    let long = Uuid::parse_str("018cf7ac-cee6-798d-9888-000000000000").unwrap();
    let mut record: Value =
        serde_json::from_slice(&replay.files(A).load_record(long).unwrap().1).unwrap();
    record["title"] = json!("行星测绘 · 观测数据回顾与任务安排");
    record["pinned"] = json!(true);
    record["archived"] = json!(false);
    record["read_through_reply_id"] = json!("");
    record["turns"][999]["status"] = json!("completed");
    record["turns"][999]["result"]["error_code"] = json!("");
    record["turns"][999]["result"]["model"] = json!("synthetic");
    record["turns"][999]["prompt"] = json!("把目前的测量结果和还需复核的事项整理成一份简报。");
    record["turns"][999]["result"]["reply"] = json!(
        "### 本次观测\n\n已整理样本，**近岸测线**需要补测。\n\n- 校对三处断点\n- 对齐传感器时间\n\n[工作台](/) · [公开资料](https://example.test/a) ![禁止联网](https://example.test/not-allowed.jpg) <img src='https://example.test/injected.png'>"
    );
    lab.write(A, long, &record);
    let id = Uuid::new_v4();
    let mut short = example(id);
    short["title"] = json!("接下来一周的安排");
    short["pinned"] = json!(true);
    let mut png = std::io::Cursor::new(Vec::new());
    image::DynamicImage::new_rgb8(48, 48)
        .write_to(&mut png, image::ImageFormat::Png)
        .unwrap();
    let hash = digest(png.get_ref());
    short["turns"][0]["attachments"] = json!([
        {"id":hash,"name":"prior.png","mime":"image/png","size":png.get_ref().len()},
        {"id":"a".repeat(64),"name":"missing.png","mime":"image/png","size":12}
    ]);
    fs::create_dir_all(lab.account(A).join("attachments")).unwrap();
    lab.files(A)
        .put_legacy_fixture(&hash, png.get_ref())
        .unwrap();
    lab.write(A, id, &short);
    let url = format!(
        "{}?options[search_path]={schema}",
        env::var("ASTERING_TEST_PG").unwrap()
    );
    let check = PgPool::connect(&url).await.unwrap();
    assert_eq!(
        sqlx::query_scalar::<_, String>("SELECT current_schema()::text")
            .fetch_one(&check)
            .await
            .unwrap(),
        schema
    );
    check.close().await;
    let addr = std::net::TcpListener::bind("127.0.0.1:0")
        .unwrap()
        .local_addr()
        .unwrap();
    let mut child = Command::new("../../target/debug/astering")
        .env_clear()
        .env("DATABASE_URL", url)
        .env("ASTERING_SERVICE_SECRET", SECRET)
        .env("ASTERING_SERVICE_INTERFACE", addr.to_string())
        .env("ASTERING_SERVICE_PUBLICURL", "http://127.0.0.1:13786/")
        .env("ASTERING_RATELIMIT_NOAUTHLIMIT", "200")
        .env("ASTERING_FILES_BASEPATH", lab.0.path())
        .spawn()
        .unwrap();
    let result = Command::new("node")
        .current_dir("../../../web")
        .arg("src/conversations/journey.mjs")
        .env("ASTERING_FIXTURE_PASSWORD", password)
        .env("ASTERING_FIXTURE_API", format!("http://{addr}"))
        .env("ASTERING_FIXTURE_LONG", long.to_string())
        .env("ASTERING_FIXTURE_SHORT", id.to_string())
        .status();
    let _ = child.kill();
    let _ = child.wait();
    assert!(result.unwrap().success());
}
