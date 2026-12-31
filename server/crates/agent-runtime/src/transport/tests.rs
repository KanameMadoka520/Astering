use super::*;
use axum::{
    Json, Router,
    body::{Body, Bytes},
    http::{HeaderMap, Response, StatusCode},
    routing::post,
};
use base64::{Engine as _, engine::general_purpose::STANDARD};
use serde_json::{Value, json};
use std::convert::Infallible;
use std::sync::Arc;
use tokio::net::TcpListener;

const PICTURES: [&str; 2] = [
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4r6AAAANhAUCsqPQBAAAAAElFTkSuQmCC",
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNQUPgPAAGjAUAM0U2zAAAAAElFTkSuQmCC",
];

#[test]
fn guarded_destinations() {
    for ip in [
        "127.0.0.1",
        "169.254.169.254",
        "10.3.2.1",
        "::1",
        "::ffff:127.0.0.1",
        "192.0.2.1",
        "100.96.0.1",
        "2002:7f00:1::",
        "fc00::1",
        "2001:db8::1",
        "3fff::1",
    ] {
        assert!(!public(ip.parse().unwrap()), "{ip}");
    }
    for url in [
        "http://example.test",
        "https://user:pass@example.test",
        "https://example.test/v1?key=x",
        "data:text/plain,x",
    ] {
        assert!(Provider::new(url, "openai-chat", "demo", String::new(), false).is_err());
    }
}

