mod deletion;
mod oauth;
mod openid;
use std::{env, net::SocketAddr};

use astering_identity::{Identity, IdentityConfig};
use axum::{
    Router,
    body::{Body, to_bytes},
    extract::ConnectInfo,
    http::{HeaderMap, Request, header},
};
use serde_json::{Value, json};
use sqlx::{
    PgPool,
    postgres::{PgConnectOptions, PgPoolOptions},
};
use tower::ServiceExt;
use uuid::Uuid;

const ORIGIN: &str = "https://accounts.example.test";
const INTENT: &str = "x-astering-account-intent";
const DEVICE: &str = "__Host-aster_device_accounts";
const REFRESH: &str = "vikunja_refresh_token";

struct Fixture {
    db: PgPool,
    app: Router,
    identity: Identity,
    schema: String,
}

fn config() -> IdentityConfig {
    let mut config = IdentityConfig::new(
        Uuid::new_v4().simple().to_string(),
        &format!("{ORIGIN}/app/"),
    )
    .unwrap();
    config.limits.credentials = 200;
    config.set_bcrypt_cost(4).unwrap();
    config
}

fn app(identity: &Identity) -> Router {
    Router::new()
        .nest("/api/v2", identity.router())
        .nest("/api/v1", identity.v1_router())
}

impl Fixture {
    // No implicit connection. Set DATABASE_URL to a disposable *.81 database
    // named identity. Use independent schemas, including independent sequences.
    async fn prepare() -> Self {
        let options: PgConnectOptions = env::var("DATABASE_URL")
            .expect("identity lab only")
            .parse()
            .unwrap();
        assert_eq!(options.get_database(), Some("identity"));
        let bootstrap = PgPool::connect_with(options.clone()).await.unwrap();
        let schema = format!("test_{}", Uuid::new_v4().simple());
        sqlx::QueryBuilder::<sqlx::Postgres>::new("CREATE SCHEMA ")
            .push(&schema)
            .build()
            .execute(&bootstrap)
            .await
            .unwrap();
        bootstrap.close().await;
        let db = PgPoolOptions::new()
            .max_connections(4)
            .connect_with(options.options([("search_path", schema.clone())]))
            .await
            .unwrap();
        for table in [
            "users",
            "sessions",
            "totp",
            "user_tokens",
            "oauth_codes",
            "projects",
            "project_views",
            "project_ancestors",
            "project_task_counters",
            "saved_filters",
            "buckets",
            "users_projects",
            "team_projects",
            "teams",
            "team_members",
            "link_shares",
            "aster_account_devices",
            "aster_remembered_accounts",
        ] {
            sqlx::QueryBuilder::<sqlx::Postgres>::new("CREATE TABLE ")
                .push(table)
                .push(" (LIKE public.")
                .push(table)
                .push(" INCLUDING ALL)")
                .build()
                .execute(&db)
                .await
                .unwrap();
        }
        for table in [
            "users",
            "totp",
            "aster_remembered_accounts",
            "user_tokens",
            "oauth_codes",
            "projects",
            "project_views",
            "saved_filters",
            "buckets",
            "users_projects",
            "team_projects",
            "teams",
            "team_members",
        ] {
            sqlx::QueryBuilder::<sqlx::Postgres>::new("CREATE SEQUENCE ")
                .push(table)
                .push("_seq")
                .build()
                .execute(&db)
                .await
                .unwrap();
            sqlx::QueryBuilder::<sqlx::Postgres>::new("ALTER TABLE ")
                .push(table)
                .push(" ALTER COLUMN id SET DEFAULT nextval('")
                .push(table)
                .push("_seq')")
                .build()
                .execute(&db)
                .await
                .unwrap();
        }
        let identity = Identity::new(db.clone(), config());
        Self {
            db,
            app: app(&identity),
            identity,
            schema,
        }
    }

    async fn finish(self) {
        sqlx::QueryBuilder::<sqlx::Postgres>::new("DROP SCHEMA ")
            .push(&self.schema)
            .push(" CASCADE")
            .build()
            .execute(&self.db)
            .await
            .unwrap();
        self.db.close().await;
    }

    async fn user(&self, name: &str) -> i64 {
        let password = bcrypt::hash(name, 4).unwrap();
        sqlx::query_scalar(
            "INSERT INTO users (username,email,issuer,password,created,updated)
             VALUES ($1,$2,'local',$3,now(),now()) RETURNING id",
        )
        .bind(name)
        .bind(format!("{name}@example.test"))
        .bind(password)
        .fetch_one(&self.db)
        .await
        .unwrap()
    }

    async fn login(&self, name: &str) -> Reply {
        request(
            &self.app,
            "POST",
            "/api/v2/login",
            Some(json!({
                "username":name,"password":name,"long_token":true
            })),
            &[],
        )
        .await
        .expect(200)
    }
}

struct Reply {
    status: u16,
    headers: HeaderMap,
    json: Value,
}

impl Reply {
    fn expect(self, status: u16) -> Self {
        assert_eq!(
            self.status,
            status,
            "error code {:?}",
            self.json.get("code")
        );
        self
    }
    fn error(self, status: u16, code: u32) {
        assert_eq!(self.expect(status).json["code"], code);
    }
    fn bearer(&self) -> String {
        format!("Bearer {}", self.json["token"].as_str().unwrap())
    }
    fn cookie(&self, name: &str) -> String {
        let prefix = format!("{name}=");
        self.cookies()
            .find(|c| c.starts_with(&prefix))
            .unwrap()
            .split(';')
            .next()
            .unwrap()
            .to_string()
    }
    fn cookies(&self) -> impl Iterator<Item = &str> {
        self.headers
            .get_all(header::SET_COOKIE)
            .iter()
            .map(|h| h.to_str().unwrap())
    }
    fn check_pair(&self) {
        assert_eq!(self.cookies().count(), 2);
        for version in [1, 2] {
            let path = format!("Path=/app/api/v{version}/user/token/refresh;");
            let c = self.cookies().find(|c| c.contains(&path)).unwrap();
            assert!(
                c.starts_with("vikunja_refresh_token=")
                    && c.contains("HttpOnly")
                    && c.contains("Secure")
            );
            assert!(c.contains("SameSite=Lax") && !c.contains("Domain="));
        }
    }
}

