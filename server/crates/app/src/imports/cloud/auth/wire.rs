//! Exercise API, single-use grant, provider HTTP, asynchronous job and persisted
//! results together. The fixture never contacts a provider or uses real tokens.
use super::*;
use crate::{
    Application,
    test_http::{self, Session},
};
use axum::{
    Json, Router,
    body::Bytes,
    extract::State,
    http::{HeaderMap, Method, Uri},
};
use serde_json::{Value, json};
use sqlx::{PgPool, postgres::PgConnectOptions};
use std::sync::{
    Arc,
    atomic::{AtomicUsize, Ordering},
};

#[derive(Default)]
struct Fixture {
    calls: AtomicUsize,
    challenge: Mutex<String>,
    bad_page: std::sync::atomic::AtomicBool,
}

fn query(url: &Url, key: &str) -> String {
    url.query_pairs()
        .find(|(name, _)| name == key)
        .unwrap()
        .1
        .into_owned()
}

async fn upstream(
    State(f): State<Arc<Fixture>>,
    method: Method,
    uri: Uri,
    headers: HeaderMap,
    bytes: Bytes,
) -> Json<Value> {
    f.calls.fetch_add(1, Ordering::Relaxed);
    let path = uri.path();
    // Bearers are only valid at their own target. Codes belong only in POST bodies.
    assert!(!uri.to_string().contains("fixture-"));
    if path.ends_with("/token") || path.ends_with("/access_token") {
        assert_eq!(method, Method::POST);
        assert!(headers.get("authorization").is_none());
        let form: HashMap<_, _> = url::form_urlencoded::parse(&bytes).collect();
        assert_eq!(form["client_secret"], "fixture-secret");
        assert_eq!(form["code"], "fixture-code");
        assert_eq!(form["grant_type"], "authorization_code");
        let digest = Sha256::digest(form["code_verifier"].as_bytes());
        assert_eq!(URL_SAFE_NO_PAD.encode(digest), *f.challenge.lock().unwrap());
        return Json(match path {
            "/login.microsoftonline.com/common/oauth2/v2.0/token" => {
                json!({"access_token":"fixture-microsoft"})
            }
            "/api.todoist.com/oauth/access_token" => json!({"access_token":"fixture-todoist"}),
            _ => panic!("unexpected exchange"),
        });
    }
    let bearer = headers["authorization"].to_str().unwrap();
    if path.starts_with("/api.trello.com/") {
        assert_eq!(
            bearer,
            r#"OAuth oauth_consumer_key="synthetic", oauth_token="fixture-code""#
        );
    } else if path.starts_with("/graph.microsoft.com/") {
        assert_eq!(bearer, "Bearer fixture-microsoft");
        assert_eq!(headers["prefer"], "outlook.timezone=\"UTC\"");
    } else {
        assert_eq!(bearer, "Bearer fixture-todoist");
    }
    if path.ends_with("/sync") {
        assert_eq!(method, Method::POST);
        let form: HashMap<_, _> = url::form_urlencoded::parse(&bytes).collect();
        assert_eq!(form["sync_token"], "*");
    } else {
        assert_eq!(method, Method::GET);
    }
    Json(match path {
        "/graph.microsoft.com/v1.0/me/todo/lists" => {
            json!({"value":[{"id":"L1","displayName":"ms-plan"}]})
        }
        "/graph.microsoft.com/v1.0/me/todo/lists/L1/tasks" if uri.query().is_some() => json!({
            "value":[{"id":"ms-1","title":"duplicate"},{"id":"ms-2","title":"归档核验","status":"completed"}]
        }),
        "/graph.microsoft.com/v1.0/me/todo/lists/L1/tasks" => json!({
            "value":[{"id":"ms-1","title":"准备仪器"}],
            "@odata.nextLink":if f.bad_page.load(Ordering::Acquire){"https://example.test/untrusted"}else{"https://graph.microsoft.com/v1.0/me/todo/lists/L1/tasks?$skiptoken=second"}
        }),
        "/api.trello.com/1/members/me" => json!({"id":"member"}),
        "/api.trello.com/1/members/me/boards" => json!([{"id":"b1","name":"trello-plan"}]),
        "/api.trello.com/1/boards/b1/lists" => {
            json!([{"id":"l2","name":"已送达","pos":20},{"id":"l1","name":"待寄出","pos":10}])
        }
        "/api.trello.com/1/boards/b1/checklists" | "/api.trello.com/1/boards/b1/actions" => {
            json!([])
        }
        "/api.trello.com/1/boards/b1/cards/open" => json!([{
            "id":"a1","name":"运送镜片","desc":"仅 **本人** 领取","pos":10,
            "idList":"l2","labels":[],"attachments":[]
        }]),
        "/api.todoist.com/api/v1/sync" => json!({
            "projects":[{"id":"p1","name":"todoist-plan"}],
            "sections":[{"id":"s1","project_id":"p1","name":"校准"}],
            "items":[{"id":"v1","project_id":"p1","section_id":"s1","content":"屏幕色彩"}]
        }),
        "/api.todoist.com/api/v1/projects/archived" => json!({"results":[]}),
        "/api.todoist.com/api/v1/tasks/completed" => json!({"items":[]}),
        _ => panic!("unexpected import request"),
    })
}

