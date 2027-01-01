mod automation;
mod contracts;
use contracts::{mark, yes};
mod recovery;
mod standalone;
use super::*;
use astering_agent_runtime::{Answer, Failure, Function, Gateway, Message, Provider};
use astering_identity::Principal;
const SETTINGS: &str = "/api/v2/ai/settings";
const PREFS: &str = "/api/v2/ai/preferences";

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
#[ignore = "uses an isolated .81 schema with encrypted synthetic settings"]
async fn private_profiles() {
    isolated(go).await
}
fn settings(lab: &Lab, user: Owner) -> Files<'_> {
    Files::settings(lab.0.path(), &lab.1.0.key, user, true).unwrap()
}

struct Harness {
    identity: Identity,
    lab: Lab,
    app: Router,
    a: String,
    b: String,
    c: String,
    shared: String,
    cfg: Value,
    tools: Arc<TestTools>,
    grant: Uuid,
}
fn identity_for(db: &PgPool, secret: &str) -> Identity {
    Identity::new(
        db.clone(),
        IdentityConfig::new(secret, "https://synthetic.example.test/").unwrap(),
    )
}
async fn harness(db: &PgPool) -> Harness {
    harness_for(db, &Uuid::new_v4().simple().to_string()).await
}
async fn harness_for(db: &PgPool, secret: &str) -> Harness {
    prep(db).await;
    sqlx::query(
        "CREATE TABLE ai_connection_shares (LIKE public.ai_connection_shares INCLUDING ALL)",
    )
    .execute(db)
    .await
    .unwrap();
    let lab = Lab::new();
    let identity = identity_for(db, secret);
    let tools = Arc::new(TestTools::default());
    let app = Router::new().nest(
        "/api/v2",
        identity.router().merge(lab.1.configured(
            identity.clone(),
            vec![A.0],
            tools.clone(),
            Arc::new(Fixture),
        )),
    );
    let a = user(db, &app, A, true).await;
    let b = user(db, &app, B, false).await;
    let c = user(db, &app, Owner(73), true).await;
    sqlx::query(
        "UPDATE users SET timezone = CASE WHEN id=$1 THEN 'America/New_York' ELSE 'Asia/Tokyo' END",
    )
    .bind(B.0)
    .execute(db)
    .await
    .unwrap();
    let source = Uuid::new_v4();
    let grant = Uuid::new_v4();
    let shared = format!("shared-{grant}");
    let cfg = json!({"assistant":"own","connections":[
        {"id":"own","name":"Share","input_types":["text","image"],"protocol":"openai-chat","web_search_protocol":"openai-responses","model":"lab","api_key":"never-export","kind":"chat","base_url":"https://synthetic.example.test/owner/only/v1","speech":{"workspace_id":"owner-only"}},
        {"id":"notshared","name":"Personal","api_key":"never-export","kind":"chat","base_url":"https://synthetic.example.test/v1","model":"lab2"}],
        "share_sources":{"own":source},"voice_aliases":{"future":"never-export"},"future_private":"never-export"});
    settings(&lab, A)
        .save_settings(serde_json::to_vec(&cfg).unwrap(), || Ok(()))
        .unwrap();
    sqlx::query("INSERT INTO ai_connection_shares(id,owner_id,recipient_id,source_id,created,allow_automations) VALUES($1,$2,$3,$4,now(),false)")
        .bind(grant.to_string()).bind(A.0).bind(B.0).bind(source.to_string()).execute(db).await.unwrap();

    Harness {
        identity,
        lab,
        app,
        a,
        b,
        c,
        shared,
        cfg,
        tools,
        grant,
    }
}
async fn go(db: PgPool, _: String) {
    let Harness {
        lab,
        app,
        a,
        b,
        c,
        shared,
        cfg,
        tools,
        ..
    } = harness(&db).await;
    let own = api(&app, &a, "GET", SETTINGS, Value::Null, 200).await;
    assert_eq!(own["connections"][0]["has_key"], true);
    let used = api(&app, &b, "GET", SETTINGS, Value::Null, 200).await;
    assert!(!used.to_string().contains("owner"));
    assert_eq!(used["shared_connections"][0]["id"], shared);
    assert_eq!(used["shared_connections"].as_array().unwrap().len(), 1);
    let choice = json!({"role":"assistant","expected_id":"","connection_id":shared});
    let path = "/api/v2/ai/settings/shared-choice";
    api(&app, &c, "POST", path, choice.clone(), 400).await;
    assert_eq!(
        api(&app, &b, "POST", path, choice.clone(), 200).await["assistant"],
        shared
    );
    api(&app, &b, "POST", path, choice.clone(), 409).await;
    let preview = "/api/v2/ai/prompt";
    for (options, allowed) in [
        ("", false),
        ("mode=read&allow_delete=true", false),
        ("mode=write&project_tasks=read", false),
        ("mode=write&project_tasks=off&compass=write", false),
        ("mode=write&project_tasks=write", true),
    ] {
        let body = api(
            &app,
            &b,
            "GET",
            &format!("{preview}?{options}"),
            Value::Null,
            200,
        )
        .await;
        assert_eq!(body["system_prompt"], astering_agent_runtime::prompt(true));
        let raw = body["tool_schema"].as_str().unwrap();
        let tools: Vec<Value> = serde_json::from_str(raw).unwrap();
        assert_eq!(tools.len(), if allowed { 10 } else { 9 });
        assert_eq!(raw.contains("move_task"), allowed);
        assert!(
            raw.contains("find_tools")
                && raw.contains("delegate_tasks")
                && raw.contains("web_search")
                && raw.contains("find_mcp_tools")
                && raw.contains("call_mcp_tool")
                && raw.contains("ask_user")
                && raw.contains("list_chat_attachments")
        );
        assert!(!body.to_string().contains("owner"));
    }
    for options in [
        "notes=invalid",
        "mode=off",
        "project_id=-1",
        "tool_modules=all",
    ] {
        api(
            &app,
            &b,
            "GET",
            &format!("{preview}?{options}"),
            Value::Null,
            422,
        )
        .await;
    }
    let probe = "/api/v2/ai/test";
    let ok = api(&app, &a, "POST", probe, json!({"connection_id":"own"}), 200).await;
    assert_eq!(ok["text"], "confirmed");
    assert_eq!(ok["warning"], "");
    api(&app, &b, "POST", probe, json!({"connection_id":"own"}), 404).await;
    api(
        &app,
        &b,
        "POST",
        probe,
        json!({"connection_id":shared}),
        404,
    )
    .await;
    api(&app,&a,"POST","/api/v2/ai/models",json!({"id":"own","kind":"chat","base_url":"https://changed.example/v1","protocol":"openai-chat"}),422).await;
    api(&app,&b,"POST","/api/v2/ai/models",json!({"id":shared,"kind":"chat","base_url":"https://changed.example/v1","protocol":"openai-chat"}),422).await;
    let initial = api(&app, &a, "GET", PREFS, Value::Null, 200).await;
    let custom = json!({"revision":0,"default_profile":"custom-1","profiles":[{"id":"custom-1","name":"阅读","options":{"mode":"read","approval":"smart","max_rounds":2,"max_operations":5,"timeout_seconds":10}}]});
    for field in ["mode", "approval"] {
        let mut incomplete = custom.clone();
        incomplete["profiles"][0]["options"]
            .as_object_mut()
            .unwrap()
            .remove(field);
        api(&app, &a, "POST", PREFS, incomplete, 400).await;
    }
    let (one, two) = tokio::join!(
        api(&app, &a, "POST", PREFS, custom.clone(), 200),
        api(&app, &b, "POST", PREFS, initial.clone(), 200)
    );
    assert_eq!(one["revision"], 1);
    assert_eq!(two["revision"], 1);
    api(&app, &a, "POST", PREFS, initial, 409).await;
    let saved: Value = serde_json::from_slice(&settings(&lab, A).load_settings().unwrap()).unwrap();
    for field in [
        "connections",
        "share_sources",
        "voice_aliases",
        "future_private",
    ] {
        assert_eq!(saved[field], cfg[field]);
    }
    exercise(&app, &b, &a, &c, &shared, &tools).await;
    search_cases(&app, &a, &b, &shared).await;
    run_cases(&app, &b, &c, &shared, &tools).await;
    child_cases(&app, &b, &shared, &tools).await;
    contracts::probes(&app, &b, &shared, &tools).await;
    external::exercise(&app, &a, &b, &shared).await;
    conversation::conversation_cases(&app, &b, &a, &shared).await;
    let suspended = api(&app, &b, "POST", BASE, json!({"title":"revocation"}), 201).await;
    let path = format!("{BASE}/{}", suspended["id"].as_str().unwrap());
    let payload = json!({"request_id":Uuid::new_v4(),"message":"stop"});
    api(
        &app,
        &b,
        "POST",
        &format!("{path}/messages"),
        payload.clone(),
        201,
    )
    .await;
    tokio::time::sleep(Duration::from_millis(100)).await;
    for cmd in [
        "UPDATE ai_connection_shares SET expires_at=now()-interval '1 minute'",
        "UPDATE ai_connection_shares SET expires_at=NULL, source_id='detached'",
        "DELETE FROM ai_connection_shares",
    ] {
        sqlx::query(cmd).execute(&db).await.unwrap();
        let data = api(&app, &b, "GET", SETTINGS, Value::Null, 200).await;
        assert!(data.get("shared_connections").is_none());
        api(
            &app,
            &b,
            "POST",
            &format!("{path}/messages"),
            payload.clone(),
            400,
        )
        .await;
    }
    let failure = wait_for(&app, &b, &path, "failed").await;
    assert_eq!(failure["result"]["error_code"], "CONNECTION_UNAVAILABLE");
}