async fn request(
    app: &Router,
    method: &str,
    path: &str,
    json: Option<Value>,
    headers: &[(&str, &str)],
) -> Reply {
    let mut req = Request::builder()
        .method(method)
        .uri(path)
        .extension(ConnectInfo("127.0.0.1:8080".parse::<SocketAddr>().unwrap()))
        .header("content-type", "application/json")
        .header("user-agent", "identity-rust-test");
    for &(k, v) in headers {
        req = req.header(k, v);
    }
    let body = json.map_or_else(Body::empty, |value| Body::from(value.to_string()));
    let response = app.clone().oneshot(req.body(body).unwrap()).await.unwrap();
    let (parts, body) = response.into_parts();
    assert_eq!(parts.headers[header::CACHE_CONTROL], "no-store");
    let bytes = to_bytes(body, 1_000_000).await.unwrap();
    let json = if bytes.is_empty() {
        Value::Null
    } else {
        serde_json::from_slice(&bytes).unwrap()
    };
    Reply {
        status: parts.status.as_u16(),
        headers: parts.headers,
        json,
    }
}

async fn me(app: &Router, bearer: &str) -> Reply {
    request(
        app,
        "GET",
        "/api/v2/user",
        None,
        &[("authorization", bearer)],
    )
    .await
}

async fn renew(app: &Router, cookie: &str) -> Reply {
    request(
        app,
        "POST",
        "/api/v2/user/token/refresh",
        None,
        &[("cookie", cookie)],
    )
    .await
}

async fn device(
    app: &Router,
    action: &str,
    bearer: &str,
    cookie: &str,
    sid: Option<&str>,
) -> Reply {
    request(
        app,
        if action.is_empty() { "GET" } else { "POST" },
        &format!("/api/v2/user/account-sessions{action}"),
        sid.map(|id| json!({"session_id":id})),
        &[
            (INTENT, "manage"),
            ("origin", ORIGIN),
            ("authorization", bearer),
            ("cookie", cookie),
        ],
    )
    .await
}

#[tokio::test]
async fn validation_origin_and_rate_limits_before_db() {
    let pool = PgPoolOptions::new().connect_lazy_with(PgConnectOptions::new());
    let mut limits = config();
    limits.limits.credentials = 9;
    let app = app(&Identity::new(pool, limits));
    let path = "/api/v2/user/account-sessions";
    for headers in [
        vec![
            (INTENT, "manage"),
            ("origin", ORIGIN),
            ("sec-fetch-site", "cross-site"),
        ],
        vec![
            (INTENT, "manage"),
            ("origin", ORIGIN),
            ("referer", "https://sibling.example.test/"),
        ],
        vec![
            (INTENT, "manage"),
            ("origin", "https://accounts.example.test/old/.."),
        ],
        vec![(INTENT, "manage")],
        vec![(INTENT, "manage"), ("sec-fetch-site", "same-site")],
        vec![
            (INTENT, "manage"),
            ("origin", "https://sibling.example.test"),
        ],
        vec![
            (INTENT, "manage"),
            ("origin", ORIGIN),
            ("origin", "https://other.example.test"),
        ],
    ] {
        request(&app, "GET", path, None, &headers).await.expect(403);
    }
    request(
        &app,
        "GET",
        path,
        None,
        &[(INTENT, "manage"), ("sec-fetch-site", "same-origin")],
    )
    .await
    .expect(200);
    // The tenth directory request is denied. Even a rejected origin
    // consumes a slot, but no directory lookup drains the login limit.
    request(&app, "GET", path, None, &[]).await.expect(403);
    request(&app, "GET", path, None, &[]).await.expect(429);
    for _ in 0..8 {
        request(
            &app,
            "POST",
            "/api/v2/user/account-sessions/clear",
            None,
            &[],
        )
        .await
        .expect(403);
    }
    let sample = Uuid::new_v4().to_string();
    let invalid = request(
        &app,
        "POST",
        "/api/v2/login",
        Some(json!({"password":sample,"extra":false})),
        &[],
    )
    .await
    .expect(422);
    assert!(!invalid.json.to_string().contains(&sample));
    let limited = request(
        &app,
        "POST",
        "/api/v1/login",
        Some(json!({})),
        &[("x-forwarded-for", "203.0.113.1")],
    )
    .await
    .expect(429);
    assert!(limited.headers.contains_key(header::RETRY_AFTER));
    renew(&app, "").await.error(401, 16005);
    me(&app, "Bearer not-a-credential").await.error(401, 11);
}

#[tokio::test]
#[ignore = "requires isolated identity PostgreSQL .81 schema"]
async fn browser_session_rotation_and_credential_rechecks() {
    let f = Fixture::prepare().await;
    let id = f.user("alice").await;
    f.user("bob").await;
    request(
        &f.app,
        "POST",
        "/api/v2/login",
        Some(json!({"username":"alice","password":"wrong"})),
        &[],
    )
    .await
    .error(403, 1011);
    let login = f.login("alice").await;
    login.check_pair();
    let bearer = login.bearer();
    let cookie = login.cookie(REFRESH);
    let raw = cookie.split_once('=').unwrap().1;
    assert_eq!(raw.len(), 256);
    let stored: (String, String) =
        sqlx::query_as("SELECT token_hash,ip_address FROM sessions WHERE user_id=$1")
            .bind(id)
            .fetch_one(&f.db)
            .await
            .unwrap();
    assert_eq!(stored.0.len(), 64);
    assert_eq!(stored.1, "127.0.0.1");
    assert!(!login.json.to_string().contains(raw));
    let current = me(&f.app, &bearer).await.expect(200);
    assert_eq!(current.json["email"], "alice@example.test");
    assert_eq!(current.json["id"], id);
    assert_eq!(current.json["settings"]["timezone"], "GMT");
    assert_eq!(
        current.json["deletion_scheduled_at"],
        "0001-01-01T00:00:00Z"
    );
    let headers = [("authorization", bearer.as_str())];
    let legacy = request(&f.app, "GET", "/api/v1/user", None, &headers)
        .await
        .expect(200);
    assert!(legacy.json.get("email").is_none() && legacy.json.get("$schema").is_none());
    request(&f.app, "POST", "/api/v1/token/test", None, &headers)
        .await
        .expect(418);
    let (a, b) = tokio::join!(renew(&f.app, &cookie), renew(&f.app, &cookie));
    let (ok, failed) = if a.status == 200 { (a, b) } else { (b, a) };
    assert_eq!(ok.status, 200);
    assert_eq!(failed.status, 401);
    assert_eq!(failed.cookies().count(), 0);
    assert!(matches!(failed.json["code"].as_u64(), Some(16002 | 16004)));
    assert!(ok.cookie(REFRESH) != cookie);
    renew(&f.app, &cookie).await.error(401, 16002);
    let renewed = renew(&f.app, &ok.cookie(REFRESH)).await.expect(200);
    let fresh = renewed.bearer();
    let live = me(&f.app, &fresh).await.expect(200);
    assert_eq!(live.json, current.json);
    let page = request(
        &f.app,
        "GET",
        "/api/v2/user/sessions?per_page=1000",
        None,
        &headers,
    )
    .await
    .expect(200);
    assert_eq!(page.json["per_page"], 50);
    assert_eq!(page.json["total"], 1);
    assert!(!page.json.to_string().contains("token"));
    let sid = page.json["items"][0]["id"].as_str().unwrap();
    let bob = f.login("bob").await.bearer();
    request(
        &f.app,
        "DELETE",
        &format!("/api/v2/user/sessions/{sid}"),
        None,
        &[("authorization", &bob)],
    )
    .await
    .expect(403);
    let mut auth = HeaderMap::new();
    auth.insert(header::AUTHORIZATION, bearer.parse().unwrap());
    let actor = f.identity.authenticate(&auth).await.unwrap();
    let logout = request(&f.app, "POST", "/api/v2/logout", None, &headers)
        .await
        .expect(200);
    logout.check_pair();
    assert!(logout.cookies().all(|c| c.contains("Max-Age=0")));
    assert!(f.identity.begin_authorized(&actor).await.is_err());
    me(&f.app, &fresh).await.error(401, 11);
    me(&f.app, &bob).await.expect(200);
    renew(&f.app, &renewed.cookie(REFRESH))
        .await
        .error(401, 16002);
    f.finish().await;
}