async fn grant(owner: &Session, fixture: &Fixture, provider: Provider) -> Value {
    let route = format!("/migration/{}", provider.name());
    let auth = owner
        .json("GET", &format!("{route}/auth"), Value::Null, 200)
        .await;
    let url = Url::parse(auth["url"].as_str().unwrap()).unwrap();
    let state = if provider == Provider::Trello {
        query(&Url::parse(&query(&url, "return_url")).unwrap(), "state")
    } else {
        *fixture.challenge.lock().unwrap() = query(&url, "code_challenge");
        query(&url, "state")
    };
    json!({"code":"fixture-code","state":state})
}

// The two responses are unordered. Whichever request consumes the grant,
// the other must never send a second exchange to the loopback server.
async fn redeem(owner: &Session, path: &str, data: &Value) -> u16 {
    use axum::{body::Body, http::Request};
    use tower::ServiceExt;
    let request = Request::post(format!("/api/v2{path}"))
        .header("Content-Type", "application/json")
        .header("Authorization", format!("Bearer {}", owner.token))
        .body(Body::from(data.to_string()))
        .unwrap();
    owner
        .router
        .clone()
        .oneshot(request)
        .await
        .unwrap()
        .status()
        .as_u16()
}

async fn execute(
    owner: &Session,
    peer: &Session,
    fixture: &Fixture,
    provider: Provider,
    bad: bool,
) {
    let route = format!("/migration/{}", provider.name());
    let data = grant(owner, fixture, provider).await;
    let start = format!("{route}/migrate");
    let status = format!("{route}/status");
    let before = fixture.calls.load(Ordering::Relaxed);
    peer.json("POST", &start, data.clone(), 400).await;
    assert_eq!(fixture.calls.load(Ordering::Relaxed), before);
    if bad {
        owner.json("POST", &start, data.clone(), 200).await;
    } else {
        let pair = tokio::join!(redeem(owner, &start, &data), redeem(owner, &start, &data));
        assert!(matches!(pair, (200, 400) | (400, 200)));
    }
    owner.json("POST", &start, data, 400).await;
    tokio::time::timeout(Duration::from_secs(8), async {
        loop {
            let value = owner.json("GET", &status, Value::Null, 200).await;
            assert!(value["id"].as_i64().unwrap() > 0);
            assert!(!value.to_string().contains("fixture-"));
            if value["finished_at"] != crate::imports::ZERO {
                assert_eq!(value["error_kind"], if bad { "reported" } else { "" });
                break;
            }
            tokio::time::sleep(Duration::from_millis(25)).await;
        }
    })
    .await
    .unwrap();
    let count = match (provider, bad) {
        (Provider::Microsoft, true) => 3,
        (Provider::Microsoft | Provider::Todoist, false) => 4,
        (Provider::Trello, false) => 6,
        _ => unreachable!(),
    };
    assert_eq!(fixture.calls.load(Ordering::Relaxed) - before, count);
    assert_eq!(peer.json("GET", &status, Value::Null, 200).await["id"], 0);
}

struct Peer(std::net::SocketAddr);

#[astering_agent_runtime::async_trait]
impl crate::ProviderConnector for Peer {
    async fn prepare(&self, method: Method, url: Url) -> Option<reqwest::RequestBuilder> {
        assert!(self.0.ip().is_loopback());
        assert_eq!(url.scheme(), "https");
        assert!(url.username().is_empty() && url.password().is_none() && url.fragment().is_none());
        let client = reqwest::Client::builder()
            .no_proxy()
            .redirect(reqwest::redirect::Policy::none())
            .build()
            .unwrap();
        Some(client.request(
            method,
            format!(
                "http://{}/{}{}",
                self.0,
                url.host_str()?,
                &url[url::Position::BeforePath..]
            ),
        ))
    }
}