#[derive(Default)]
struct TestTools {
    calls: Mutex<Vec<Uuid>>,
    fence: Mutex<Option<Arc<WriteFence>>>,
    catalog_owner: Option<Owner>,
}

#[derive(Default)]
struct WriteFence {
    entered: tokio::sync::Notify,
    settle: tokio::sync::Notify,
}
#[async_trait]
impl Tools for TestTools {
    async fn history_access(
        &self,
        actor: &Principal,
        options: &Options,
        rows: &[crate::HistoricalResult<'_>],
    ) -> std::result::Result<Vec<bool>, ToolError> {
        let defs = self.catalog(actor, options).await?;
        Ok(rows
            .iter()
            .map(|row| {
                row.has_operation
                    && row.project_ids == [4]
                    && (options.write_project_ids.is_empty()
                        || options.write_project_ids.contains(&4))
                    && defs.iter().any(|d| d.name == row.tool && options.allows(d))
            })
            .collect())
    }
    async fn catalog(
        &self,
        actor: &Principal,
        _options: &Options,
    ) -> std::result::Result<Vec<Definition>, ToolError> {
        assert_eq!(actor.user_id.get(), self.catalog_owner.unwrap_or(B).0);
        let mut defs = vec![Definition {
            module: Module::ProjectTasks,
            effect: Effect::Write,
            name: "move_task".into(),
            core: false,
            description: "move".into(),
            parameters: json!({"type":"object"}),
        }];
        if _options.project_id == 621 {
            contracts::scope_tools(&mut defs);
        }
        if _options.write_project_ids == [77] {
            defs.push(Definition {
                module: Module::ProjectTasks,
                effect: Effect::Write,
                name: "insert_chat_image".into(),
                core: false,
                description: "insert".into(),
                parameters: json!({"type":"object"}),
            });
        }
        Ok(defs)
    }
    async fn prepare_image(
        &self,
        actor: &Principal,
        call: &Call,
        source: Option<&crate::ChatImage>,
    ) -> std::result::Result<Plan, ToolError> {
        let image = source.unwrap();
        assert_eq!(actor.user_id.get(), B.0);
        assert!(image.matches(actor, call.args()?["attachment_id"].as_str().unwrap()));
        assert!(image.file_id() > 0 && image.size() > 0);
        assert_eq!(image.mime(), "image/png");
        Ok(Plan {
            version: "layout".into(),
            project_ids: vec![77],
            ..Default::default()
        })
    }
    async fn execute_image(
        &self,
        actor: &Principal,
        call: &Call,
        source: Option<&crate::ChatImage>,
        plan: &Plan,
        _op: Uuid,
    ) -> std::result::Result<Value, ToolError> {
        assert!(*plan == self.prepare_image(actor, call, source).await?);
        Ok(json!({"verified":true,"preserved_original":true}))
    }
    async fn prepare(
        &self,
        actor: &Principal,
        _call: &Call,
    ) -> std::result::Result<Plan, ToolError> {
        assert_eq!(actor.user_id.get(), B.0);
        Ok(Plan {
            version: "r1".into(),
            project_ids: vec![4],
            ..Default::default()
        })
    }
    async fn execute(
        &self,
        actor: &Principal,
        _call: &Call,
        _plan: &Plan,
        id: Uuid,
    ) -> std::result::Result<Value, ToolError> {
        assert_eq!(actor.user_id.get(), B.0);
        assert!(!self.calls.lock().contains(&id));
        self.calls.lock().push(id);
        let pending = self.fence.lock().take();
        if let Some(fence) = pending {
            fence.entered.notify_one();
            fence.settle.notified().await;
            return Err(ToolError::Unknown);
        }
        Ok(json!({"applied":true}))
    }
}
mod conversation;
mod external;
mod grants;
struct Fixture;
#[async_trait]
impl Gateway for Fixture {
    async fn mcp(
        &self,
        endpoint: astering_agent_runtime::mcp::Endpoint,
    ) -> std::result::Result<Box<dyn astering_agent_runtime::mcp::Peer>, Failure> {
        if endpoint.url() == "https://scope.invalid/mcp" {
            return Ok(Box::new(grants::ScopePeer));
        }
        assert_eq!(endpoint.url(), "https://remote.invalid/mcp");
        Ok(Box::new(external::FakeServer))
    }
    async fn search(
        &self,
        p: &astering_agent_runtime::SearchProvider,
        query: &str,
    ) -> std::result::Result<astering_agent_runtime::SearchReport, Failure> {
        use astering_agent_runtime::{SearchReport, Source, Usage};
        assert_eq!(p.protocol(), "openai-responses");
        if query != "Astering official documentation" {
            assert!(p.endpoint().starts_with("shared:"));
            assert!(matches!(query, "library" | "missing"))
        }
        let verified = query != "missing";
        let sources = if verified {
            vec![Source {
                title: "Library".into(),
                url: "https://city.example/library".into(),
                snippet: String::new(),
            }]
        } else {
            vec![]
        };
        let usage = Usage {
            input: 19,
            output: 21,
            reported: true,
            ..Default::default()
        };
        Ok(SearchReport {
            endpoint: p.endpoint().into(),
            protocol: p.protocol().into(),
            query: query.into(),
            verified,
            sources,
            usage,
            step: Some(json!({"model":"fixture","usage":usage})),
            ..Default::default()
        })
    }
    async fn request(
        &self,
        p: &Provider,
        messages: &[Message],
        tools: &[Definition],
        delta: &mut (dyn FnMut(&str) + Send),
    ) -> std::result::Result<Answer, Failure> {
        if messages[0]
            .content
            .starts_with("Connection capability test")
        {
            assert_eq!(tools.len(), 1);
            assert_eq!(tools[0].name, "list_projects");
            assert!(
                p.endpoint()
                    .starts_with("https://synthetic.example.test/owner/only/")
            );
            let mut message = Message::new("assistant", "confirmed");
            if messages.len() == 1 {
                message.tool_calls.push(Call {
                    id: "check".into(),
                    kind: "function".into(),
                    function: Function {
                        name: "list_projects".into(),
                        arguments: "{}".into(),
                    },
                });
            } else {
                assert_eq!(messages.len(), 3);
                assert!(messages[2].content.contains("synthetic_connection_test"));
            }
            return Ok(Answer {
                message,
                ..Default::default()
            });
        }
        assert!(p.endpoint().starts_with("shared:"));
        if messages[0].content.starts_with("Summarize earlier turns") {
            assert!(tools.is_empty());
            assert_eq!(messages.len(), 2);
            let request = &messages[1].content;
            assert!(!request.contains("never-export") && !request.contains("drive_file_id"));
            delta("简");
            tokio::time::sleep(Duration::from_millis(300)).await;
            if request.contains("simulate_summary_failure") {
                return Err(Failure::Transport);
            }
            return Ok(Answer {
                message: Message::new("assistant", "简报"),
                model: "fixture".into(),
                ..Default::default()
            });
        }
        if let Some(move_task) = messages.iter().find(|m| m.content == "move with image") {
            assert_eq!(move_task.pictures.len(), 1);
            assert_eq!(move_task.pictures[0].mime, "image/png");
            assert!(move_task.attachment_context.contains("Image 1."));
            assert!(move_task.attachment_context.contains("File metadata only"));
            assert!(!move_task.attachment_context.contains("inline preview"));
            assert!(!move_task.attachment_context.contains("drive_file_id"));
            assert!(
                !serde_json::to_string(move_task)
                    .unwrap()
                    .contains("inline preview")
            );
        }
        let last = messages.last().unwrap();
        if last.content == "simulate_summary_failure" {
            let prefix: Vec<_> = messages
                .iter()
                .filter(|m| {
                    m.content
                        .starts_with("Application receipts for the summarized turns.")
                })
                .collect();
            assert_eq!(prefix.len(), 1);
            let content = &prefix[0].content;
            let evidence: Value =
                serde_json::from_str(content.split_once('\n').unwrap().1).unwrap();
            assert_eq!(evidence["through"], 5);
            assert_eq!(evidence["operations"]["succeeded"], 1);
            assert!(!content.contains("result_ref") && !content.contains("move_task"));
            assert!(
                !messages
                    .iter()
                    .any(|m| m.content.contains("move with image") || !m.pictures.is_empty())
            );
        }
        if matches!(
            last.content.as_str(),
            "split-on" | "over-context" | "move with image" | "child-a" | "child-b"
        ) || messages
            .iter()
            .any(|m| m.content == "compatibility continuation")
        {
            let context = messages
                .iter()
                .rev()
                .filter(|m| m.role == "user")
                .filter_map(|m| serde_json::from_str::<Value>(&m.content).ok())
                .find_map(|v| v.get("execution_context").cloned())
                .unwrap();
            assert!(!messages[0].content.contains("America/New_York"));
            if messages
                .iter()
                .any(|m| m.content == "compatibility continuation")
            {
                assert_eq!(context["timezone"], "Asia/Shanghai");
                assert_eq!(context["time"], "2026-03-01T12:05:06+08:00");
            } else {
                assert_eq!(context["timezone"], "America/New_York");
                let local = chrono::DateTime::parse_from_rfc3339(context["time"].as_str().unwrap())
                    .unwrap();
                assert_eq!(
                    *local.offset(),
                    *local
                        .with_timezone(&chrono_tz::America::New_York)
                        .fixed_offset()
                        .offset()
                );
            }
        }

        if let Some(message) = grants::respond(messages, tools).await {
            return Ok(Answer {
                message,
                model: "fixture".into(),
                ..Default::default()
            });
        }
        let mut msg = Message::new("assistant", "");
        let call = |name: &str, arguments: Value| Call {
            id: Uuid::new_v4().to_string(),
            kind: "function".into(),
            function: Function {
                name: name.into(),
                arguments: arguments.to_string(),
            },
        };
        if let Some(key) = last.content.strip_prefix("ledger-check:") {
            let ledger = messages
                .iter()
                .find(|m| m.content.starts_with("Historical execution only"))
                .expect("prior operation summary");
            assert!(ledger.content.contains(key) && ledger.content.contains("move_task"));
            assert!(!ledger.content.contains("applied"));
            msg.content = "ledger received".into();
        } else if last.content.starts_with("fixture-image:") {
            msg.tool_calls
                .push(call("find_tools", json!({"query":"insert_chat_image"})));
        } else if last.content.contains("insert_chat_image") && last.content.contains("\"tools\"") {
            let hash = messages
                .iter()
                .rev()
                .find_map(|m| m.content.strip_prefix("fixture-image:"))
                .unwrap();
            msg.tool_calls.push(call(
                "insert_chat_image",
                json!({"id":8,"attachment_id":hash}),
            ));
        } else if last.content == "unchecked-wrapper" {
            msg.tool_calls.push(call(
                "invoke_tool",
                json!({"name":"move_task","arguments":{}}),
            ));
        } else if last.content == "delegate-modules" {
            msg.tool_calls.push(call(
                "delegate_tasks",
                json!({"tasks":[{"goal":"probe-modules"}]}),
            ));
        } else if last.content == "probe-modules" {
            contracts::check_inherited(messages, tools);
            msg.tool_calls.push(call("get_task", json!({"id":1})));
        } else if last.content == "clarify-fixture" {
            assert!(tools.iter().any(|d| d.name == "ask_user"));
            msg.tool_calls.push(call(
                "ask_user",
                json!({"question":"哪天？","choices":["今天","明天"]}),
            ));
        } else if let Some(key) = last.content.strip_prefix("get-result-fixture:") {
            msg.tool_calls.push(call(
                "read_tool_result",
                json!({"result_ref":key,"part":"result"}),
            ));
        } else if last.content == "loop-fixture" || last.content == "{\"tools\":[]}" {
            msg.tool_calls
                .push(call("find_tools", json!({"query":"absent-xyz"})));
        } else if last.content == "files-fixture" {
            msg.tool_calls
                .push(call("find_tools", json!({"query":"attachment"})));
        } else if last.content.contains("list_chat_attachments")
            && last.content.contains("\"tools\"")
        {
            assert!(!tools.iter().any(|d| d.name == "list_chat_attachments"));
            assert!(tools.iter().any(|d| d.name == "invoke_tool"));
            msg.tool_calls.push(call(
                "invoke_tool",
                json!({"name":"list_chat_attachments","arguments":{}}),
            ));
        } else if last.content.contains("Sent files only") && last.content.contains("image/png") {
            let list: Value = serde_json::from_str(&last.content).unwrap();
            msg.tool_calls.push(call(
                "view_attachment",
                json!({"attachment_id":list["items"][0]["id"]}),
            ));
        } else if last.content.starts_with("mcp-")
            || last.content.contains("discovery") && last.content.contains("server_id")
        {
            let m = messages
                .iter()
                .rev()
                .find_map(|m| m.content.strip_prefix("mcp-"))
                .unwrap();
            assert!(tools.iter().any(|d| d.name == "find_mcp_tools"));
            assert!(tools.iter().any(|d| d.name == "call_mcp_tool"));
            if last.content.starts_with("mcp-") && m != "missing" {
                msg.tool_calls
                    .push(call("find_mcp_tools", json!({"server_id":"remote"})));
            } else {
                let args = json!({"server_id":"remote","tool_name":if m=="read"{"read"}else{"write"},"arguments":{"id":if m=="invalid"{0}else{7}}});
                let request = if tools.iter().any(|d| d.name == "invoke_tool") {
                    call(
                        "invoke_tool",
                        json!({"name":"call_mcp_tool","arguments":args}),
                    )
                } else {
                    call("call_mcp_tool", args)
                };
                msg.tool_calls.push(request);
            }
        } else if last.content == "over-context" {
            if messages.iter().any(|m| m.content.starts_with("obsolete")) {
                return Err(Failure::Context);
            }
            assert!(messages.iter().any(|m| m.content.contains("简报")));
            msg.content = "resumed".into()
        } else if let Some(mode) = last.content.strip_prefix("split-") {
            assert_eq!(
                tools.iter().any(|d| d.name == "delegate_tasks"),
                mode != "off"
            );
            let tasks = if mode == "stop" {
                json!([{"goal":"child-stop"}])
            } else {
                json!([{"goal":"child-a","context":"safe context"},{"goal":"child-b"}])
            };
            msg.tool_calls
                .push(call("delegate_tasks", json!({"tasks":tasks})))
        } else if matches!(last.content.as_str(), "child-a" | "child-b") {
            static JOIN: std::sync::LazyLock<tokio::sync::Barrier> =
                std::sync::LazyLock::new(|| tokio::sync::Barrier::new(2));
            tokio::time::timeout(Duration::from_secs(2), JOIN.wait())
                .await
                .unwrap();
            assert!(!messages.iter().any(|m| m.content == "split-on"));
            assert!(
                !tools
                    .iter()
                    .any(|d| matches!(d.name.as_str(), "delegate_tasks" | "move_task"))
            );
            if last.content == "child-a" {
                assert!(messages.iter().any(|m| m.content.contains("safe context")));
                msg.tool_calls.push(call("move_task", json!({})));
            } else {
                assert!(!messages.iter().any(|m| m.content.contains("safe context")));
                msg.content = "child answer".into();
            }
            return Ok(Answer {
                message: msg,
                model: "fixture".into(),
                usage: astering_agent_runtime::Usage {
                    input: 33,
                    output: 7,
                    reported: true,
                    ..Default::default()
                },
                ..Default::default()
            });
        } else if last.content == "child-stop" {
            tokio::time::sleep(Duration::from_secs(8)).await;
            msg.content = "unexpected".into();
        } else if last.content.contains("all_joined") {
            let report: Value = serde_json::from_str(&last.content).unwrap();
            assert_eq!(report["all_joined"], true);
            if report["children"][0]["goal"] == "probe-modules" {
                assert_eq!(report["children"].as_array().unwrap().len(), 1);
            } else {
                assert_eq!(report["children"][1]["reply"], "child answer");
            }
            msg.content = "joined".into()
        } else if let Some(q) = last.content.strip_prefix("lookup-") {
            if q == "forbidden" {
                assert!(tools.iter().all(|t| t.name != "web_search"));
            } else {
                assert!(tools.iter().any(|t| t.name == "web_search"));
            }
            msg.tool_calls.push(call("web_search", json!({"query":q})))
        } else if matches!(last.content.as_str(), "move" | "move with image") {
            assert!(tools.iter().any(|d| d.name == "find_tools"));
            assert!(!tools.iter().any(|d| d.name == "move_task"));
            msg.tool_calls
                .push(call("find_tools", json!({"query":"move_task"})));
        } else if last.content.contains("move_task") && last.content.contains("invoke_tool_v1") {
            assert!(!tools.iter().any(|d| d.name == "move_task"));
            assert!(tools.iter().any(|d| d.name == "invoke_tool"));
            let found: Value = serde_json::from_str(&last.content).unwrap();
            assert_eq!(found["transport"], "invoke_tool_v1");
            assert_eq!(found["tools"][0]["name"], "move_task");
            msg.tool_calls.push(call(
                "invoke_tool",
                json!({"name":"move_task","arguments":{}}),
            ));
        } else {
            delta("已");
            if last.content == "wait" || last.content == "stop" {
                tokio::time::sleep(Duration::from_millis(if last.content == "wait" {
                    450
                } else {
                    3000
                }))
                .await;
            }
            msg.content = format!("已完成 {}", last.content);
        }
        Ok(Answer {
            message: msg,
            model: "fixture".into(),
            streaming: true,
            ..Default::default()
        })
    }
}

async fn wait_for(app: &Router, auth: &str, path: &str, status: &str) -> Value {
    for _ in 0..100 {
        tokio::time::sleep(Duration::from_millis(25)).await;
        let v = api(app, auth, "GET", path, Value::Null, 200).await;
        let last = v["turns"].as_array().unwrap().last().unwrap().clone();
        if last["status"] == status {
            return last;
        }
        if last["status"] != "running" {
            panic!(
                "unexpected {} error {}",
                last["status"], last["result"]["error_code"]
            )
        }
    }
    panic!("worker timed out")
}
async fn exercise(app: &Router, b: &str, a: &str, c: &str, shared: &str, tools: &TestTools) {
    let chat = api(app, b, "POST", BASE, json!({"title":"agent"}), 201).await;
    let path = format!("{BASE}/{}", chat["id"].as_str().unwrap());
    let send = format!("{path}/messages");
    let payload = |message: &str| json!({"request_id":Uuid::new_v4(),"message":message,"history":[],"mode":"write","approval":"review","connection_id":shared,"write_project_ids":[4]});
    let input = payload("wait");
    api(app, c, "POST", &send, input.clone(), 404).await;
    let private = api(app, c, "POST", BASE, json!({"title":"own"}), 201).await;
    let unauthorized = format!("{BASE}/{}/messages", private["id"].as_str().unwrap());
    api(app, c, "POST", &unauthorized, input.clone(), 400).await;
    let active = api(app, b, "POST", &send, input.clone(), 201).await;
    assert!(!active.to_string().contains("/owner/"));
    let turn = &active["turns"][0]["id"];
    let receipt = json!({"turn_id":turn,"request_id":Uuid::new_v4(),"message":"additional"});
    api(
        app,
        b,
        "POST",
        &format!("{path}/steer"),
        receipt.clone(),
        201,
    )
    .await;
    api(app, b, "POST", &format!("{path}/steer"), receipt, 201).await;
    api(app, b, "POST", &send, payload("busy"), 409).await;
    api(app, b, "DELETE", &path, Value::Null, 409).await;
    api(app, a, "GET", &path, Value::Null, 404).await;
    let second = api(app, b, "POST", BASE, json!({"title":"second"}), 201).await;
    let other = format!("{BASE}/{}", second["id"].as_str().unwrap());
    api(
        app,
        b,
        "POST",
        &format!("{other}/messages"),
        payload("stop"),
        201,
    )
    .await;
    api(app, b, "POST", &format!("{other}/stop"), Value::Null, 201).await;
    wait_for(app, b, &other, "stopped").await;
    let req = Request::builder()
        .uri(format!("{path}/events"))
        .extension(ConnectInfo("127.0.0.1:8080".parse::<SocketAddr>().unwrap()))
        .header(header::AUTHORIZATION, b)
        .header("accept", "text/event-stream; vikunja-events=delta-v1")
        .body(Body::empty())
        .unwrap();
    let stream = app.clone().oneshot(req).await.unwrap();
    assert_eq!(stream.status(), 200);
    assert_eq!(stream.headers()["cache-control"], "no-store, no-transform");
    let body = String::from_utf8(
        to_bytes(stream.into_body(), 1024 * 1024)
            .await
            .unwrap()
            .to_vec(),
    )
    .unwrap();
    assert!(
        body.contains("event: snapshot")
            && body.contains("event: delta")
            && body.contains("additional")
            && body.contains("completed")
    );
    assert!(!body.contains("never-export") && !body.contains("/owner/"));
    let done = wait_for(app, b, &path, "completed").await;
    assert_eq!(done["result"]["reply"], "已完成 additional");
    assert_eq!(done["steering"][0]["status"], "applied");
    let replay = api(app, b, "POST", &send, input, 201).await;
    assert_eq!(replay["turns"].as_array().unwrap().len(), 1);
    let mut png = std::io::Cursor::new(Vec::new());
    image::DynamicImage::new_rgba8(2, 2)
        .write_to(&mut png, image::ImageFormat::Png)
        .unwrap();
    let image = upload(
        app,
        b,
        &format!("{path}/attachments"),
        &png.into_inner(),
        201,
    )
    .await;
    let plain = upload(
        app,
        b,
        &format!("{path}/attachments"),
        b"inline preview",
        201,
    )
    .await;
    let mut move_image = payload("move with image");
    move_image["attachment_ids"] = json!([image["id"], plain["id"], image["id"]]);
    api(
        app,
        b,
        "POST",
        &format!("{other}/messages"),
        move_image.clone(),
        422,
    )
    .await;
    api(app, b, "POST", &send, move_image, 201).await;
    let paused = wait_for(app, b, &path, "awaiting_approval").await;
    assert!(tools.calls.lock().is_empty());
    let discovery = &paused["result"]["actions"][0];
    assert_eq!(discovery["tool"], "find_tools");
    yes(
        "find-write",
        discovery["success"] == true && discovery["result"].as_str().unwrap().contains("move_task"),
    );
    mark("invoke-paused", tools.calls.lock().len());
    assert_eq!(paused["attachments"].as_array().unwrap().len(), 2);
    assert!(!paused.to_string().contains("inline preview"));
    let mut approve = json!({"decision":"approve","turn_id":paused["id"],"operation_id":paused["result"]["pending"]["id"]});
    let review = format!("{path}/review");
    api(app, b, "POST", &review, approve.clone(), 201).await;
    let done = wait_for(app, b, &path, "completed").await;
    assert_eq!(done["result"]["operations"][0]["status"], "succeeded");
    assert_eq!(tools.calls.lock().len(), 1);
    approve["decision"] = "approve".into();
    api(app, b, "POST", &review, approve, 409).await;
    assert_eq!(tools.calls.lock().len(), 1);
    mark("invoke-approved-once", tools.calls.lock().len());
    let op_id = done["result"]["operations"][0]["id"].as_str().unwrap();
    api(
        app,
        b,
        "POST",
        &send,
        payload(&format!("ledger-check:{op_id}")),
        201,
    )
    .await;
    assert_eq!(
        wait_for(app, b, &path, "completed").await["result"]["reply"],
        "ledger received"
    );
    let mut hidden = payload(&format!("get-result-fixture:{op_id}"));
    hidden["write_project_ids"] = json!([8]);
    api(app, b, "POST", &send, hidden, 201).await;
    let denied = wait_for(app, b, &path, "completed").await;
    let blocked = &denied["result"]["actions"][0];
    assert_eq!(blocked["success"], false);
    assert!(!blocked["result"].as_str().unwrap().contains("applied"));
    let mut limited = payload("move");
    limited["write_project_ids"] = json!([8]);
    limited["approval"] = "unattended".into();
    api(app, b, "POST", &send, limited, 201).await;
    let done = wait_for(app, b, &path, "completed").await;
    assert!(
        done["result"]["reply"]
            .as_str()
            .unwrap()
            .contains("TOOL_PERMISSION_DENIED")
    );
    assert_eq!(tools.calls.lock().len(), 1);
    let compact = format!("{path}/compact");
    let start = api(app, b, "POST", &compact, json!({}), 201).await;
    assert_eq!(start["compacting"], true);
    api(app, b, "POST", &compact, json!({}), 409).await;
    api(app, b, "POST", &send, payload("not now"), 409).await;
    api(
        app,
        b,
        "POST",
        &format!("{other}/messages"),
        payload("different conversation"),
        201,
    )
    .await;
    wait_for(app, b, &other, "completed").await;
    let summary = compact_result(app, b, &path).await;
    assert_eq!(summary["compactions"][0]["summary"], "简报");
    assert_eq!(summary["compactions"][0]["through"], 5);
    assert_eq!(summary["turns"], start["turns"]);
    assert_eq!(summary["latest_reply_id"], start["latest_reply_id"]);
    assert_eq!(summary["compact_progress"]["steps"][0]["text"], "");
    api(app, b, "POST", &compact, json!({}), 400).await;
    api(
        app,
        b,
        "POST",
        &send,
        payload("simulate_summary_failure"),
        201,
    )
    .await;
    wait_for(app, b, &path, "completed").await;
    api(app, b, "POST", &compact, json!({}), 201).await;
    let failed = compact_result(app, b, &path).await;
    assert_eq!(failed["compact_error"], "PROVIDER_UNREACHABLE");
    assert_eq!(failed["compactions"], summary["compactions"]);
    api(app, b, "POST", &compact, json!({}), 201).await;
    api(app, b, "POST", &format!("{path}/stop"), Value::Null, 201).await;
    let stop = compact_result(app, b, &path).await;
    assert_eq!(stop["compact_error"], "STOPPED");
    assert_eq!(stop["compactions"], summary["compactions"]);
    let action = payload("move");
    api(app, b, "POST", &send, action, 201).await;
    let pending = wait_for(app, b, &path, "awaiting_approval").await;
    assert!(!pending["result"]["pending"].is_null());
    let cancel = format!("{path}/stop");
    api(app, b, "POST", &cancel, Value::Null, 201).await;
    let stopped = wait_for(app, b, &path, "stopped").await;
    assert!(stopped["result"]["pending"].is_null());
    api(app, b, "POST", &cancel, Value::Null, 201).await;
    assert_eq!(tools.calls.lock().len(), 1);
}

async fn compact_result(app: &Router, auth: &str, path: &str) -> Value {
    for _ in 0..100 {
        tokio::time::sleep(Duration::from_millis(25)).await;
        let v = api(app, auth, "GET", path, Value::Null, 200).await;
        if v["compacting"] == false {
            return v;
        }
    }
    panic!("compaction timed out")
}
mod sharing;

async fn search_cases(app: &Router, a: &str, b: &str, shared: &str) {
    let endpoint = "/api/v2/ai/test";
    let search = json!({"connection_id":"own","web_search":true});
    assert_eq!(
        api(app, a, "POST", endpoint, search, 200).await["search"]["verified"],
        true
    );
    api(
        app,
        b,
        "POST",
        endpoint,
        json!({"web_search":true,"connection_id":shared}),
        404,
    )
    .await;
    let mut draft = json!({"connection":{"id":"own","kind":"chat","name":"draft","base_url":"https://synthetic.example.test/owner/only/v1","protocol":"openai-chat","model":"lab","web_search_protocol":"openai-responses"},"web_search":true});
    assert_eq!(
        api(app, a, "POST", endpoint, draft.clone(), 200).await["search"]["verified"],
        true
    );
    draft["connection"]["web_search_base_url"] = json!("https://other.invalid");
    api(app, a, "POST", endpoint, draft, 422).await;
    let own = api(app, a, "POST", BASE, json!({"title":"private"}), 201).await;
    api(app,a,"POST",&format!("{BASE}/{}/messages",own["id"].as_str().unwrap()),json!({"message":"x","request_id":Uuid::new_v4(),"connection_id":"notshared","search_mode":"required"}),422).await;
    let chat = api(app, b, "POST", BASE, json!({"title":"web"}), 201).await;
    let path = format!("{BASE}/{}", chat["id"].as_str().unwrap());
    for (mode, command, status) in [
        ("auto", "lookup-library", "completed"),
        ("off", "lookup-forbidden", "completed"),
        ("required", "lookup-library", "completed"),
        ("required", "lookup-missing", "failed"),
        ("required", "plain text", "failed"),
    ] {
        let body = json!({"message":command,"request_id":Uuid::new_v4(),"connection_id":shared,"search_mode":mode,
            "tool_modules":{"project_tasks":"off","notes":"off","compass":"off"}});
        api(app, b, "POST", &format!("{path}/messages"), body, 201).await;
        let turn = wait_for(app, b, &path, status).await;
        assert!(!turn.to_string().contains("/owner/"));
        let result = &turn["result"];
        let action = &result["actions"][0];
        match command {
            "lookup-library" => {
                if mode == "required" {
                    yes("search-verified", action["search"]["verified"] == true);
                }
                assert_eq!(action["search"]["verified"], true);
                assert!(
                    action["search"]["endpoint"]
                        .as_str()
                        .unwrap()
                        .starts_with("shared:")
                );
                assert_eq!(action["search"]["sources"][0]["title"], "Library");
                assert_eq!(result["usage"]["input"], 19);
            }
            "lookup-forbidden" => {
                yes("search-off", action["search"].is_object());
                assert!(action["search"].is_null());
                assert!(
                    action["result"]
                        .as_str()
                        .unwrap()
                        .contains("TOOL_PERMISSION_DENIED")
                );
            }
            _ => assert_eq!(result["error_code"], "WEB_SEARCH_UNVERIFIED"),
        }
    }
}

async fn run_cases(app: &Router, b: &str, c: &str, shared: &str, tools: &TestTools) {
    let endpoint = "/api/v2/ai/run";
    for fail in [false, true] {
        let text = format!(
            "obsolete{}{}",
            " text".repeat(1500),
            if fail { "simulate_summary_failure" } else { "" }
        );
        let data = json!({"request_id":Uuid::new_v4(),"connection_id":shared,"message":"over-context",
            "history":[{"role":"user","content":text}]});
        let reply = api(app, b, "POST", endpoint, data, 200).await;
        let checkpoint = &reply["auto_compactions"][0];
        if fail {
            assert_eq!(checkpoint["status"], "failed");
            assert!(reply["reply"].as_str().unwrap_or_default().is_empty())
        } else {
            assert_eq!(checkpoint["status"], "completed");
            assert_eq!(checkpoint["summary"], "简报");
            assert_eq!(reply["budget"]["rounds"], 1);
            assert_eq!(reply["reply"], "resumed");
            assert!(
                checkpoint["after_tokens"].as_i64().unwrap()
                    < checkpoint["before_tokens"].as_i64().unwrap()
            );
        }
    }
    let key = Uuid::new_v4().to_string();
    let command = json!({"request_id":key,"connection_id":shared,"message":"wait","history":[{"role":"user","content":"earlier"}]});
    let duplicate = async {
        tokio::time::sleep(Duration::from_millis(100)).await;
        api(app, b, "POST", endpoint, command.clone(), 409).await;
        let mut other = command.clone();
        other["request_id"] = json!(Uuid::new_v4());
        api(app, b, "POST", endpoint, other, 429).await;
    };
    let (result, _) = tokio::join!(
        api(app, b, "POST", endpoint, command.clone(), 200),
        duplicate
    );
    assert_eq!(result["reply"], "已完成 wait");
    assert!(!result.to_string().contains("/owner/"));
    let replay = api(app, b, "POST", endpoint, command.clone(), 200).await;
    assert_eq!(result, replay);
    let mut changed = command.clone();
    changed["message"] = json!("changed");
    api(app, b, "POST", endpoint, changed, 409).await;
    api(app, c, "POST", endpoint, command, 400).await;
    for history in [
        json!([{"role":"tool","content":"x"}]),
        json!([{"role":"system","content":"x"}]),
        json!([{"role":"user","content":"x","tool_calls":[]}]),
    ] {
        let data = json!({"request_id":Uuid::new_v4(),"connection_id":shared,"message":"wait","history":history});
        api(app, b, "POST", endpoint, data, 422).await;
    }
    let attachment = json!({"request_id":Uuid::new_v4(),"connection_id":shared,"message":"wait","attachment_ids":["x"]});
    api(app, b, "POST", endpoint, attachment, 422).await;
    let before = tools.calls.lock().len();
    for mode in ["review", "unattended"] {
        let data = json!({"request_id":Uuid::new_v4(),"connection_id":shared,"message":"move","mode":"write","approval":mode,"write_project_ids":[4]});
        let ack = api(app, b, "POST", endpoint, data.clone(), 200).await;
        if mode == "review" {
            assert!(!ack["pending"].is_null());
            assert_eq!(tools.calls.lock().len(), before);
        } else {
            assert!(ack["pending"].is_null());
            assert_eq!(tools.calls.lock().len(), before + 1);
            assert_eq!(api(app, b, "POST", endpoint, data, 200).await, ack);
            assert_eq!(tools.calls.lock().len(), before + 1);
        }
    }
}

async fn child_cases(app: &Router, b: &str, shared: &str, tools: &TestTools) {
    let before = tools.calls.lock().len();
    let chat = api(app, b, "POST", BASE, json!({"title":"group"}), 201).await;
    let path = format!("{BASE}/{}", chat["id"].as_str().unwrap());
    for name in ["split-off", "split-on", "split-stop"] {
        let body = json!({"request_id":Uuid::new_v4(),"connection_id":shared,"message":name,
        "enable_subagents":name!="split-off","mode":"write","approval":"unattended","allow_delete":true});
        api(app, b, "POST", &format!("{path}/messages"), body, 201).await;
        if name == "split-stop" {
            for _ in 0..50 {
                let chat = api(app, b, "GET", &path, Value::Null, 200).await;
                if chat["turns"][2]["result"]["subagents"][0]["status"] == "running" {
                    break;
                }
                tokio::time::sleep(Duration::from_millis(25)).await;
            }
            api(app, b, "POST", &format!("{path}/stop"), Value::Null, 201).await;
            let turn = wait_for(app, b, &path, "stopped").await;
            yes(
                "child-cancelled",
                turn["result"]["subagents"][0]["status"] == "stopped",
            );
            assert_eq!(turn["result"]["subagents"][0]["status"], "stopped");
            break;
        }
        let turn = wait_for(app, b, &path, "completed").await;
        let result = &turn["result"];
        let children = &result["subagents"];
        if name == "split-off" {
            yes("child-disabled", result["actions"][0]["success"] == true);
            assert!(children.is_null());
            assert_eq!(result["actions"][0]["success"], false);
        } else {
            mark(
                "child-joined",
                children
                    .as_array()
                    .unwrap()
                    .iter()
                    .filter(|row| row["status"] == "completed")
                    .count(),
            );
            assert_eq!(result["reply"], "joined");
            assert_eq!(children[0]["status"], "completed");
            assert_eq!(children[0]["actions"][0]["success"], false);
            assert_eq!(children[1]["reply"], "child answer");
            assert_eq!(result["usage"]["input"], 66);
            assert_eq!(result["usage"]["output"], 14);
            assert_eq!(result["budget"]["operations"], 2);
        }
        assert_eq!(tools.calls.lock().len(), before);
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
#[ignore = "uses the isolated .81 schema and a local model"]
async fn stop_during_unconfirmed_write() {
    isolated(check_write_fence).await
}

async fn check_write_fence(db: PgPool, _: String) {
    let Harness {
        lab: _lab,
        app,
        b,
        c,
        shared,
        tools,
        ..
    } = harness(&db).await;
    let fence = Arc::new(WriteFence::default());
    *tools.fence.lock() = Some(fence.clone());
    let chat = api(&app, &b, "POST", BASE, json!({"title":"outcome"}), 201).await;
    let path = format!("{BASE}/{}", chat["id"].as_str().unwrap());
    let send = format!("{path}/messages");
    let stop = format!("{path}/stop");
    let request = json!({"request_id":Uuid::new_v4(),"connection_id":shared,"message":"move","mode":"write","approval":"unattended","write_project_ids":[4]});
    api(&app, &b, "POST", &send, request.clone(), 201).await;
    tokio::time::timeout(Duration::from_secs(8), fence.entered.notified())
        .await
        .unwrap();
    api(&app, &c, "POST", &stop, Value::Null, 404).await;
    api(&app, &b, "POST", &stop, Value::Null, 201).await;
    fence.settle.notify_one();
    let turn = wait_for(&app, &b, &path, "failed").await;
    assert_eq!(turn["result"]["error_code"], "WRITE_UNCERTAIN");
    assert_eq!(turn["resume_policy"], "uncertain");
    assert_ne!(turn["retryable"], true);
    let writes = turn["result"]["operations"].as_array().unwrap();
    let id = tools.calls.lock()[0].to_string();
    assert!(
        writes
            .iter()
            .any(|op| op["id"] == id && op["status"] == "unknown")
    );
    api(
        &app,
        &b,
        "POST",
        &format!("{path}/review"),
        json!({"decision":"retry","turn_id":turn["id"]}),
        409,
    )
    .await;
    let replay = api(&app, &b, "POST", &send, request, 201).await;
    assert_eq!(replay["turns"].as_array().unwrap().len(), 1);
    assert_eq!(replay["turns"][0]["resume_policy"], "uncertain");
    assert_eq!(tools.calls.lock().len(), 1);
}
