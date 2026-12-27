use super::*;
use axum::{
    Json, Router,
    body::Body,
    extract::State,
    http::{HeaderMap, StatusCode},
    response::{IntoResponse, Response},
    routing::{get, post},
};
use std::sync::{
    Arc,
    atomic::{AtomicUsize, Ordering},
};
use tokio::sync::{Mutex, mpsc};
struct Server {
    tx: mpsc::Sender<String>,
    rx: Mutex<Option<mpsc::Receiver<String>>>,
    calls: AtomicUsize,
    legacy: bool,
}
async fn legacy(State(mock): State<Arc<Server>>, headers: HeaderMap) -> Response {
    assert_eq!(headers["authorization"], "Bearer never-export");
    let rx = mock.rx.lock().await.take().unwrap();
    let stream = futures_util::stream::unfold(rx, |mut rx| async move {
        let text = rx.recv().await?;
        Some((Ok::<_, std::convert::Infallible>(text), rx))
    });
    let _ = mock
        .tx
        .send("event: endpoint\ndata: /api?sid=123\n\n".into())
        .await;
    (
        [("content-type", "text/event-stream")],
        Body::from_stream(stream),
    )
        .into_response()
}
async fn rpc(
    State(mock): State<Arc<Server>>,
    headers: HeaderMap,
    Json(input): Json<Value>,
) -> Response {
    assert_eq!(headers["authorization"], "Bearer never-export");
    let method = input["method"].as_str().unwrap();
    if method != "initialize" {
        assert_eq!(headers["mcp-protocol-version"], "2025-03-26");
        if !mock.legacy {
            assert_eq!(headers["mcp-session-id"], "sid-123");
        }
    }
    let data = match method {
        "initialize" => {
            json!({"protocolVersion":"2025-03-26","serverInfo":{"name":"Mock never-export","version":"1"},"capabilities":{"tools":{}}})
        }
        "notifications/initialized" => return StatusCode::ACCEPTED.into_response(),
        "tools/list" if input["params"]["cursor"].is_null() => {
            json!({"tools":[{"name":"first","inputSchema":{"type":"object"},"description":"never-export"}],"nextCursor":"p2"})
        }
        "tools/list" => json!({"tools":[{"name":"second","inputSchema":{"type":"object"}}]}),
        "tools/call" => {
            assert_eq!(input["params"]["name"], "second");
            assert_eq!(input["params"]["arguments"]["id"], 42);
            mock.calls.fetch_add(1, Ordering::AcqRel);
            json!({"content":[{"type":"text","text":"done never-export"},{"type":"image","data":"binary"}]})
        }
        _ => panic!(),
    };
    let reply = json!({"jsonrpc":"2.0","id":input["id"],"result":data});
    let event = format!(": keep alive\r\n\r\nevent: message\r\ndata: {reply}\r\n\r\n");
    if mock.legacy {
        let _ = mock.tx.send(event).await;
        return StatusCode::ACCEPTED.into_response();
    }
    if method == "initialize" {
        return ([("mcp-session-id", "sid-123")], Json(reply)).into_response();
    }
    (
        [("content-type", "text/event-stream; charset=utf-8")],
        event,
    )
        .into_response()
}
#[tokio::test]
async fn isolated_mcp_peers() {
    for old in [false, true] {
        let (tx, rx) = mpsc::channel(10);
        let mock = Arc::new(Server {
            calls: AtomicUsize::new(0),
            legacy: old,
            tx,
            rx: Mutex::new(Some(rx)),
        });
        let app = Router::new()
            .route("/api", post(rpc))
            .route("/sse", get(legacy))
            .with_state(mock.clone());
        let tcp = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = tcp.local_addr().unwrap();
        let server = tokio::spawn(async move { axum::serve(tcp, app).await.unwrap() });
        let path = if old { "sse" } else { "api" };
        let url = Url::parse(&format!("http://{addr}/{path}")).unwrap();
        assert!(Endpoint::new(url.as_str(), "secret".into(), old).is_err());
        let fixture = Endpoint {
            guard: None,
            private: None,
            canonical: true,
            url,
            key: Zeroizing::new("never-export".into()),
            legacy: old,
        };
        let test = async {
            let mut session = transport::Session::new(
                fixture,
                reqwest::Client::builder().no_proxy().build().unwrap(),
            )
            .await
            .unwrap();
            assert!(!session.info().0.contains("never-export"));
            let catalog = session.catalog().await.unwrap();
            assert_eq!(catalog.len(), 2);
            assert!(!json!(catalog).to_string().contains("never-export"));
            assert_eq!(mock.calls.load(Ordering::Acquire), 0);
            let out = session.call("second", &json!({"id":42})).await.unwrap();
            assert_eq!(out["success"], true);
            assert_eq!(mock.calls.load(Ordering::Acquire), 1);
            assert!(!out.to_string().contains("never-export"));
            assert!(!out.to_string().contains("binary"));
            session.close().await
        };
        tokio::time::timeout(std::time::Duration::from_secs(5), test)
            .await
            .unwrap();
        server.abort()
    }
    for raw in [
        "https://user:pass@test.invalid",
        "https://test.invalid?api=key",
        "https://test.invalid#secret",
    ] {
        assert!(Endpoint::new(raw, "secret".into(), false).is_err())
    }
    let denied = Endpoint::new("https://127.0.0.1/mcp", "secret".into(), false).unwrap();
    assert!(matches!(open(denied).await, Err(Failure::Destination)))
}