async fn flow(db: &PgPool, options: PgConnectOptions) {
    let mock = Arc::new(Fixture::default());
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let router = Router::new().fallback(upstream).with_state(mock.clone());
    let serve = tokio::spawn(async move { axum::serve(listener, router).await.unwrap() });
    let temp = tempfile::tempdir().unwrap();
    let cfg = test_http::config(options, temp.path().into());
    let mut app = Application::assemble(cfg, db.clone()).unwrap();
    let config = &mut Arc::get_mut(&mut app.0).unwrap().migrations;
    config.transport = crate::Providers(Some(Arc::new(Peer(addr))));
    config.providers = [Provider::Microsoft, Provider::Todoist, Provider::Trello]
        .into_iter()
        .map(|provider| Config {
            provider,
            client: "synthetic".into(),
            secret: Zeroizing::new("fixture-secret".into()),
            callback: format!("https://example.test/migrate/{}", provider.name())
                .parse()
                .unwrap(),
        })
        .collect();
    let anonymous = Session {
        router: app.routes(),
        token: String::new(),
    };
    let owner = anonymous.login(db, "sourceowner").await;
    let peer = anonymous.login(db, "outsider").await;
    let run: i64 = sqlx::query_scalar(
        "INSERT INTO migration_status(user_id,migrator_name,started_at,active_user_id)
         SELECT id,'csv',clock_timestamp(),id FROM users WHERE username='sourceowner' RETURNING id",
    )
    .fetch_one(db)
    .await
    .unwrap();
    for provider in [Provider::Microsoft, Provider::Trello, Provider::Todoist] {
        let receipt = grant(&owner, &mock, provider).await;
        let route = format!("/migration/{}/migrate", provider.name());
        peer.json("POST", &route, receipt.clone(), 400).await;
        owner.json("POST", &route, receipt.clone(), 412).await;
        owner.json("POST", &route, receipt, 400).await;
    }
    assert_eq!(mock.calls.load(Ordering::Relaxed), 0);
    sqlx::query("DELETE FROM migration_status WHERE id=$1")
        .bind(run)
        .execute(db)
        .await
        .unwrap();
    mock.bad_page.store(true, Ordering::Release);
    execute(&owner, &peer, &mock, Provider::Microsoft, true).await;
    let n: i64 = sqlx::query_scalar("SELECT count(*) FROM projects")
        .fetch_one(db)
        .await
        .unwrap();
    assert_eq!(n, 0);
    mock.bad_page.store(false, Ordering::Release);
    for provider in [Provider::Microsoft, Provider::Trello, Provider::Todoist] {
        execute(&owner, &peer, &mock, provider, false).await;
    }
    let rows: Vec<(i64,String,String,String,bool,String)> =sqlx::query_as(
        "SELECT t.id,u.username,p.title,t.title,t.done,b.title FROM tasks t JOIN projects p ON t.project_id=p.id
         JOIN users u ON p.owner_id=u.id JOIN task_buckets tb ON t.id=tb.task_id JOIN buckets b ON b.id=tb.bucket_id ORDER BY t.id"
    ).fetch_all(db).await.unwrap();
    assert_eq!(rows.len(), 4);
    for ((id, user, proj, title, done, lane), (list, name, complete, bucket)) in
        rows.into_iter().zip([
            ("ms-plan", "准备仪器", false, None),
            ("ms-plan", "归档核验", true, None),
            ("trello-plan", "运送镜片", false, Some("已送达")),
            ("todoist-plan", "屏幕色彩", false, Some("校准")),
        ])
    {
        assert_eq!(user, "sourceowner");
        assert_eq!(
            (proj.as_str(), title.as_str(), done),
            (list, name, complete)
        );
        if let Some(expected) = bucket {
            assert_eq!(lane, expected)
        }
        let path = format!("/tasks/{id}");
        assert_eq!(
            owner.json("GET", &path, Value::Null, 200).await["title"],
            name
        );
        peer.json("GET", &path, Value::Null, 403).await;
    }
    serve.abort();
}

#[tokio::test]
#[ignore = "requires isolated .81 identity lab"]
async fn three_grants_import_tasks_via_the_http_routes() {
    test_http::isolated(flow).await
}
