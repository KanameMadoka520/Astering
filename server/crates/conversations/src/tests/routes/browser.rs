//! Start real Rust and Vite processes bound only to loopback. The app can only
//! see the new random schema and fixture root, never the main candidate.
use super::*;
use std::process::Command;

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
#[ignore = "runs a local browser against a new schema on the conversations lab"]
async fn browser_journey() {
    isolated(go).await;
}

fn seed(lab: &Lab, count: usize, kind: &str) {
    let result = Command::new(env::var_os("ASTERING_TEST_ORACLE").unwrap())
        .arg(lab.0.path())
        .arg(count.to_string())
        .arg(kind)
        .stdout(std::process::Stdio::null())
        .status()
        .unwrap();
    assert!(result.success());
}

async fn go(db: PgPool, schema: String) {
    prep(&db).await;
    for table in sqlx::query_scalar::<_,String>("SELECT tablename::text FROM pg_tables WHERE schemaname='public' AND tablename NOT IN (SELECT tablename FROM pg_tables WHERE schemaname=current_schema())").fetch_all(&db).await.unwrap(){
        assert!(table.bytes().all(|b|b.is_ascii_alphanumeric()||b==b'_'));
        sqlx::QueryBuilder::<sqlx::Postgres>::new("CREATE TABLE \"").push(&table).push("\" (LIKE public.\"").push(&table).push("\" INCLUDING ALL)").build().execute(&db).await.unwrap();
    }
    let account_test = env::var("ASTERING_ACCOUNT_ONLY").as_deref() == Ok("1");
    let site = if account_test {
        "https://127.0.0.1:13786/"
    } else {
        "http://127.0.0.1:13786/"
    };
    let barrier = tempfile::tempdir().unwrap();
    let second_pw = Uuid::new_v4().simple().to_string();
    let password = Uuid::new_v4().simple().to_string();
    sqlx::query("INSERT INTO users (id,username,email,issuer,password,is_admin,created,updated)
                  VALUES ($1,'synthetic-reader','reader@example.test','local',$2,false,now(),now())")
        .bind(A.0).bind(bcrypt::hash(&password,4).unwrap()).execute(&db).await.unwrap();

    sqlx::query("INSERT INTO users (id,username,email,issuer,password,is_admin,created,updated)
                  VALUES ($1,'synthetic-member','member@example.test','local',$2,false,now(),now())")
        .bind(B.0).bind(bcrypt::hash(&second_pw,4).unwrap()).execute(&db).await.unwrap();
    let lab = Lab::new();
    let replay = Lab::new();
    seed(&lab, 70, "1");
    seed(&replay, 1, "detail");
    let long = Uuid::parse_str("018cf7ac-cee6-798d-9888-000000000000").unwrap();
    let mut record: Value =
        serde_json::from_slice(&replay.files(A).load_record(long).unwrap().1).unwrap();
    record["title"] = json!("行星测绘 · 观测数据回顾与任务安排");
    record["pinned"] = json!(true);
    record["archived"] = json!(false);
    record["read_through_reply_id"] = json!("");
    record["turns"][999]["status"] = json!("completed");
    record["turns"][999]["result"]["error_code"] = json!("");
    record["turns"][999]["result"]["model"] = json!("synthetic");
    record["turns"][999]["prompt"] = json!("把目前的测量结果和还需复核的事项整理成一份简报。");
    record["turns"][999]["result"]["reply"] = json!(
        "### 本次观测\n\n已整理样本，**近岸测线**需要补测。\n\n- 校对三处断点\n- 对齐传感器时间\n\n[工作台](/) · [公开资料](https://example.test/a) ![禁止联网](https://example.test/not-allowed.jpg) <img src='https://example.test/injected.png'>"
    );
    lab.write(A, long, &record);
    let id = Uuid::new_v4();
    let mut short = example(id);
    short["title"] = json!("接下来一周的安排");
    short["pinned"] = json!(true);
    let mut png = std::io::Cursor::new(Vec::new());
    image::DynamicImage::new_rgb8(48, 48)
        .write_to(&mut png, image::ImageFormat::Png)
        .unwrap();
    let hash = digest(png.get_ref());
    short["turns"][0]["attachments"] = json!([
        {"id":hash,"name":"prior.png","mime":"image/png","size":png.get_ref().len()},
        {"id":"a".repeat(64),"name":"missing.png","mime":"image/png","size":12}
    ]);
    fs::create_dir_all(lab.account(A).join("attachments")).unwrap();
    lab.files(A)
        .put_legacy_fixture(&hash, png.get_ref())
        .unwrap();
    lab.write(A, id, &short);
    let url = format!(
        "{}?options[search_path]={schema}",
        env::var("ASTERING_TEST_PG").unwrap()
    );
    let check = PgPool::connect(&url).await.unwrap();
    assert_eq!(
        sqlx::query_scalar::<_, String>("SELECT current_schema()::text")
            .fetch_one(&check)
            .await
            .unwrap(),
        schema
    );
    check.close().await;
    let addr = std::net::TcpListener::bind("127.0.0.1:0")
        .unwrap()
        .local_addr()
        .unwrap();
    let simulated = if env::var("ASTERING_TEST_MODEL").as_deref() == Ok("local") {
        Some(
            simulation::serve(
                db.clone(),
                &lab,
                site,
                account_test.then(|| barrier.path().to_owned()),
            )
            .await,
        )
    } else {
        None
    };
    let isolated_files = tempfile::tempdir().unwrap();
    let mut child = Command::new("../../target/debug/astering")
        .env_clear()
        .env("DATABASE_URL", url)
        .env("ASTERING_SERVICE_SECRET", SECRET)
        .env("ASTERING_SERVICE_INTERFACE", addr.to_string())
        .env("ASTERING_SERVICE_PUBLICURL", site)
        .env("ASTERING_RATELIMIT_NOAUTHLIMIT", "200")
        .env(
            "ASTERING_FILES_BASEPATH",
            if simulated.is_some() {
                isolated_files.path()
            } else {
                lab.0.path()
            },
        )
        .spawn()
        .unwrap();
    let mut browser = Command::new("node");
    browser
        .current_dir("../../../web")
        .arg("src/conversations/journey.mjs")
        .env("ASTERING_FIXTURE_PASSWORD", password)
        .env("ASTERING_FIXTURE_API", format!("http://{addr}"))
        .env("ASTERING_FIXTURE_LONG", long.to_string())
        .env("ASTERING_FIXTURE_SHORT", id.to_string())
        .env_remove("ASTERING_FIXTURE_MODEL");
    if account_test {
        assert!(simulated.is_some());
        browser
            .env("ASTERING_TEST_GATE", barrier.path())
            .env("ASTERING_SECOND_PASSWORD", second_pw);
    }
    if let Some((base, _)) = &simulated {
        browser.env("ASTERING_FIXTURE_MODEL", base);
    }
    let result = tokio::task::spawn_blocking(move || browser.status())
        .await
        .unwrap();
    if let Some((_, task)) = simulated {
        task.abort();
        let _ = task.await;
    }
    let _ = child.kill();
    let _ = child.wait();
    assert!(result.unwrap().success());
}

mod simulation {
    use super::*;
    use astering_agent_runtime::{Answer, Failure, Function, Gateway, Message, Provider};
    use astering_identity::Principal;
    #[derive(Clone)]
    struct Local(Option<std::path::PathBuf>);
    impl Local {
        // File rendezvous only. No test route, HTTP control or token capture.
        fn mark(&self, name: &str, body: &str) {
            let root = self.0.as_ref().unwrap();
            let path = root.join(name);
            if std::fs::exists(&path).unwrap() {
                std::fs::write(root.join("duplicate"), name).unwrap();
                panic!("unexpected repeated side effect");
            }
            std::fs::write(path, body).unwrap()
        }
        async fn barrier(&self, name: &str, body: &str) {
            self.mark(name, body);
            let path = self.0.as_ref().unwrap().join(format!("{name}.continue"));
            let limit = tokio::time::Instant::now() + std::time::Duration::from_secs(75);
            while !std::fs::exists(&path).unwrap() {
                assert!(tokio::time::Instant::now() < limit);
                tokio::time::sleep(std::time::Duration::from_millis(40)).await;
            }
        }
    }

    #[async_trait]
    impl astering_agent_runtime::mcp::Peer for Local {
        fn info(&self) -> (&str, &str) {
            ("Synthetic peer", "1")
        }
        async fn catalog(&mut self) -> std::result::Result<Vec<Value>, Failure> {
            Ok(vec![
                json!({"name":"inspect","description":"Synthetic test","inputSchema":{"type":"object"}}),
            ])
        }
        async fn call(&mut self, _: &str, _: &Value) -> std::result::Result<Value, Failure> {
            panic!("a browser probe must not execute a remote tool")
        }
    }
    #[async_trait]
    impl Gateway for Local {
        async fn mcp(
            &self,
            endpoint: astering_agent_runtime::mcp::Endpoint,
        ) -> std::result::Result<Box<dyn astering_agent_runtime::mcp::Peer>, Failure> {
            assert_eq!(endpoint.url(), "https://remote.invalid/mcp");
            Ok(Box::new(self.clone()))
        }
        async fn search(
            &self,
            p: &astering_agent_runtime::SearchProvider,
            q: &str,
        ) -> std::result::Result<astering_agent_runtime::SearchReport, Failure> {
            use astering_agent_runtime::{SearchReport, Source};
            assert!(matches!(q, "Astering official documentation" | "library"));
            assert_eq!(p.protocol(), "openai-responses");
            Ok(SearchReport {
                endpoint: p.endpoint().into(),
                protocol: p.protocol().into(),
                query: q.into(),
                verified: true,
                sources: vec![Source {
                    title: "Library · 安排".into(),
                    url: "https://city.example/library".into(),
                    snippet: "<b>plain text</b>".into(),
                }],
                ..Default::default()
            })
        }

        async fn request(
            &self,
            provider: &Provider,
            messages: &[Message],
            tools: &[Definition],
            delta: &mut (dyn FnMut(&str) + Send),
        ) -> std::result::Result<Answer, Failure> {
            assert_eq!(provider.model(), "local-simulator");
            let last = messages.last().unwrap();
            let mut answer = Message::new("assistant", "");
            if messages[0].content.starts_with("Summarize earlier turns") {
                assert!(tools.is_empty());
                delta("合成");
                tokio::time::sleep(Duration::from_millis(650)).await;
                answer.content = "合成摘要".into();
            } else if last.content == "simulate_tape" {
                // Emit actual text deltas into the Rust SSE transport. The
                // reference definition arrives after its first use.
                let mut chunks = vec![
                    "## Coastal record\n\nKeep this reading anchor. [Details][site]\n\n".to_owned(),
                    "<img src=\"https://example.test/blocked.png\">\n\n![external](https://example.test/blocked.webp)\n\n".to_owned(),
                ];
                for index in 0..28 {
                    chunks.push(format!(
                        "### Station {index}\n\n{}",
                        "近岸增量记录 **steady** ".repeat(9)
                    ));
                    chunks.push(" *field notes*\n\n".to_owned());
                }
                chunks.push("|A|B|C|D|E|F|G|H|I|J|\n|--|--|--|--|--|--|--|--|--|--|\n".to_owned());
                for index in 0..60 {
                    chunks.push(format!(
                        "|{index}|first|second|**third**|north|south|west|east|sample|reading|\n"
                    ));
                }
                chunks.push("\n```ts\n".to_owned());
                for i in 0..64 {
                    chunks.push(format!(
                        "const row{i} = '<img src=x> {}';\n",
                        "海面 ".repeat(32)
                    ));
                }
                chunks.push(
                    "```\n\n[site]: https://example.test/shore\n\nStream complete".to_owned(),
                );
                for chunk in chunks {
                    delta(&chunk);
                    answer.content.push_str(&chunk);
                    tokio::time::sleep(Duration::from_millis(32)).await;
                }
            } else if last.content == "simulate_group" {
                assert!(tools.iter().any(|d| d.name == "delegate_tasks"));
                answer.tool_calls.push(Call {
                    id: Uuid::new_v4().to_string(),
                    kind: "function".into(),
                    function: Function {
                        name: "delegate_tasks".into(),
                        arguments: r#"{"tasks":[{"goal":"时间安排"},{"goal":"资料检查"}]}"#.into(),
                    },
                })
            } else if matches!(last.content.as_str(), "时间安排" | "资料检查") {
                assert!(
                    !tools
                        .iter()
                        .any(|t| t.name == "delegate_tasks" || t.name == "test_only")
                );
                answer.content = "核实完成".into();
            } else if last.content.contains("all_joined") {
                answer.content = "已汇总".into();
            } else if last.content == "simulate_web" {
                assert_eq!(tools.len(), 1);
                assert_eq!(tools[0].name, "web_search");
                answer.tool_calls.push(Call {
                    id: Uuid::new_v4().to_string(),
                    kind: "function".into(),
                    function: Function {
                        name: "web_search".into(),
                        arguments: r#"{"query":"library"}"#.into(),
                    },
                })
            } else if last.content == "simulate_clarify" {
                assert!(tools.iter().any(|t| t.name == "ask_user"));
                answer.tool_calls.push(Call {
                    id: Uuid::new_v4().to_string(),
                    kind: "function".into(),
                    function: Function {
                        name: "ask_user".into(),
                        arguments: json!({"question":"请确认时间","choices":["十点","十一点"]})
                            .to_string(),
                    },
                });
            } else if self.0.is_some() && last.content == "gate-send" {
                delta("A-private-in-progress");
                self.barrier("send", "ready").await;
                answer.content = "A-private-finished".into();
            } else if self.0.is_some()
                && matches!(
                    last.content.as_str(),
                    "gate-tool" | "gate-revoke" | "gate-mcp"
                )
            {
                assert!(tools.iter().any(|d| d.name == "test_only"));
                let value = match last.content.as_str() {
                    "gate-revoke" => {
                        assert!(provider.endpoint().starts_with("shared:"));
                        self.barrier("revoke", "ready").await;
                        19
                    }
                    "gate-mcp" => {
                        self.barrier("mcp", "ready").await;
                        21
                    }
                    _ => 17,
                };
                answer.tool_calls.push(Call {
                    id: Uuid::new_v4().to_string(),
                    kind: "function".into(),
                    function: Function {
                        name: "test_only".into(),
                        arguments: json!({"value":value}).to_string(),
                    },
                });
            } else if last.content == "simulate_review" {
                assert!(tools.iter().any(|t| t.name == "test_only"));
                answer.tool_calls.push(Call {
                    id: Uuid::new_v4().to_string(),
                    kind: "function".into(),
                    function: Function {
                        name: "test_only".into(),
                        arguments: r#"{"value":7}"#.into(),
                    },
                });
            } else {
                delta("模拟结果");
                let wait = match last.content.as_str() {
                    "simulate_wait" => 2500,
                    "simulate_stop" => 10000,
                    _ => 180,
                };
                tokio::time::sleep(Duration::from_millis(wait)).await;
                answer.content = format!("模拟结果 · {}", last.content);
            }
            Ok(Answer {
                message: answer,
                model: "local-simulator".into(),
                streaming: true,
                ..Default::default()
            })
        }
    }

    #[async_trait]
    impl Tools for Local {
        async fn catalog(
            &self,
            actor: &Principal,
            _options: &Options,
        ) -> std::result::Result<Vec<Definition>, ToolError> {
            assert!(actor.user_id.get() == A.0 || self.0.is_some() && actor.user_id.get() == B.0);
            Ok(vec![Definition {
                module: Module::ProjectTasks,
                effect: Effect::Write,
                name: "test_only".into(),
                core: true,
                description: "Synthetic preview".into(),
                parameters: json!({"type":"object"}),
            }])
        }
        async fn prepare(
            &self,
            actor: &Principal,
            call: &Call,
        ) -> std::result::Result<Plan, ToolError> {
            if self.0.is_some() && matches!(call.args()?["value"].as_i64(), Some(19 | 21)) {
                self.mark("unexpected-plan", "stale grant");
                return Err(ToolError::Denied);
            }
            assert_eq!(actor.user_id.get(), A.0);
            Ok(Plan {
                project_ids: vec![2],
                version: "demo".into(),
                before: json!({"value":6}),
                after: call.args()?,
                ..Default::default()
            })
        }
        async fn execute(
            &self,
            actor: &Principal,
            _: &Call,
            plan: &Plan,
            _: Uuid,
        ) -> std::result::Result<Value, ToolError> {
            if self.0.is_some() {
                if plan.after["value"] != 17 || actor.user_id.get() != A.0 {
                    self.mark("unexpected-write", "wrong owner");
                    return Err(ToolError::Denied);
                }
                self.barrier("tool", &actor.user_id.get().to_string()).await;
            }
            assert_eq!(actor.user_id.get(), A.0);
            Ok(json!({"simulated":plan.after}))
        }
    }
    pub(super) async fn serve(
        db: PgPool,
        lab: &Lab,
        site: &str,
        barrier: Option<std::path::PathBuf>,
    ) -> (String, tokio::task::JoinHandle<()>) {
        let mut cfg = json!({"assistant":"only","connections":[{"id":"only","name":"离线样本","model":"local-simulator",
            "api_key":"never-export","web_search_protocol":"openai-responses","kind":"chat","base_url":"https://synthetic.example.test/v1"}]});
        if barrier.is_some() {
            let source = Uuid::new_v4().to_string();
            let grant = Uuid::new_v4().to_string();
            cfg["share_sources"] = json!({"only":source});
            sqlx::query("INSERT INTO ai_connection_shares(id,owner_id,recipient_id,source_id,created,allow_automations) VALUES($1,$2,$3,$4,now(),false)")
                .bind(&grant).bind(A.0).bind(B.0).bind(source).execute(&db).await.unwrap();
            let guest = json!({"assistant":format!("shared-{grant}"),"connections":[]});
            Files::settings(lab.0.path(), &lab.1.0.key, B, true)
                .unwrap()
                .save_settings(serde_json::to_vec(&guest).unwrap(), || Ok(()))
                .unwrap();
        }
        Files::settings(lab.0.path(), &lab.1.0.key, A, true)
            .unwrap()
            .save_settings(serde_json::to_vec(&cfg).unwrap(), || Ok(()))
            .unwrap();
        let auth = Identity::new(db, IdentityConfig::new(SECRET, site).unwrap());
        let registry = Directory::new(lab.0.path(), SECRET, 50).unwrap();
        let local = Arc::new(Local(barrier));
        let app = Router::new().nest(
            "/api/v2",
            registry.configured(auth, vec![A.0], local.clone(), local),
        );
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        let task = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        (base, task)
    }
}