fn frames(protocol: &str) -> Vec<Value> {
    match protocol {
        "anthropic" => vec![
            json!({"type":"message_start","message":{"model":"demo","usage":{"input_tokens":11}}}),
            json!({"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"收到"}}),
            json!({"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":4}}),
            json!({"type":"message_stop"}),
        ],
        "openai-responses" => vec![
            json!({"type":"response.output_text.delta","delta":"收到"}),
            json!({"type":"response.completed","response":complete(protocol)}),
        ],
        "gemini" => vec![complete(protocol)],
        _ => vec![
            json!({"choices":[{"delta":{"content":"收到"},"finish_reason":"stop"}],"usage":{"prompt_tokens":11,"completion_tokens":4}}),
        ],
    }
}
fn complete(protocol: &str) -> Value {
    let usage = json!({"input_tokens":11,"output_tokens":4});
    match protocol {
        "anthropic" => json!({"content":[{"type":"text","text":"收到"}],"usage":usage}),
        "openai-responses" => {
            json!({"output":[{"type":"message","content":[{"type":"output_text","text":"收到"}]}],"usage":usage,"status":"completed"})
        }
        "gemini" => {
            json!({"candidates":[{"content":{"parts":[{"text":"收到"}]},"finishReason":"STOP"}],"usageMetadata":{"promptTokenCount":11,"candidatesTokenCount":4}})
        }
        _ => {
            json!({"choices":[{"message":{"content":"收到"},"finish_reason":"stop"}],"usage":usage})
        }
    }
}
async fn simulate(protocol: &'static str, stream: bool, case: u8) -> Result<(Answer, String)> {
    let p = Provider::new(
        "https://synthetic.example.test/v1",
        protocol,
        "demo",
        "fixture".into(),
        stream,
    )?
    .shared(uuid::Uuid::new_v4());
    assert!(p.endpoint().starts_with("shared:"));
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let mut url = Url::parse(&format!("http://{}", listener.local_addr().unwrap())).unwrap();
    url.set_path(p.url.path());
    url.set_query(p.url.query());
    let app = Router::new().route(
        p.url.path(),
        post(move |h: HeaderMap, Json(body): Json<Value>| async move {
            let header = match protocol {
                "anthropic" => "x-api-key",
                "gemini" => "x-goog-api-key",
                _ => "authorization",
            };
            assert_eq!(
                h[header],
                if header == "authorization" {
                    "Bearer fixture"
                } else {
                    "fixture"
                }
            );
            let text = body.to_string();
            assert!(!text.contains("fixture") && text.contains("合成数据"));
            assert!(text.contains("附件预览") && text.contains("无图正文"));
            let (path, encode): (_, fn(&str) -> Value) = match protocol {
                "anthropic" => {
                    assert_eq!(body["max_tokens"], 128000);
                    ("/messages/0/content", |data| {
                        json!({"type":"image","source":{"type":"base64","media_type":"image/png","data":data}})
                    })
                }
                "openai-responses" => {
                    assert_eq!(body["store"], false);
                    ("/input/0/content", |data| {
                        json!({"type":"input_image","image_url":format!("data:image/png;base64,{data}")})
                    })
                }
                "gemini" => ("/contents/0/parts", |data| {
                    json!({"inlineData":{"mimeType":"image/png","data":data}})
                }),
                _ => ("/messages/0/content", |data| {
                    json!({"type":"image_url","image_url":{"url":format!("data:image/png;base64,{data}")}})
                }),
            };
            let parts = body.pointer(path).and_then(Value::as_array).unwrap();
            assert!(parts[0]["text"].as_str().unwrap().starts_with("合成数据"));
            for (part, data) in parts[1..=PICTURES.len()].iter().zip(PICTURES) {
                assert_eq!(*part, encode(data));
            }
            let response = Response::builder();
            if case == 2 {
                return response
                    .status(StatusCode::TEMPORARY_REDIRECT)
                    .header("location", "/forbidden")
                    .body(Body::empty())
                    .unwrap();
            }
            if case == 3 {
                return response.status(403).body(Body::from("fixture")).unwrap();
            }
            if matches!(case, 4..=10) {
                let (status, code) = match case {
                    4 => (400, "context_length_exceeded"),
                    5 => (400, "invalid_request"),
                    6 => (400, "credit_balance_exhausted"),
                    8 => (422, "too_many_images"),
                    9 => (403, "too_many_images"),
                    10 => (413, "payload_limit"),
                    _ => (403, "invalid_api_key"),
                };
                return response
                    .status(status)
                    .body(Body::from(
                        json!({"error":{"code":code,"message":"synthetic private data"}})
                            .to_string(),
                    ))
                    .unwrap();
            }
            if !stream {
                return response
                    .header("content-type", "application/json")
                    .body(Body::from(complete(protocol).to_string()))
                    .unwrap();
            }
            let mut lines = String::from(": hello\r\n\r\n");
            for v in frames(protocol) {
                lines.push_str(&format!("data: {v}\r\n\r\n"))
            }
            if protocol == "openai-chat" && case == 0 {
                lines.push_str("data: [DONE]\n\n")
            }
            let bytes: Arc<[u8]> = lines.into_bytes().into();
            let body = futures_util::stream::unfold((bytes, 0), |(bytes, i)| async move {
                let b = *bytes.get(i)?;
                tokio::task::yield_now().await;
                Some((Ok::<_, Infallible>(Bytes::from(vec![b])), (bytes, i + 1)))
            });
            response
                .header("content-type", "text/event-stream; charset=utf-8")
                .body(Body::from_stream(body))
                .unwrap()
        }),
    );
    let server = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    let mut delta = String::new();
    let mut user = Message::new("user", "合成数据");
    user.attachment_context = "\n附件预览".into();
    let mut plain = Message::new("user", "内容");
    plain.attachment_context = "\n无图正文".into();
    assert!(!serde_json::to_string(&plain).unwrap().contains("无图正文"));
    for data in PICTURES {
        user.pictures.push(crate::Picture::encode(
            "image/png",
            &STANDARD.decode(data).unwrap(),
        )?);
    }
    let result = send(
        &builder().build().unwrap(),
        &p,
        url,
        &[user, plain],
        &[],
        &mut |text| delta.push_str(text),
        None,
    )
    .await;
    server.abort();
    result.map(|r| (r, delta))
}

#[tokio::test]
async fn wire_fixture() {
    for protocol in ["openai-chat", "openai-responses", "anthropic", "gemini"] {
        for streaming in [true, false] {
            let (response, delta) = simulate(protocol, streaming, 0).await.unwrap();
            assert_eq!(response.streaming, streaming);
            assert_eq!(response.message.content, "收到");
            assert_eq!(response.usage.input, 11);
            assert_eq!(response.usage.output, 4);
            assert_eq!(delta, if streaming { "收到" } else { "" });
        }
    }
    for (case, error) in [
        (1, Failure::Interrupted),
        (2, Failure::Http(307)),
        (3, Failure::Http(403)),
        (4, Failure::Context),
        (5, Failure::Http(400)),
        (6, Failure::Credential(400)),
        (7, Failure::Credential(403)),
        (8, Failure::Http(413)),
        (9, Failure::Http(403)),
        (10, Failure::Http(413)),
    ] {
        assert_eq!(simulate("openai-chat", true, case).await.err(), Some(error));
    }
}

#[tokio::test]
async fn rejected_output_retains_observed_billing_without_accepting_trailing_choices() {
    let cases = [
        (
            "openai-chat",
            vec![
                json!({"choices":[{"delta":{"content":"partial"},"finish_reason":null}]}),
                json!({"choices":[{"delta":{"content":"rejected"},"finish_reason":"length"}]}),
                json!({"choices":[{"delta":{"content":"late"},"finish_reason":"stop"}],"usage":{"prompt_tokens":50,"completion_tokens":60}}),
                json!({"choices":[],"usage":{"prompt_tokens":11,"completion_tokens":4}}),
            ],
            "length",
            Some((11, 4)),
            Failure::Limit,
        ),
        (
            "openai-chat",
            vec![json!({"choices":[{"finish_reason":"length"}]})],
            "length",
            None,
            Failure::Limit,
        ),
        (
            "openai-responses",
            vec![
                json!({"type":"response.incomplete","response":{"status":"incomplete",
                "incomplete_details":{"reason":"max_output_tokens"},
                "usage":{"input_tokens":11,"output_tokens":4}}}),
            ],
            "max_output_tokens",
            Some((11, 4)),
            Failure::Interrupted,
        ),
        (
            "anthropic",
            vec![
                json!({"type":"message_start","message":{"usage":{"input_tokens":11}}}),
                json!({"type":"message_delta","delta":{"stop_reason":"max_tokens"},"usage":{"output_tokens":4}}),
            ],
            "max_tokens",
            Some((11, 4)),
            Failure::Limit,
        ),
        (
            "gemini",
            vec![json!({"candidates":[{"finishReason":"MAX_TOKENS"}],
                "usageMetadata":{"promptTokenCount":11,"candidatesTokenCount":4}})],
            "MAX_TOKENS",
            Some((11, 4)),
            Failure::Limit,
        ),
    ];
    for (protocol, frames, reason, usage, ordinary) in cases {
        let wire_body: String = frames
            .into_iter()
            .map(|frame| format!("data: {frame}\n\n"))
            .collect();
        let wire_body = wire_body + "data: [DONE]\n\n";
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = Url::parse(&format!("http://{}", listener.local_addr().unwrap())).unwrap();
        let app = Router::new().route(
            "/",
            post(move || async {
                Response::builder()
                    .header("content-type", "text/event-stream")
                    .body(Body::from(wire_body))
                    .unwrap()
            }),
        );
        let server = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        let provider = Provider::new(
            "https://synthetic.example.test",
            protocol,
            "demo",
            String::new(),
            true,
        )
        .unwrap();
        let client = builder().build().unwrap();
        let mut delta = String::new();
        let mut diagnostics = None;
        let observed = wire(
            &client,
            &provider,
            url.clone(),
            json!({}),
            &mut |text| delta.push_str(text),
            None,
            Some(&mut diagnostics),
        )
        .await;
        assert_eq!(observed.err(), Some(Failure::Limit));
        assert!(!delta.contains("rejected") && !delta.contains("late"));
        let diagnostics = diagnostics.unwrap();
        assert!(diagnostics.streaming);
        assert_eq!(diagnostics.http_status, 200);
        assert_eq!(diagnostics.stop_reason, Some(reason));
        assert_eq!(
            diagnostics
                .usage
                .reported
                .then_some((diagnostics.usage.input, diagnostics.usage.output)),
            usage
        );
        assert_eq!(
            wire(&client, &provider, url, json!({}), &mut |_| {}, None, None)
                .await
                .err(),
            Some(ordinary)
        );
        server.abort();
    }
}
