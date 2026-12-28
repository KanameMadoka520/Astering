use super::*;
use astering_identity::IdentityConfig;
use axum::{
    Router,
    body::{Body, to_bytes},
    middleware::from_fn_with_state,
    response::{Sse, sse::Event},
    routing::get,
};
use futures_util::stream;
use sqlx::postgres::{PgConnectOptions, PgPoolOptions};
use std::{convert::Infallible, sync::Arc};
use tower::ServiceExt;

#[tokio::test]
async fn stream_consumes_exactly_one_allowance() {
    // No DB connection or persistent data; the first event is immediately
    // readable while the remaining events are deliberately not consumed.
    let directory = tempfile::tempdir().unwrap();
    let database = PgConnectOptions::new().host("127.0.0.1").port(1);
    let pool = PgPoolOptions::new().connect_lazy_with(database.clone());
    let secret = uuid::Uuid::new_v4().simple().to_string();
    let public_url = "https://fixture.invalid/".to_owned();
    let cfg = crate::Config {
        address: "127.0.0.1:0".parse().unwrap(),
        auth: IdentityConfig::new(&secret, &public_url).unwrap(),
        secret,
        public_url,
        database,
        connections: 1,
        page_max: 50,
        files: directory.path().to_path_buf(),
        web_root: None,
        openid_images: None,
    };
    let mut app = Application::components(cfg, pool, false, Default::default()).unwrap();
    Arc::get_mut(&mut app.0).unwrap().traffic.enabled = true;
    let service = Router::new()
        .route(
            "/api/v2/stream",
            get(|| async {
                Sse::new(stream::iter((0..600).map(|id| {
                    Ok::<_, Infallible>(Event::default().data(id.to_string()))
                })))
            }),
        )
        .layer(from_fn_with_state(app, handle));
    let open = || {
        Request::builder()
            .uri("/api/v2/stream")
            .body(Body::empty())
            .unwrap()
    };
    let first = service.clone().oneshot(open()).await.unwrap();
    let remaining = |response: &Response| {
        response.headers()["x-ratelimit-remaining"]
            .to_str()
            .unwrap()
            .parse::<i64>()
            .unwrap()
    };
    let after = remaining(&first);
    let second = service.clone().oneshot(open()).await.unwrap();
    assert_eq!(remaining(&second), after - 1);
    let text = to_bytes(first.into_body(), 65536).await.unwrap();
    assert_eq!(
        std::str::from_utf8(&text)
            .unwrap()
            .matches("data: ")
            .count(),
        600
    );
    let third = service.oneshot(open()).await.unwrap();
    assert_eq!(remaining(&third), after - 2);
}