#[tokio::test]
#[ignore = "requires isolated identity PostgreSQL .81 schema"]
async fn remember_switch_forget_and_revoke() {
    let f = Fixture::prepare().await;
    let mut cookie = String::new();
    let mut sids = vec![];
    let mut sessions = vec![];
    for i in 0..6 {
        let name = format!("user{i}");
        f.user(&name).await;
        let login = f.login(&name).await;
        let remembered = device(&f.app, "/remember", &login.bearer(), &cookie, None).await;
        if i == 5 {
            remembered.expect(409);
            break;
        }
        let remembered = remembered.expect(200);
        assert!(remembered.cookies().all(|c| c.contains("Path=/;")
            && c.contains("Secure")
            && c.contains("HttpOnly")
            && !c.contains("Domain")));
        assert!(!remembered.json.to_string().contains("email"));
        assert!(!remembered.json.to_string().contains("is_admin"));
        let device_credential = remembered.cookie(DEVICE);
        assert!(cookie.is_empty() || cookie == device_credential);
        cookie = device_credential;
        sids.push(
            remembered.json["accounts"][i]["session_id"]
                .as_str()
                .unwrap()
                .to_owned(),
        );
        sessions.push(login);
    }
    let accounts = device(&f.app, "", "", "", None).await.expect(200);
    assert_eq!(accounts.json["accounts"], json!([]));
    let foreign = device(&f.app, "/switch", "", "", Some(&sids[0]))
        .await
        .expect(401);
    assert_eq!(foreign.cookies().count(), 0);
    let selected = device(&f.app, "/switch", "", &cookie, Some(&sids[0]))
        .await
        .expect(200);
    selected.check_pair();
    renew(&f.app, &sessions[0].cookie(REFRESH))
        .await
        .error(401, 16002);
    let user = me(&f.app, &selected.bearer()).await.expect(200);
    assert_eq!(user.json["username"], "user0");
    let renew = renew(&f.app, &selected.cookie(REFRESH)).await.expect(200);
    device(&f.app, "/switch", "", &cookie, Some(&sids[1]))
        .await
        .expect(200);
    device(&f.app, "/forget", "", &cookie, Some(""))
        .await
        .expect(422);
    device(&f.app, "/forget", "", &cookie, Some(&sids[0]))
        .await
        .expect(204);
    me(&f.app, &renew.bearer()).await.expect(401);
    device(&f.app, "/switch", "", &cookie, Some(&sids[0]))
        .await
        .expect(401);
    let replacement = f.login("user1").await;
    device(&f.app, "/remember", &replacement.bearer(), &cookie, None)
        .await
        .expect(200);
    me(&f.app, &sessions[1].bearer()).await.expect(401);
    device(&f.app, "/switch", "", &cookie, Some(&sids[1]))
        .await
        .expect(401);
    sqlx::query("UPDATE users SET status=2 WHERE username='user2'")
        .execute(&f.db)
        .await
        .unwrap();
    me(&f.app, &sessions[2].bearer()).await.expect(401);
    let disabled = device(&f.app, "/switch", "", &cookie, Some(&sids[2]))
        .await
        .expect(412);
    assert_eq!(disabled.cookies().count(), 0);
    let current = device(&f.app, "", "", &cookie, None).await.expect(200);
    assert_eq!(current.json["accounts"].as_array().unwrap().len(), 3);
    device(&f.app, "/clear", "", &cookie, None)
        .await
        .expect(204);
    me(&f.app, &replacement.bearer()).await.expect(401);
    f.finish().await;
}

#[tokio::test]
#[ignore = "requires isolated identity PostgreSQL .81 schema"]
async fn mfa_gate_status_and_expiration() {
    let f = Fixture::prepare().await;
    let id = f.user("mfa").await;
    let first = f.login("mfa").await;
    let secret = totp_rs::Secret::from(Uuid::new_v4().simple().to_string().as_bytes());
    sqlx::query("INSERT INTO totp(user_id,secret,enabled) VALUES ($1,$2,true)")
        .bind(id)
        .bind(secret.to_base32())
        .execute(&f.db)
        .await
        .unwrap();
    let verifier = totp_rs::Builder::new().with_secret(secret).build().unwrap();
    let code = verifier.generate_current().to_string();
    let login = |pass: &str| {
        request(
            &f.app,
            "POST",
            "/api/v2/login",
            Some(json!({"username":"mfa@example.test","password":"mfa","totp_passcode":pass})),
            &[],
        )
    };
    login("").await.error(412, 1017);
    login(&code).await.expect(200);
    login(&code).await.error(412, 1039);
    sqlx::query("UPDATE sessions SET last_active = now() - INTERVAL '1 year' WHERE user_id=$1")
        .bind(id)
        .execute(&f.db)
        .await
        .unwrap();
    let expired = renew(&f.app, &first.cookie(REFRESH)).await.expect(401);
    expired.check_pair();
    expired.error(401, 16003);
    for _ in 0..10 {
        login("invalid").await.error(412, 1017);
    }
    login(&code).await.error(412, 1040);
    let locked: i32 = sqlx::query_scalar("SELECT status FROM users WHERE id=$1")
        .bind(id)
        .fetch_one(&f.db)
        .await
        .unwrap();
    assert_eq!(locked, 3);
    f.finish().await;
}

