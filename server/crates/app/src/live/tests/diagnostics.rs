//! Exercise model lookup and a complete synthetic tool-call round trip. No
//! knowledge of customer projects or actual provider credentials is needed.
use super::*;
use astering_agent_runtime::{
    Answer, Call, Definition, Failure, Function, Gateway, Message, Provider,
};
use std::sync::{
    Arc,
    atomic::{AtomicUsize, Ordering},
};

#[derive(Default)]
struct Probe {
    lookups: AtomicUsize,
    requests: AtomicUsize,
}
#[astering_agent_runtime::async_trait]
impl Gateway for Probe {
    async fn models(
        &self,
        base: &str,
        protocol: &str,
        key: String,
    ) -> std::result::Result<Value, Failure> {
        assert_eq!(base, "https://synthetic.example.test/v1");
        assert_eq!(protocol, "openai-chat");
        assert!(key == "never-export");
        if self.lookups.fetch_add(1, Ordering::SeqCst) > 0 {
            return Err(Failure::Http(429));
        }
        Ok(
            json!({"endpoint":format!("{base}/models"),"models":["station"],"details":[],"truncated":false}),
        )
    }
    async fn request(
        &self,
        _: &Provider,
        messages: &[Message],
        tools: &[Definition],
        _: &mut (dyn FnMut(&str) + Send),
    ) -> std::result::Result<Answer, Failure> {
        assert_eq!(tools.len(), 1);
        assert_eq!(tools[0].name, "list_projects");
        let turn = self.requests.fetch_add(1, Ordering::SeqCst);
        let mut message = Message::new("assistant", "");
        if matches!(turn, 1 | 4) {
            assert_eq!(messages.len(), 3);
            let result: Value = serde_json::from_str(&messages[2].content).unwrap();
            assert_eq!(
                result,
                json!({"items":[],"total":0,"synthetic_connection_test":true})
            );
            message.content = "connected".into();
        } else {
            assert_eq!(messages.len(), 1);
        }
        if turn != 1 {
            message.tool_calls.push(Call {
                id: "probe".into(),
                kind: "function".into(),
                function: Function {
                    name: "list_projects".into(),
                    arguments: if turn == 2 {
                        r#"{"project_id":5}"#
                    } else {
                        "{}"
                    }
                    .into(),
                },
            });
        }
        Ok(Answer {
            message,
            model: "station".into(),
            ..Default::default()
        })
    }
}
#[tokio::test]
#[ignore = "uses the isolated .81 conversations database and an offline model fixture"]
async fn provider_diagnostics() {
    isolated(|app|async move{
        let probe=Arc::new(Probe::default());
        let ai=app.0.conversations.router_with_gateway(app.0.auth.clone(),Arc::new(app.clone()),probe.clone());
        let service=app.routes_with_assistant(ai);
        let a=user(&app.0.pool,&service,71).await;
        let b=user(&app.0.pool,&service,72).await;
        let cfg=json!({"assistant":"coast","connections":[{"id":"coast","base_url":"https://synthetic.example.test/v1","kind":"chat","name":"test","model":"station","api_key":"never-export"}]});
        api(&service,&a,"POST","/ai/settings",cfg,200).await;
        let mut draft=json!({"id":"coast","base_url":"https://synthetic.example.test/v1","kind":"chat","protocol":"openai-chat"});
        let data=api(&service,&a,"POST","/ai/models",draft.clone(),200).await;
        assert_eq!(data["models"],json!(["station"]));
        api(&service,&a,"POST","/ai/models",draft.clone(),429).await;
        draft["base_url"]="https://different.example.test/v1".into();
        api(&service,&a,"POST","/ai/models",draft,422).await;
        assert_eq!(probe.lookups.load(Ordering::SeqCst),2);
        let test=json!({"connection_id":"coast"});
        api(&service,&b,"POST","/ai/test",test.clone(),404).await;
        let reply=api(&service,&a,"POST","/ai/test",test.clone(),200).await;
        assert_eq!(reply["text"],"connected");
        assert_eq!(reply["warning"],"");
        // Arguments outside the advertised schema, and another tool request
        // after the supposed final reply, cannot prove tool compatibility.
        for _ in 0..2 {
            api(&service,&a,"POST","/ai/test",test.clone(),502).await;
        }
        assert_eq!(probe.requests.load(Ordering::SeqCst),5);
    }).await;
}
