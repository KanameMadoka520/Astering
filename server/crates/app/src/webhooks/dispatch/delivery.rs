//! Only the HTTP socket is replaced. Use production claim SQL, authz,
//! delivery encoding and queue settlement on a disposable .81 schema.
use super::*;
use crate::live::tests::{api, install_domains, isolated, user};
use axum::{
    Router,
    body::Bytes,
    extract::Path,
    http::{HeaderMap, StatusCode},
    routing::post,
};
use serde_json::{Value, json};
use tokio::sync::{mpsc, oneshot};
use tokio::time::{sleep, timeout};

struct Received {
    path: String,
    headers: HeaderMap,
    bytes: Bytes,
    reply: oneshot::Sender<StatusCode>,
}

impl Received {
    fn check(&self, id: i64, path: &str) {
        assert_eq!(self.path, path);
        assert_eq!(self.headers["x-astering-delivery"], id.to_string());
        assert_eq!(self.headers["content-type"], "application/json");
        assert_eq!(self.headers["authorization"], "Basic dXNlcjpwYXNz");
        assert_eq!(
            self.headers["x-vikunja-signature"],
            signature(b"local-only", &self.bytes)
        );
        let data: Value = serde_json::from_slice(&self.bytes).unwrap();
        assert_eq!(data["event_name"], "task.created");
    }
}

async fn take(rx: &mut mpsc::Receiver<Received>) -> Received {
    timeout(Duration::from_secs(8), rx.recv())
        .await
        .unwrap()
        .unwrap()
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
#[ignore = "uses the isolated .81 conversations database and a loopback listener"]
async fn fifo_retry_and_independent_delivery() {
    isolated(run).await;
}

async fn attach(db: &PgPool, pid: i64, path: &str) -> i64 {
    sqlx::query_scalar("INSERT INTO webhooks(project_id,user_id,target_url,secret,basic_auth_user,basic_auth_password,events,created_by_id,created,updated)
      VALUES($1,0,$2,'local-only','user','pass','[\"task.created\"]',72,now(),now()) RETURNING id")
        .bind(pid).bind(format!("https://receiver.invalid/{path}")).fetch_one(db).await.unwrap()
}

async fn insert(db: &PgPool, pid: i64, hook: i64) -> i64 {
    sqlx::query_scalar("INSERT INTO astering_webhook_outbox(hook_id,project_id,owner_id,event_name,payload)
        VALUES($1,$2,72,'task.created','{\"event_name\":\"task.created\",\"data\":{\"title\":\"海岸测绘\"}}') RETURNING id")
        .bind(hook).bind(pid).fetch_one(db).await.unwrap()
}

async fn wait_for(db: &PgPool, sql: &'static str) {
    timeout(Duration::from_secs(6), async {
        while !sqlx::query_scalar::<_, bool>(sql)
            .fetch_one(db)
            .await
            .unwrap()
        {
            sleep(Duration::from_millis(20)).await;
        }
    })
    .await
    .unwrap()
}

async fn run(app: Application) {
    install_domains(&app).await;
    let db = &app.0.pool;
    let api_service = app.routes();
    let auth = user(db, &api_service, 72).await;
    let pid = api(
        &api_service,
        &auth,
        "POST",
        "/projects",
        json!({"title":"回环投递"}),
        201,
    )
    .await["id"]
        .as_i64()
        .unwrap();
    // Use the real schema prefix. The trigger functions themselves use
    // public, and have a separate exercise on a fully isolated database.
    let (ddl, _) = include_str!("../../../../../migrations/0003_webhooks.up.sql")
        .split_once("CREATE FUNCTION")
        .unwrap();
    sqlx::raw_sql(ddl).execute(db).await.unwrap();
    let first = attach(db, pid, "first").await;
    let second = attach(db, pid, "second").await;
    let a = insert(db, pid, first).await;
    let b = insert(db, pid, first).await;
    let c = insert(db, pid, second).await;
    let (tx, mut rx) = mpsc::channel::<Received>(4);
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let receiver = Some(listener.local_addr().unwrap());
    let router = Router::new().route(
        "/{name}",
        post(
            move |Path(path): Path<String>, headers: HeaderMap, bytes: Bytes| {
                let tx = tx.clone();
                async move {
                    let (reply, rx) = oneshot::channel();
                    tx.send(Received {
                        path,
                        headers,
                        bytes,
                        reply,
                    })
                    .await
                    .unwrap();
                    rx.await.unwrap()
                }
            },
        ),
    );
    let server = tokio::spawn(async move { axum::serve(listener, router).await.unwrap() });
    let worker = Worker {
        pool: db.clone(),
        timeout: 15,
        allow_http: false,
        receiver,
    };
    let jobs = tokio::spawn(worker.clone().run(Default::default()));
    // Hold the first hook at the receiver until an independent hook arrives.
    let (mut delayed, mut peer) = (take(&mut rx).await, take(&mut rx).await);
    if delayed.path == "second" {
        std::mem::swap(&mut delayed, &mut peer);
    }
    delayed.check(a, "first");
    peer.check(c, "second");
    peer.reply.send(StatusCode::NO_CONTENT).unwrap();
    wait_for(db, "SELECT count(*)=2 FROM astering_webhook_outbox").await;
    assert!(rx.try_recv().is_err());
    delayed.reply.send(StatusCode::SERVICE_UNAVAILABLE).unwrap();
    wait_for(db,"SELECT count(*)=1 FROM astering_webhook_outbox WHERE attempts=1 AND lease IS NULL AND available_at>now()").await;
    jobs.abort();
    let _ = jobs.await;
    assert!(
        worker.claim().await.unwrap().is_none(),
        "later delivery passed a deferred one"
    );
    sqlx::query("UPDATE astering_webhook_outbox SET available_at=now() WHERE id=$1")
        .bind(a)
        .execute(db)
        .await
        .unwrap();
    let stopping = tokio_util::sync::CancellationToken::new();
    let jobs = tokio::spawn(worker.clone().run(stopping.clone()));
    let retry = take(&mut rx).await;
    retry.check(a, "first");
    assert_eq!(retry.bytes, delayed.bytes);
    // The receiver accepted the request. Stopping must leave the reply
    // channel alive, persist its receipt, and leave the next hook unclaimed.
    stopping.cancel();
    tokio::time::sleep(std::time::Duration::from_millis(80)).await;
    assert!(!jobs.is_finished());
    retry.reply.send(StatusCode::NO_CONTENT).unwrap();
    tokio::time::timeout(std::time::Duration::from_secs(3), jobs)
        .await
        .unwrap()
        .unwrap();
    wait_for(
        db,
        "SELECT count(*)=1 AND bool_and(lease IS NULL) FROM astering_webhook_outbox",
    )
    .await;
    assert!(rx.try_recv().is_err());
    let jobs = tokio::spawn(worker.clone().run(Default::default()));
    let last = take(&mut rx).await;
    last.check(b, "first");
    last.reply.send(StatusCode::BAD_REQUEST).unwrap();
    wait_for(db, "SELECT count(*)=0 FROM astering_webhook_outbox").await;
    jobs.abort();
    let _ = jobs.await;
    insert(db, pid, first).await;
    sqlx::query("UPDATE webhooks SET events='[]' WHERE id=$1")
        .bind(first)
        .execute(db)
        .await
        .unwrap();
    let (job, lease) = worker.claim().await.unwrap().unwrap();
    worker.deliver(job, lease).await.unwrap();
    wait_for(db, "SELECT count(*)=0 FROM astering_webhook_outbox").await;
    assert!(rx.try_recv().is_err());
    server.abort();
    let _ = server.await;
}
