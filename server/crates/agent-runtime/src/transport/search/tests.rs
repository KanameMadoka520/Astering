use super::*;
use axum::{Json, Router, http::HeaderMap, response::IntoResponse, routing::post};
use tokio::net::TcpListener;

const LINK: &str = "https://public.example/article";
const SECRET: &str = "never-echo-key";
fn frames(protocol: &str) -> Vec<Value> {
    let item = json!({"url":LINK,"title":"Source"});
    match protocol {
        "deepseek" => vec![
            json!({"results":[item,item,{"url":"javascript:bad()"},{"url":"https://u:pw@example.net"}]}),
        ],
        "openai-chat" => vec![
            json!({"choices":[{"delta":{"content":"OK","annotations":[{"type":"url_citation","url_citation":item}]}}]}),
            json!({"choices":[{"finish_reason":"stop","delta":{}}],"usage":{"prompt_tokens":12}}),
        ],
        "openai-responses" => vec![
            json!({"type":"response.output_text.delta","delta":"OK"}),
            json!({"type":"response.completed","response":{"status":"completed","usage":{"input_tokens":12},"output":[{"type":"web_search_call","status":"completed","action":{"sources":[item]}},{"type":"message","content":[{"type":"output_text","text":"OK","annotations":[{"type":"url_citation","url":LINK}]}]}]}}),
        ],
        "anthropic" => vec![
            json!({"type":"message_start","message":{"usage":{"input_tokens":12}}}),
            json!({"type":"content_block_start","index":0,"content_block":{"type":"server_tool_use","id":"search-tool"}}),
            json!({"type":"content_block_delta","index":0,"delta":{"type":"input_json_delta","partial_json":"{}"}}),
            json!({"type":"content_block_start","index":1,"content_block":{"type":"web_search_tool_result","content":[{"type":"web_search_result","url":LINK}]}}),
            json!({"type":"content_block_delta","index":2,"delta":{"type":"text_delta","text":"OK"}}),
            json!({"type":"message_stop"}),
        ],
        "gemini" => vec![
            json!({"usageMetadata":{"promptTokenCount":12},"candidates":[{"content":{"parts":[{"text":"OK"}]},"groundingMetadata":{"groundingChunks":[{"web":{"uri":LINK}}]},"finishReason":"STOP"}]}),
        ],
        _ => panic!(),
    }
}
#[tokio::test]
async fn isolated_query_native_evidence() {
    let api = Router::new().route(
        "/{protocol}",
        post(
            |axum::extract::Path(protocol): axum::extract::Path<String>,
             h: HeaderMap,
             Json(body): Json<Value>| async move {
                assert!(!body.to_string().contains("list_projects"));
                assert!(body.to_string().contains("city library"));
                let frames = frames(&protocol);
                match protocol.as_str() {
                    "deepseek" => {
                        assert_eq!(
                            body,
                            json!({"query":"city library","count":10,"need_content":false})
                        );
                        assert_eq!(h["authorization"], format!("Bearer {SECRET}"));
                        return Json(frames[0].clone()).into_response();
                    }
                    "anthropic" => {
                        assert_eq!(h["x-api-key"], SECRET);
                        assert_eq!(body["tools"][0]["type"], "web_search_20250305");
                    }
                    "gemini" => {
                        assert_eq!(h["x-goog-api-key"], SECRET);
                        assert_eq!(body["tools"][0]["google_search"], json!({}));
                    }
                    "openai-chat" => assert!(body["web_search_options"].is_object()),
                    _ => {
                        assert_eq!(body["store"], false);
                        assert_eq!(body["tool_choice"], "required");
                        assert_eq!(body["tools"][0]["type"], "web_search")
                    }
                }
                let mut out: String = frames
                    .iter()
                    .map(|f| format!("data: {f}\r\n\r\n"))
                    .collect();
                if protocol == "openai-chat" {
                    out.push_str("data: [DONE]\n\n")
                }
                ([("content-type", "text/event-stream")], out).into_response()
            },
        ),
    );
    let socket = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = socket.local_addr().unwrap();
    let server = tokio::spawn(async move { axum::serve(socket, api).await.unwrap() });
    let client = Client::builder().no_proxy().build().unwrap();
    let base = "https://private.model.example/v1";
    let p = Provider::new(base, "openai-chat", "test", SECRET.into(), true)
        .unwrap()
        .shared(uuid::Uuid::nil());
    assert!(SearchProvider::new(&p, "https://other.invalid", "gemini", "").is_err());
    for protocol in [
        "deepseek",
        "openai-chat",
        "openai-responses",
        "anthropic",
        "gemini",
    ] {
        let search = SearchProvider::new(&p, base, protocol, "").unwrap();
        let data = search
            .exchange(
                &client,
                Url::parse(&format!("http://{addr}/{protocol}")).unwrap(),
                "city library",
            )
            .await
            .unwrap();
        assert_eq!(data.endpoint, p.endpoint());
        let json = serde_json::to_string(&data).unwrap();
        assert!(!json.contains(SECRET) && !json.contains("private.model"));
        assert!(data.verified);
        assert_eq!(data.sources.len(), 1);
        assert_eq!(data.sources[0].url, LINK);
        if protocol != "deepseek" {
            assert_eq!(data.summary, "OK");
            assert_eq!(data.usage.input, 12)
        }
    }
    server.abort();
}
#[test]
fn no_verified_search_from_text() {
    let mut ev = Evidence::default();
    let text = json!({"type":"web_search_call","status":"completed"}).to_string();
    ev.observe(
        "openai-responses",
        &json!({"output":[{"type":"message","content":[{"text":text}]}]}),
    )
    .unwrap();
    assert!(!ev.verified);
    assert!(ev.observe("anthropic",&json!({"content":[{"type":"web_search_tool_result","content":{"type":"web_search_tool_result_error"}}]})).is_err());
    assert!(ev.observe("deepseek", &json!({"summary":"done"})).is_err());
    assert!(validate(&"中".repeat(129)).is_err());
    assert!(validate(&"中".repeat(128)).is_ok());
    assert!(validate("\n").is_err());
    assert!(validate("user@example.invalid").is_err());
    assert!(validate("Authorization: Bearer fake").is_err());
    assert!(contains(&json!({"summary":["echo\"key"]}), "echo\"key"));
}
