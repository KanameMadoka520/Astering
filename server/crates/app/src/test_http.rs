//! Test-only HTTP sessions on an empty .81 schema. No public tokens or fixtures.
use crate::Config;
use astering_identity::IdentityConfig;
use axum::{
    Router,
    body::{Body, Bytes, to_bytes},
    http::{HeaderMap, Request},
};
use futures_util::FutureExt;
use serde_json::{Value, json};
use sqlx::{
    PgPool,
    postgres::{PgConnectOptions, PgPoolOptions},
};
use std::{panic::AssertUnwindSafe, path::PathBuf};
use tower::ServiceExt;
use uuid::Uuid;

pub(crate) struct Session {
    pub(crate) router: Router,
    pub(crate) token: String,
}
impl Session {
    pub(crate) async fn send(
        &self,
        method: &str,
        path: &str,
        data: Value,
        tag: Option<&str>,
        code: u16,
    ) -> (HeaderMap, Bytes) {
        let mut req = Request::builder()
            .method(method)
            .uri(format!("/api/v2{path}"))
            .header("Content-Type", "application/json");
        if !self.token.is_empty() {
            req = req.header("Authorization", format!("Bearer {}", self.token))
        }
        if let Some(tag) = tag {
            req = req.header(
                if method == "GET" {
                    "If-None-Match"
                } else {
                    "If-Match"
                },
                tag,
            )
        }
        let req = req.body(Body::from(data.to_string())).unwrap();
        let reply = self.router.clone().oneshot(req).await.unwrap();
        let status = reply.status();
        let (parts, body) = reply.into_parts();
        let bytes = to_bytes(body, 2 * 1024 * 1024).await.unwrap();
        assert_eq!(
            status.as_u16(),
            code,
            "{method} {path}, response length {}",
            bytes.len()
        );
        (parts.headers, bytes)
    }
    pub(crate) async fn json(&self, method: &str, path: &str, data: Value, status: u16) -> Value {
        let (_, body) = self.send(method, path, data, None, status).await;
        serde_json::from_slice(&body).unwrap()
    }
    pub(crate) async fn login(&self, db: &PgPool, name: &str) -> Self {
        sqlx::query(
            "INSERT INTO users (username,email,issuer,password,created,updated)
          VALUES ($1,$2,'local',$3,now(),now())",
        )
        .bind(name)
        .bind(format!("{name}@example.test"))
        .bind(bcrypt::hash(name, 4).unwrap())
        .execute(db)
        .await
        .unwrap();
        let value = self
            .json(
                "POST",
                "/login",
                json!({"username":name,"password":name}),
                200,
            )
            .await;
        Self {
            router: self.router.clone(),
            token: value["token"].as_str().unwrap().into(),
        }
    }
}

pub(crate) fn config(options: PgConnectOptions, files: PathBuf) -> Config {
    let secret = Uuid::new_v4().simple().to_string();
    let public_url = "http://127.0.0.1:13457/".to_owned();
    let mut auth = IdentityConfig::new(&secret, &public_url).unwrap();
    auth.set_bcrypt_cost(4).unwrap();
    Config {
        address: "127.0.0.1:0".parse().unwrap(),
        auth,
        secret,
        public_url,
        database: options,
        connections: 4,
        page_max: 50,
        web_root: None,
        openid_images: None,
        files,
    }
}
pub(crate) async fn isolated(flow: impl AsyncFnOnce(&PgPool, PgConnectOptions)) {
    let options: PgConnectOptions = std::env::var("DATABASE_URL").unwrap().parse().unwrap();
    assert_eq!(options.get_database(), Some("identity"));
    assert_eq!(options.get_username(), "lab");
    let schema = format!("http_{}", Uuid::new_v4().simple());
    let options = options.options([("search_path", schema.clone())]);
    let db = PgPoolOptions::new()
        .max_connections(4)
        .connect_with(options.clone())
        .await
        .unwrap();
    sqlx::QueryBuilder::<sqlx::Postgres>::new("CREATE SCHEMA ")
        .push(&schema)
        .build()
        .execute(&db)
        .await
        .unwrap();
    let result=AssertUnwindSafe(async{
        sqlx::query("DO $$
            DECLARE t text; seq text;
            BEGIN
              FOR t IN SELECT tablename FROM pg_tables WHERE schemaname='public' AND tablename NOT LIKE 'astering_%' LOOP
                EXECUTE format('CREATE TABLE %I (LIKE public.%I INCLUDING ALL)',t,t);
                IF EXISTS (SELECT FROM information_schema.columns WHERE table_schema='public' AND table_name=t
                    AND column_name='id' AND column_default LIKE 'nextval%') THEN
                   seq:=t||'_test_seq';
                   EXECUTE format('CREATE SEQUENCE %I OWNED BY %I.id',seq,t);
                   EXECUTE format('ALTER TABLE %I ALTER COLUMN id SET DEFAULT nextval(%L)',t,seq);
                END IF;
              END LOOP;
            END $$;").execute(&db).await.unwrap();
        flow(&db,options).await
    }).catch_unwind().await;
    sqlx::QueryBuilder::<sqlx::Postgres>::new("DROP SCHEMA ")
        .push(&schema)
        .push(" CASCADE")
        .build()
        .execute(&db)
        .await
        .unwrap();
    db.close().await;
    if let Err(e) = result {
        std::panic::resume_unwind(e)
    }
}

/// Optional evidence for isolated protocol tests. The registered template is
/// safe to record, the actual URL and request/response data are not.
pub(crate) fn observe(router: Router) -> Router {
    if std::env::var("ASTERING_TEST_WITNESS").as_deref() != Ok("1") {
        return router;
    }
    use axum::{
        extract::MatchedPath,
        http::Method,
        middleware::{Next, from_fn},
    };
    router.route_layer(from_fn(
        |method: Method, path: MatchedPath, req: Request<Body>, next: Next| async move {
            let response = next.run(req).await;
            println!(
                "A3_HTTP {} {} {}",
                method,
                path.as_str(),
                response.status().as_u16()
            );
            response
        },
    ))
}