#[tokio::test]
async fn local_switch_and_form_rejection() {
    let mut cfg = config();
    cfg.local_enabled = false;
    let pool = PgPoolOptions::new().connect_lazy_with(PgConnectOptions::new());
    let app = app(&Identity::new(pool, cfg));
    for v in [1, 2] {
        let prefix = format!("/api/v{v}");
        let resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri(format!("{prefix}/login"))
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), 404);
        request(
            &app,
            "POST",
            &format!("{prefix}/user/token/refresh"),
            None,
            &[(
                "content-type",
                "application/x-www-form-urlencoded; charset=UTF-8",
            )],
        )
        .await
        .expect(415);
    }
}

#[tokio::test]
#[ignore = "requires isolated identity PostgreSQL .81 schema"]
async fn register_initial_layout_and_concurrent_collision() {
    let f = Fixture::prepare().await;
    let mut cfg = config();
    cfg.registration_enabled = true;
    let enabled = app(&Identity::new(f.db.clone(), cfg));
    let payload = |name: &str| json!({"username":name,"email":"member@example.test","password":"testing-new-credential","language":"zh-CN"});
    let route = "/api/v2/register";
    request(&f.app, "POST", route, Some(payload("closed")), &[])
        .await
        .expect(404);
    request(&enabled, "POST", route, Some(payload("bot-invalid")), &[])
        .await
        .error(400, 1026);
    let mut data = payload("invalid");
    data["password"] = json!("密".repeat(25));
    request(&enabled, "POST", route, Some(data), &[])
        .await
        .expect(422);
    let attempt = |name: &str| request(&enabled, "POST", route, Some(payload(name)), &[]);
    let (a, b) = tokio::join!(attempt("alfa"), attempt("bravo"));
    let (created, collision) = if a.status == 201 { (a, b) } else { (b, a) };
    collision.error(400, 1002);
    let created = created.expect(201);
    assert!(created.json.get("email").is_none() && created.json.get("password").is_none());
    let counts:(i64,i64,i64,i64,i64,i64,i64)=sqlx::query_as(
        "SELECT (SELECT count(*) FROM users WHERE NOT is_admin AND issuer='local' AND language='zh-CN'),
          (SELECT count(*) FROM projects p JOIN users u ON p.owner_id=u.id AND p.id=u.default_project_id),
          (SELECT count(*) FROM project_ancestors WHERE ancestor_id=project_id AND depth=0),
          (SELECT count(*) FROM project_task_counters WHERE last_index=0),
          (SELECT count(*) FROM project_views),
          (SELECT count(*) FROM buckets),
          (SELECT count(*) FROM project_views v JOIN saved_filters f ON -1-f.id=v.project_id
              JOIN buckets b ON b.project_view_id=v.id AND b.id=v.done_bucket_id AND b.title='Done')")
        .fetch_one(&f.db).await.unwrap();
    assert_eq!(counts, (1, 1, 1, 1, 8, 6, 1));
    let user = created.json["username"].as_str().unwrap();
    let mut duplicate = payload(user);
    duplicate["email"] = json!("other@example.test");
    request(&enabled, "POST", route, Some(duplicate), &[])
        .await
        .error(400, 1001);
    f.finish().await;
}

#[tokio::test]
#[ignore = "requires isolated identity PostgreSQL .81 schema"]
async fn password_change_reauth_budget_and_revocation() {
    let f = Fixture::prepare().await;
    f.user("first-user").await;
    f.user("another-user").await;
    let first = f.login("first-user").await;
    let other = f.login("another-user").await;
    let second = f.login("first-user").await;
    let account = device(&f.app, "/remember", &second.bearer(), "", None)
        .await
        .expect(200);
    let dev = account.cookie(DEVICE);
    let change = |old: &str| json!({"old_password":old,"new_password":"valid-new-password"});
    let route = "/api/v2/user/password";
    for _ in 0..10 {
        request(
            &f.app,
            "POST",
            route,
            Some(change("incorrect")),
            &[("authorization", &other.bearer())],
        )
        .await
        .error(403, 1011);
    }
    request(
        &f.app,
        "POST",
        route,
        Some(change("another-user")),
        &[("authorization", &other.bearer())],
    )
    .await
    .error(429, 1041);
    let auth = first.bearer();
    let hdr = [("authorization", auth.as_str())];
    let update = || request(&f.app, "POST", route, Some(change("first-user")), &hdr);
    let (a, b) = tokio::join!(update(), update());
    let mut results = [a.status, b.status];
    results.sort();
    assert_eq!(results, [200, 401]);
    for session in [first, second] {
        me(&f.app, &session.bearer()).await.error(401, 11);
        renew(&f.app, &session.cookie(REFRESH))
            .await
            .error(401, 16002);
    }
    let remembered = device(&f.app, "", "", &dev, None).await.expect(200);
    assert_eq!(remembered.json["accounts"], json!([]));
    me(&f.app, &other.bearer()).await.expect(200);
    request(
        &f.app,
        "POST",
        "/api/v2/login",
        Some(json!({"username":"first-user","password":"valid-new-password"})),
        &[],
    )
    .await
    .expect(200);
    f.finish().await;
}

#[tokio::test]
#[ignore = "requires isolated identity PostgreSQL .81 schema"]
async fn confirmation_email_swap_and_single_use_recovery() {
    use astering_identity::Notice;
    let mut f = Fixture::prepare().await;
    let mut cfg = config();
    cfg.registration_enabled = true;
    let (sender, mut mail) = tokio::sync::mpsc::channel(10);
    cfg.enable_account_mail(sender);
    f.app = app(&Identity::new(f.db.clone(), cfg));
    let register = json!({"username":"one-user","password":"one-user","email":"old@example.test"});
    request(&f.app, "POST", "/api/v2/register", Some(register), &[])
        .await
        .expect(201);
    request(
        &f.app,
        "POST",
        "/api/v2/login",
        Some(json!({"username":"one-user","password":"one-user"})),
        &[],
    )
    .await
    .error(412, 1012);
    let confirmation = |mail: &mut tokio::sync::mpsc::Receiver<astering_identity::AccountMail>,
                        new: bool| {
        let msg = mail.try_recv().unwrap();
        let Notice::Confirmation { link, registration } = msg.notice else {
            panic!("expected confirmation")
        };
        assert_eq!(registration, new);
        assert!(link.starts_with(&format!("{ORIGIN}/app/#userEmailConfirm=")));
        link.split_once('=').unwrap().1.to_owned()
    };
    let token = confirmation(&mut mail, true);
    let confirm = |raw: &str| {
        request(
            &f.app,
            "POST",
            "/api/v2/user/confirm",
            Some(json!({"token":raw})),
            &[],
        )
    };
    confirm(&token).await.expect(200);
    confirm(&token).await.error(412, 1010);
    let session = f.login("one-user").await;
    let bearer = session.bearer();
    let headers = [("authorization", bearer.as_str())];
    let request_reset = |addr: &str| {
        request(
            &f.app,
            "POST",
            "/api/v2/user/password/token",
            Some(json!({"email":addr})),
            &[],
        )
    };
    let read_reset = |mail: &mut tokio::sync::mpsc::Receiver<astering_identity::AccountMail>| {
        let msg = mail.try_recv().unwrap();
        let Notice::Reset { link } = msg.notice else {
            panic!("expected reset")
        };
        link.split_once('=').unwrap().1.to_owned()
    };
    let reset = |token: &str| {
        request(
            &f.app,
            "POST",
            "/api/v2/user/password/reset",
            Some(json!({"token":token,"new_password":"new-credential"})),
            &[],
        )
    };
    request_reset("old@example.test").await.expect(200);
    let old = read_reset(&mut mail);
    let change = json!({"password":"one-user","new_email":"new@example.test"});
    request(
        &f.app,
        "PUT",
        "/api/v2/user/settings/email",
        Some(change),
        &headers,
    )
    .await
    .expect(200);
    let link = confirmation(&mut mail, false);
    assert!(matches!(
        mail.try_recv().unwrap().notice,
        Notice::ChangeRequested { .. }
    ));
    let before = me(&f.app, &bearer).await.expect(200);
    assert_eq!(before.json["email"], "old@example.test");
    assert_eq!(before.json["pending_email"], "new@example.test");
    request(
        &f.app,
        "POST",
        "/api/v2/user/settings/email/resend",
        None,
        &headers,
    )
    .await
    .error(429, 1036);
    confirm(&link).await.expect(200);
    let after = me(&f.app, &bearer).await.expect(200);
    assert_eq!(after.json["email"], "new@example.test");
    assert!(after.json.get("pending_email").is_none());
    reset(&old).await.error(412, 1009);
    request_reset("new@example.test").await.expect(200);
    let expired = read_reset(&mut mail);
    sqlx::query("UPDATE user_tokens SET created=now()-INTERVAL '25 hours'")
        .execute(&f.db)
        .await
        .unwrap();
    reset(&expired).await.error(412, 1009);
    request_reset("new@example.test").await.expect(200);
    let reset_token = read_reset(&mut mail);
    sqlx::query("UPDATE users SET status=3")
        .execute(&f.db)
        .await
        .unwrap();
    let (a, b) = tokio::join!(reset(&reset_token), reset(&reset_token));
    let mut results = [a.status, b.status];
    results.sort();
    assert_eq!(results, [200, 412]);
    assert!(matches!(
        mail.try_recv().unwrap().notice,
        Notice::PasswordChanged
    ));
    me(&f.app, &bearer).await.error(401, 11);
    request(
        &f.app,
        "POST",
        "/api/v2/login",
        Some(json!({"username":"new@example.test","password":"new-credential"})),
        &[],
    )
    .await
    .expect(200);
    f.finish().await;
}

#[tokio::test]
#[ignore = "requires isolated identity PostgreSQL .81 schema"]
async fn enrollment_qr_replay_activation_and_disable() {
    let f = Fixture::prepare().await;
    f.user("sample-user").await;
    f.user("someone-else").await;
    let first = f.login("sample-user").await;
    let second = f.login("sample-user").await;
    let unrelated = f.login("someone-else").await;
    let path = "/api/v2/user/settings/totp";
    let enrollment = "/api/v2/user/settings/totp/enroll";
    let qr = "/api/v2/user/settings/totp/qrcode";
    let bearer = first.bearer();
    let headers = [("authorization", bearer.as_str())];
    request(&f.app, "GET", path, None, &headers)
        .await
        .error(412, 1016);
    request(
        &f.app,
        "POST",
        enrollment,
        Some(json!({"password":"wrong"})),
        &headers,
    )
    .await
    .error(403, 1011);
    let enroll = || {
        request(
            &f.app,
            "POST",
            enrollment,
            Some(json!({"password":"sample-user"})),
            &headers,
        )
    };
    let setup = enroll().await.expect(200);
    enroll().await.error(412, 1015);
    assert_eq!(setup.json["enabled"], false);
    assert!(
        setup.json["$schema"]
            .as_str()
            .unwrap()
            .ends_with("/TOTP.json")
    );
    let uri = setup.json["url"].as_str().unwrap();
    assert!(uri.starts_with("otpauth://totp/Astering:") && uri.contains("issuer=Astering"));
    request(
        &f.app,
        "GET",
        qr,
        None,
        &[("authorization", &unrelated.bearer())],
    )
    .await
    .error(412, 1016);
    let image = f
        .app
        .clone()
        .oneshot(
            Request::builder()
                .method("GET")
                .uri(qr)
                .header("authorization", &bearer)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(image.status(), 200);
    assert_eq!(image.headers()[header::CONTENT_TYPE], "image/jpeg");
    assert_eq!(image.headers()[header::CACHE_CONTROL], "no-store");
    let bytes = to_bytes(image.into_body(), 1_000_000).await.unwrap();
    let pixels = jpeg_decoder::Decoder::new(bytes.as_ref()).decode().unwrap();
    let decoded = quircs::Quirc::default()
        .identify(300, 300, &pixels)
        .next()
        .unwrap()
        .unwrap()
        .decode()
        .unwrap();
    assert!(decoded.payload == uri.as_bytes());
    let verifier = totp_rs::Builder::new()
        .with_secret(
            totp_rs::Secret::try_from_base32(setup.json["secret"].as_str().unwrap()).unwrap(),
        )
        .build()
        .unwrap();
    let now = || chrono::Utc::now().timestamp().unsigned_abs();
    // Exercise all three skew slots without relying on a particular wall-clock phase.
    let wait = verifier.next_step_current() - now();
    if wait < 3 {
        tokio::time::sleep(std::time::Duration::from_secs(wait + 1)).await
    }
    let start = now();
    let previous = verifier.generate(start - 30).to_string();
    let current = verifier.generate(start).to_string();
    let next = verifier.generate(start + 30).to_string();
    let enable = |pass: &str| {
        request(
            &f.app,
            "POST",
            "/api/v2/user/settings/totp/enable",
            Some(json!({"password":"sample-user","passcode":pass})),
            &headers,
        )
    };
    enable("not-valid").await.error(412, 1017);
    let (a, b) = tokio::join!(enable(&previous), enable(&previous));
    let mut codes = [a.status, b.status];
    codes.sort();
    // Activating a factor revokes every existing SID. Even a concurrent
    // activation that has already verified the password must recheck it.
    assert_eq!(codes, [200, 401]);
    me(&f.app, &bearer).await.error(401, 11);
    renew(&f.app, &second.cookie(REFRESH))
        .await
        .error(401, 16002);
    me(&f.app, &unrelated.bearer()).await.expect(200);
    let login = |pass: &str| {
        request(
            &f.app,
            "POST",
            "/api/v2/login",
            Some(json!({"username":"sample-user","password":"sample-user","totp_passcode":pass})),
            &[],
        )
    };
    login(&previous).await.error(412, 1039);
    let session = login(&current).await.expect(200);
    let credential = session.bearer();
    let headers = [("authorization", credential.as_str())];
    let status = request(&f.app, "GET", path, None, &headers)
        .await
        .expect(200);
    assert!(
        status.json["secret"] == "" && status.json["url"] == "" && status.json["enabled"] == true
    );
    request(&f.app, "GET", qr, None, &headers)
        .await
        .error(403, 1037);
    let disable = |code: &str| {
        request(
            &f.app,
            "POST",
            "/api/v2/user/settings/totp/disable",
            Some(json!({"password":"sample-user","totp_passcode":code})),
            &headers,
        )
    };
    disable(&current).await.error(412, 1039);
    disable("").await.error(412, 1017);
    disable(&next).await.expect(200);
    request(&f.app, "GET", path, None, &headers)
        .await
        .error(412, 1016);
    f.login("sample-user").await;
    f.finish().await;
}

#[tokio::test]
#[ignore = "requires isolated identity PostgreSQL .81 schema"]
async fn sweep_is_bounded_and_skips_locked_rows() {
    use astering_identity::Expired;
    let f = Fixture::prepare().await;
    let uid = f.user("sweep-user").await;
    let active = f.login("sweep-user").await;
    let remembered = device(&f.app, "/remember", &active.bearer(), "", None)
        .await
        .expect(200);
    let stale = f.login("sweep-user").await;
    let sid = remembered.json["accounts"][0]["session_id"]
        .as_str()
        .unwrap();
    sqlx::query("UPDATE sessions SET last_active=now()-INTERVAL '5 days',is_long_session=(id=$1)")
        .bind(sid)
        .execute(&f.db)
        .await
        .unwrap();
    sqlx::query("UPDATE aster_account_devices SET expires=now()-INTERVAL '1 hour'")
        .execute(&f.db)
        .await
        .unwrap();
    sqlx::query(
        "INSERT INTO user_tokens(user_id,token,kind,created)
        SELECT $1,'not-a-credential',i,now()-INTERVAL '25 hours' FROM generate_series(1,4) AS i",
    )
    .bind(uid)
    .execute(&f.db)
    .await
    .unwrap();
    let mut tx = f.db.begin().await.unwrap();
    sqlx::query("SELECT id FROM sessions WHERE NOT is_long_session FOR UPDATE")
        .execute(&mut *tx)
        .await
        .unwrap();
    let clean = f.identity.cleanup_expired(1).await.unwrap();
    assert_eq!(
        clean,
        Expired {
            sessions: 0,
            devices: 1,
            bindings: 1,
            grants: 0,
            proofs: 1
        }
    );
    tx.rollback().await.unwrap();
    let clean = f.identity.cleanup_expired(20).await.unwrap();
    assert_eq!(
        clean,
        Expired {
            sessions: 1,
            devices: 0,
            bindings: 0,
            grants: 0,
            proofs: 1
        }
    );
    assert_eq!(
        f.identity.cleanup_expired(2).await.unwrap(),
        Expired::default()
    );
    renew(&f.app, &stale.cookie(REFRESH))
        .await
        .error(401, 16002);
    renew(&f.app, &active.cookie(REFRESH)).await.expect(200);
    let kinds: Vec<i32> = sqlx::query_scalar("SELECT kind FROM user_tokens ORDER BY kind")
        .fetch_all(&f.db)
        .await
        .unwrap();
    assert_eq!(kinds, [2, 4]);
    sqlx::query("UPDATE users SET pending_email='other@example.test'")
        .execute(&f.db)
        .await
        .unwrap();
    assert_eq!(f.identity.cleanup_expired(2).await.unwrap().proofs, 1);
    f.finish().await;
}

#[tokio::test]
#[ignore = "requires isolated identity PostgreSQL .81 schema"]
async fn mail_rollback_resend_and_cancel() {
    let f = Fixture::prepare().await;
    let mut cfg = config();
    cfg.registration_enabled = true;
    cfg.mailer_enabled = true;
    let disconnected = app(&Identity::new(f.db.clone(), cfg));
    request(
        &disconnected,
        "POST",
        "/api/v2/register",
        Some(json!({
            "username":"blocked-user","password":"blocked-user","email":"a@example.test"
        })),
        &[],
    )
    .await
    .expect(503);
    assert_eq!(
        sqlx::query_scalar::<_, i64>("SELECT count(*) FROM users")
            .fetch_one(&f.db)
            .await
            .unwrap(),
        0
    );
    let id = f.user("new-user").await;
    sqlx::query("UPDATE users SET pending_email='new.address@example.test' WHERE id=$1")
        .bind(id)
        .execute(&f.db)
        .await
        .unwrap();
    let mut cfg = config();
    let (sender, mut receiver) = tokio::sync::mpsc::channel(3);
    cfg.enable_account_mail(sender);
    let enabled = app(&Identity::new(f.db.clone(), cfg));
    let login = request(
        &enabled,
        "POST",
        "/api/v2/login",
        Some(json!({"username":"new-user","password":"new-user"})),
        &[],
    )
    .await
    .expect(200);
    let path = "/api/v2/user/settings/email";
    let resend = "/api/v2/user/settings/email/resend";
    let bearer = login.bearer();
    let headers = [("authorization", bearer.as_str())];
    request(&enabled, "POST", resend, None, &headers)
        .await
        .expect(200);
    let msg = receiver.try_recv().unwrap();
    let astering_identity::Notice::Confirmation { link, .. } = msg.notice else {
        panic!("expected confirmation")
    };
    let raw = link.split_once('=').unwrap().1;
    request(&enabled, "DELETE", path, None, &headers)
        .await
        .expect(200);
    request(&enabled, "DELETE", path, None, &headers)
        .await
        .error(412, 1035);
    request(&enabled, "POST", resend, None, &headers)
        .await
        .error(412, 1035);
    request(
        &enabled,
        "POST",
        "/api/v2/user/confirm",
        Some(json!({"token":raw})),
        &[],
    )
    .await
    .error(412, 1010);
    let profile = me(&enabled, &bearer).await.expect(200);
    assert_eq!(profile.json["email"], "new-user@example.test");
    assert!(profile.json.get("pending_email").is_none());

    request(
        &enabled,
        "PUT",
        path,
        Some(json!({"password":"new-user","new_email":"raced@example.test"})),
        &headers,
    )
    .await
    .error(429, 1036);

    // Independent user, same service instance. The previous user's cooldown
    // remains intact and does not interfere with this race.
    f.user("email-race").await;
    let bearer = request(
        &enabled,
        "POST",
        "/api/v2/login",
        Some(json!({"username":"email-race","password":"email-race"})),
        &[],
    )
    .await
    .expect(200)
    .bearer();
    let headers = [("authorization", bearer.as_str())];
    request(
        &enabled,
        "PUT",
        path,
        Some(json!({"password":"email-race","new_email":"raced@example.test"})),
        &headers,
    )
    .await
    .expect(200);
    let astering_identity::Notice::Confirmation { link, .. } = receiver.try_recv().unwrap().notice
    else {
        panic!("expected confirmation")
    };
    let token = link.split_once('=').unwrap().1;
    let confirm = || {
        request(
            &enabled,
            "POST",
            "/api/v2/user/confirm",
            Some(json!({"token":token})),
            &[],
        )
    };
    let (applied, removed) =
        tokio::join!(confirm(), request(&enabled, "DELETE", path, None, &headers));
    let expected = match (applied.status, removed.status) {
        (200, 412) => "raced@example.test",
        (412, 200) => "email-race@example.test",
        statuses => panic!("concurrent email confirmation and cancellation: {statuses:?}"),
    };
    let profile = me(&enabled, &bearer).await.expect(200);
    assert_eq!(profile.json["email"], expected);
    assert!(profile.json.get("pending_email").is_none());
    confirm().await.error(412, 1010);
    f.finish().await;
}

#[tokio::test]
#[ignore = "requires isolated identity PostgreSQL .81 schema"]
async fn token_guards_owner_revocation_and_offline_account() {
    let f = Fixture::prepare().await;
    let uid = f.user("account").await;
    let first = f.login("account").await;
    let second = f.login("account").await;
    let credential = first.bearer();
    let headers = [("authorization", credential.as_str())];
    let path = "/api/v2/token/test";
    for method in ["GET", "POST"] {
        request(&f.app, method, path, None, &headers)
            .await
            .expect(200);
        request(&f.app, method, path, None, &[])
            .await
            .error(401, 11);
    }
    request(&f.app, "GET", path, None, &[headers[0], headers[0]])
        .await
        .error(401, 11);
    let alternative = app(&Identity::new(f.db.clone(), config()));
    request(&alternative, "POST", path, None, &headers)
        .await
        .error(401, 11);
    sqlx::query("UPDATE users SET is_admin=true WHERE id=$1")
        .bind(uid)
        .execute(&f.db)
        .await
        .unwrap();
    assert_eq!(
        me(&f.app, &credential).await.expect(200).json["is_admin"],
        true
    );
    sqlx::query("UPDATE users SET is_admin=false WHERE id=$1")
        .bind(uid)
        .execute(&f.db)
        .await
        .unwrap();
    assert_eq!(
        me(&f.app, &credential).await.expect(200).json["is_admin"],
        false
    );
    let mut hm = HeaderMap::new();
    hm.insert(header::AUTHORIZATION, second.bearer().parse().unwrap());
    let actor = f.identity.authenticate(&hm).await.unwrap();
    let route = format!("/api/v2/user/sessions/{}", actor.session_id());
    request(&f.app, "DELETE", &route, None, &headers)
        .await
        .expect(204);
    request(&f.app, "DELETE", &route, None, &headers)
        .await
        .error(404, 16001);
    assert!(f.identity.begin_authorized(&actor).await.is_err());
    me(&f.app, &second.bearer()).await.error(401, 11);
    me(&f.app, &credential).await.expect(200);
    sqlx::query("UPDATE users SET status=2 WHERE id=$1")
        .bind(uid)
        .execute(&f.db)
        .await
        .unwrap();
    request(&f.app, "POST", path, None, &headers)
        .await
        .error(401, 11);
    renew(&f.app, &first.cookie(REFRESH)).await.error(412, 1020);
    sqlx::query("UPDATE users SET status=0,bot_owner_id=1 WHERE id=$1")
        .bind(uid)
        .execute(&f.db)
        .await
        .unwrap();
    request(
        &f.app,
        "POST",
        "/api/v2/login",
        Some(json!({"username":"account","password":"account"})),
        &[],
    )
    .await
    .error(412, 1031);
    f.finish().await;
}

#[tokio::test]
#[ignore = "requires isolated identity PostgreSQL .81 schema"]
async fn preferences_lock_merge_and_default_acl() {
    let f = Fixture::prepare().await;
    let user = f.user("pref-user").await;
    let owner = f.user("other-user").await;
    let project: i64 = sqlx::query_scalar(
        "INSERT INTO projects(title,owner_id,created,updated)
        VALUES('restricted',$1,now(),now()) RETURNING id",
    )
    .bind(owner)
    .fetch_one(&f.db)
    .await
    .unwrap();
    sqlx::query("INSERT INTO project_ancestors(ancestor_id,project_id,depth) VALUES($1,$1,0)")
        .bind(project)
        .execute(&f.db)
        .await
        .unwrap();
    let bearer = f.login("pref-user").await.bearer();
    let auth = [("authorization", bearer.as_str())];
    let path = "/api/v2/user/settings/general";
    let patch = |data| request(&f.app, "PATCH", path, Some(data), &auth);
    let read = || request(&f.app, "GET", path, None, &auth);
    request(&f.app, "GET", "/api/v2/user/timezones", None, &[])
        .await
        .expect(401);
    let tz = request(&f.app, "GET", "/api/v2/user/timezones", None, &auth)
        .await
        .expect(200);
    assert!(
        tz.json
            .as_array()
            .unwrap()
            .iter()
            .any(|z| z == "Asia/Shanghai")
    );
    patch(json!({"timezone":"unknown/timezone"}))
        .await
        .error(400, 1025);
    patch(json!({"week_start":7})).await.expect(422);
    patch(json!({"overdue_tasks_reminders_time":"24:00"}))
        .await
        .error(422, 2002);
    patch(json!({"is_admin":true})).await.expect(422);
    let make_default = || patch(json!({"default_project_id":project}));
    make_default().await.error(400, 3017);
    sqlx::query("INSERT INTO users_projects(project_id,user_id,permission,created,updated) VALUES($1,$2,0,now(),now())")
        .bind(project).bind(user).execute(&f.db).await.unwrap();
    make_default().await.error(400, 3017);
    sqlx::query("UPDATE users_projects SET permission=1")
        .execute(&f.db)
        .await
        .unwrap();
    sqlx::query("UPDATE projects SET is_archived=true")
        .execute(&f.db)
        .await
        .unwrap();
    make_default().await.error(400, 3017);
    sqlx::query("UPDATE projects SET is_archived=false")
        .execute(&f.db)
        .await
        .unwrap();
    make_default().await.expect(200);
    sqlx::query("DELETE FROM users_projects")
        .execute(&f.db)
        .await
        .unwrap();
    patch(
        json!({"name":"合成账号","timezone":"Asia/Shanghai","extra_settings_links":{"x":1},
        "frontend_settings":{"first":true,"nested":{"a":1,"b":false}}}),
    )
    .await
    .expect(200);
    let (a, b) = tokio::join!(
        patch(json!({"frontend_settings":{"nested":{"a":null,"c":3}}})),
        patch(json!({"frontend_settings":{"other":[1,2,3]}}))
    );
    a.expect(200);
    b.expect(200);
    let mut current = read().await.expect(200).json;
    assert_eq!(
        current["frontend_settings"],
        json!({"first":true,"nested":{"b":false,"c":3},"other":[1,2,3]})
    );
    assert_eq!(current["timezone"], "Asia/Shanghai");
    assert_eq!(current["default_project_id"], project);
    assert!(current["extra_settings_links"].is_null());
    current["frontend_settings"] = json!({"replacement":"x".repeat(22000)});
    request(&f.app, "PUT", path, Some(current.clone()), &auth)
        .await
        .expect(200);
    assert_eq!(read().await.expect(200).json, current);
    let provider = "/api/v2/user/settings/avatar/provider";
    request(
        &f.app,
        "PUT",
        provider,
        Some(json!({"avatar_provider":"unknown"})),
        &auth,
    )
    .await
    .error(412, 1018);
    request(
        &f.app,
        "PUT",
        provider,
        Some(json!({"avatar_provider":"marble"})),
        &auth,
    )
    .await
    .expect(200);
    request(
        &f.app,
        "PATCH",
        provider,
        Some(json!({"avatar_provider":"initials"})),
        &auth,
    )
    .await
    .expect(200);
    assert_eq!(
        request(&f.app, "GET", provider, None, &auth)
            .await
            .expect(200)
            .json["avatar_provider"],
        "initials"
    );
    sqlx::query("DELETE FROM sessions")
        .execute(&f.db)
        .await
        .unwrap();
    patch(json!({"name":"expired"})).await.expect(401);
    assert_eq!(
        sqlx::query_scalar::<_, String>("SELECT name FROM users WHERE id=$1")
            .bind(user)
            .fetch_one(&f.db)
            .await
            .unwrap(),
        "合成账号"
    );
    f.finish().await;
}

#[tokio::test]
#[ignore = "requires isolated identity PostgreSQL .81 schema"]
async fn invitation_routes_preserve_unlicensed_baseline() {
    let f = Fixture::prepare().await;
    f.user("sample-user").await;
    sqlx::query("UPDATE users SET is_admin=true")
        .execute(&f.db)
        .await
        .unwrap();
    let bearer = f.login("sample-user").await.bearer();
    let auth = [("authorization", bearer.as_str())];
    for (method, path) in [
        ("GET", "/api/v2/admin/invite-links"),
        ("POST", "/api/v2/admin/invite-links"),
        ("DELETE", "/api/v2/admin/invite-links/1"),
        ("GET", "/api/v2/admin/teams"),
    ] {
        request(&f.app, method, path, Some(json!({"name":"invite"})), &auth)
            .await
            .expect(404);
    }
    request(
        &f.app,
        "POST",
        "/api/v2/invite-links/check",
        Some(json!({"token":"not-issued"})),
        &[],
    )
    .await
    .error(404, 2005);
    let payload = json!({"username":"never-join","email":"unused@example.test",
        "password":"testing-new-credential","invite_token":"not-issued"});
    for registration_enabled in [false, true] {
        let mut cfg = config();
        cfg.registration_enabled = registration_enabled;
        let server = app(&Identity::new(f.db.clone(), cfg));
        request(
            &server,
            "POST",
            "/api/v2/register",
            Some(payload.clone()),
            &[],
        )
        .await
        .error(404, 2005);
    }
    assert_eq!(
        sqlx::query_scalar::<_, i64>("SELECT count(*) FROM users")
            .fetch_one(&f.db)
            .await
            .unwrap(),
        1
    );
    f.finish().await;
}

#[tokio::test]
async fn anonymous_precedence_and_registration_gate() {
    // All rejected before DB access. Missing credentials take precedence
    // over a malformed body on authenticated password and MFA actions.
    let pool = PgPoolOptions::new().connect_lazy_with(PgConnectOptions::new());
    let closed = app(&Identity::new(pool.clone(), config()));
    for (method, path) in [
        ("POST", "/api/v2/user/password"),
        ("PUT", "/api/v2/user/settings/email"),
        ("POST", "/api/v2/user/settings/totp/enroll"),
        ("POST", "/api/v2/user/settings/totp/enable"),
        ("POST", "/api/v2/user/settings/totp/disable"),
    ] {
        request(&closed, method, path, Some(json!({})), &[])
            .await
            .error(401, 11);
        let sample = Uuid::new_v4().to_string();
        let reply = request(
            &closed,
            method,
            path,
            Some(json!({"password":[sample]})),
            &[("authorization", "Bearer invalid")],
        )
        .await
        .expect(401);
        assert!(!reply.json.to_string().contains(&sample));
    }
    for body in [
        json!({}),
        json!({"username":"never-join","email":"unused@example.test","password":"random-fixture"}),
    ] {
        request(&closed, "POST", "/api/v2/register", Some(body), &[])
            .await
            .expect(404);
    }
    let mut cfg = config();
    cfg.registration_enabled = true;
    let open = app(&Identity::new(pool, cfg));
    for path in [
        "/api/v2/register",
        "/api/v2/user/password/token",
        "/api/v2/user/password/reset",
    ] {
        request(&open, "POST", path, Some(json!({})), &[])
            .await
            .error(400, 1004);
    }
    request(
        &open,
        "POST",
        "/api/v2/invite-links/check",
        Some(json!({})),
        &[],
    )
    .await
    .error(404, 2005);
    let switch = "/api/v2/user/account-sessions/switch";
    request(&open, "POST", switch, Some(json!({})), &[])
        .await
        .expect(422);
    request(
        &open,
        "POST",
        switch,
        Some(json!({"session_id":Uuid::new_v4().to_string()})),
        &[],
    )
    .await
    .expect(403);
}
