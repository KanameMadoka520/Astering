use super::*;
use axum::{
    body::Bytes,
    extract::OriginalUri,
    http::{HeaderMap, header},
};
use serde_json::Value;

#[test]
fn no_untrusted_fields_or_destinations() {
    for s in [
        "",
        "http://abc@errors.example.test/1",
        "https://abc@localhost/4",
        "https://abc@127.0.0.1/4",
        "https://abc@[::1]/4",
        "https://collector.example.test/4",
        "https://abc@collector.example.test/x",
        "https://abc@collector.example.test/4?q=other",
        "https://abc@collector.example.test/4#frag",
        "https://abc@bad.local/4",
        "https://abc%20xx@collector.example.test/4",
        "https://abc@collector.example.test:443/%2e%2e%2fother/4",
    ] {
        assert!(Destination::parse(s).is_none());
    }
    for body in [
        r#"{"kind":"error message"}"#,
        r#"{"kind":"script","account":1}"#,
        r#"{"kind":"type","kind":"rejection"}"#,
        r#"{"kind":{"class":"type"}}"#,
    ] {
        assert!(serde_json::from_str::<Report>(body).is_err());
    }
    let report = serde_json::from_str::<Report>(r#"{"kind":"type"}"#).unwrap();
    assert_eq!(report.kind.label(), "TypeError");
}

#[test]
fn respects_relay_quota_and_retry_after() {
    let mut headers = HeaderMap::new();
    let wait =
        |status, headers: &HeaderMap| transport::backoff(status, headers).map(|d| d.as_secs());
    assert_eq!(wait(StatusCode::TOO_MANY_REQUESTS, &headers), Some(60));
    assert_eq!(wait(StatusCode::BAD_GATEWAY, &headers), None);
    headers.insert(
        "x-sentry-rate-limits",
        "101:transaction:org, 3.5:error;session:org, 2::key"
            .parse()
            .unwrap(),
    );
    assert_eq!(wait(StatusCode::OK, &headers), Some(4));
    headers.insert(header::RETRY_AFTER, "30".parse().unwrap());
    assert_eq!(wait(StatusCode::TOO_MANY_REQUESTS, &headers), Some(30));
}

#[tokio::test]
async fn separate_delivery_and_no_raw_request_metadata() {
    let (tx, mut rx) = mpsc::channel(10);
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    let route = Router::new().fallback(
        move |OriginalUri(uri): OriginalUri, headers: HeaderMap, body: Bytes| {
            let tx = tx.clone();
            async move {
                tx.send((uri, headers, body)).await.unwrap();
                StatusCode::OK
            }
        },
    );
    let server = tokio::spawn(async move { axum::serve(listener, route).await.unwrap() });
    let fixture = |s| {
        let mut dest = Destination::parse(s).unwrap();
        dest.fixture = Some(address);
        start(dest)
    };
    let reports = std::sync::Arc::new(Reports {
        server: Some(fixture(
            "https://serverkey:old-secret@sentry.example.test/prefix/42",
        )),
        browser: Some(fixture("https://browserkey@sentry.example.test/87/")),
    });
    let inner = reports.clone();
    let service = Router::new().route(
        "/samples/{id}",
        axum::routing::get(move |method: Method, path: MatchedPath| async move {
            inner.server(&method, Some(path), StatusCode::INTERNAL_SERVER_ERROR);
        }),
    );
    use axum::{body::Body, http::Request};
    use tower::ServiceExt;
    for _ in 0..4 {
        let req = Request::builder()
            .uri("/samples/personal?code=my-key")
            .header("authorization", "Bearer user-data")
            .body(Body::empty())
            .unwrap();
        service.clone().oneshot(req).await.unwrap();
        enqueue(
            reports.browser.as_ref().unwrap(),
            Origin::Browser(Kind::Rejection),
        );
    }
    reports.drain().await;
    assert_eq!(rx.len(), 2);
    let mut seen = [false; 2];
    while let Ok((uri, headers, bytes)) = rx.try_recv() {
        let browser = uri.path() == "/api/87/envelope/";
        seen[usize::from(browser)] = true;
        if !browser {
            assert_eq!(uri.path(), "/prefix/api/42/envelope/");
        }
        assert!(uri.query().is_none());
        assert_eq!(
            headers[header::CONTENT_TYPE],
            "application/x-sentry-envelope"
        );
        assert!(!headers.contains_key(header::AUTHORIZATION));
        let auth = headers["X-Sentry-Auth"].to_str().unwrap();
        assert!(auth.contains(if browser {
            "sentry_key=browserkey"
        } else {
            "sentry_key=serverkey"
        }));
        assert!(!auth.contains("old-secret"));
        let text = std::str::from_utf8(&bytes).unwrap();
        for token in [
            "old-secret",
            "personal",
            "my-key",
            "user-data",
            "serverkey",
            "browserkey",
            "sentry.example.test",
        ] {
            assert!(!text.contains(token));
        }
        let lines = text.lines().collect::<Vec<_>>();
        let [a, b, c] = lines[..] else {
            panic!("unexpected envelope")
        };
        let parse = |s| serde_json::from_str::<Value>(s).unwrap();
        assert_eq!(parse(b)["length"], c.len());
        assert_eq!(parse(b)["type"], "event");
        let body = parse(c);
        assert_eq!(parse(a)["event_id"], body["event_id"]);
        assert_eq!(body["event_id"].as_str().unwrap().len(), 32);
        assert_eq!(
            body["message"],
            if browser {
                "Web UnhandledRejection"
            } else {
                "HTTP 500 GET /samples/{id}"
            }
        );
    }
    assert!(seen.into_iter().all(|s| s));
    server.abort();
}

#[tokio::test]
#[ignore = "Requires the isolated .81 schema and local test identities"]
async fn private_browser_signal() {
    use crate::test_http::{self, Session};
    use serde_json::json;
    use sqlx::{PgPool, postgres::PgConnectOptions};
    test_http::isolated(async |db: &PgPool, options: PgConnectOptions| {
        let temp = tempfile::tempdir().unwrap();
        let cfg = test_http::config(options, temp.path().to_path_buf());
        let mut app = Application::assemble(cfg, db.clone()).unwrap();
        let (tx, mut rx) = mpsc::channel(2);
        let shared = std::sync::Arc::get_mut(&mut app.0).unwrap();
        assert!(!shared.reports.browser_enabled());
        shared.reports.browser = Some(tx);
        let guest = Session {
            router: app.routes(),
            token: String::new(),
        };
        let user = guest.login(db, "observe5456").await;
        let signal = "/diagnostics/browser";
        let body = json!({"kind":"rejection"});
        guest.send("POST", signal, body.clone(), None, 401).await;
        let (headers, _) = user.send("GET", "/user", Value::Null, None, 200).await;
        assert_eq!(headers["x-astering-report-errors"], "1");
        let (headers, _) = guest.send("GET", "/info", Value::Null, None, 200).await;
        assert!(!headers.contains_key("x-astering-report-errors"));
        user.send(
            "POST",
            signal,
            json!({"kind":"script","message":"secret"}),
            None,
            422,
        )
        .await;
        user.send(
            "POST",
            signal,
            json!({"kind":"script","extra":"a".repeat(140)}),
            None,
            413,
        )
        .await;
        assert_eq!(rx.len(), 0);
        user.send("POST", signal, body, None, 204).await;
        let Ok(Item::Event(item)) = rx.try_recv() else {
            panic!("missing report")
        };
        assert_eq!(item.origin.summary(), "Web UnhandledRejection");
    })
    .await;
}
