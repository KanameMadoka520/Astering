//! Assemble the same router as production without network, user files or credentials.
//! Axum detects conflicting method/path pairs at router assembly, not compile time.
use super::*;
use astering_identity::IdentityConfig;
use axum::{
    body::Body,
    http::{Request, StatusCode},
};
use tower::ServiceExt;

#[tokio::test]
async fn complete_router_starts_and_scopes_the_ui_fallback() {
    let temp = tempfile::tempdir().unwrap();
    let files = temp.path().join("files");
    let dist = temp.path().join("dist");
    std::fs::create_dir(&files).unwrap();
    std::fs::create_dir(&dist).unwrap();
    std::fs::write(dist.join("index.html"), b"fixture").unwrap();
    let secret = uuid::Uuid::new_v4().simple().to_string();
    let public_url = "http://127.0.0.1:13457/".to_owned();
    for ui in [false, true] {
        let database = sqlx::postgres::PgConnectOptions::new()
            .host("127.0.0.1")
            .port(1);
        let pool = sqlx::postgres::PgPoolOptions::new().connect_lazy_with(database.clone());
        let cfg = Config {
            address: "127.0.0.1:0".parse().unwrap(),
            auth: IdentityConfig::new(&secret, &public_url).unwrap(),
            secret: secret.clone(),
            public_url: public_url.clone(),
            database,
            connections: 1,
            page_max: 50,
            web_root: ui.then(|| dist.clone()),
            openid_images: None,
            files: files.clone(),
        };
        let app = Application::assemble(cfg, pool.clone()).unwrap().routes();
        pool.close().await;
        for (path, status) in [
            ("/api/v2/info", StatusCode::OK),
            ("/api/v2/health", StatusCode::INTERNAL_SERVER_ERROR),
            ("/health", StatusCode::INTERNAL_SERVER_ERROR),
            ("/ready", StatusCode::SERVICE_UNAVAILABLE),
            ("/api/v2/tasks/42/comments", StatusCode::UNAUTHORIZED),
            ("/api/v2/not-a-route", StatusCode::NOT_FOUND),
            (
                "/projects/5/12",
                if ui {
                    StatusCode::OK
                } else {
                    StatusCode::NOT_FOUND
                },
            ),
        ] {
            let req = Request::builder()
                .uri(path)
                .header("accept", "text/html")
                .body(Body::empty())
                .unwrap();
            let res = app.clone().oneshot(req).await.unwrap();
            assert_eq!(res.status(), status, "{path} ui={ui}");
        }
    }
}
