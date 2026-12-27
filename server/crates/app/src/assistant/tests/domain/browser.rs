//! Exercise the real application and UI, substituting only the remote LLM.
//! This test uses the synthetic schema and the fixture site from live::tests.
use super::*;
use crate::live::tests::browser::run_page;
use tokio::time::sleep;

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
#[ignore = "isolated conversations DB, compiled web bundle and Chromium"]
async fn assistant_board_journey() {
    isolated(check).await;
}

struct Script {
    task: i64,
    title: &'static str,
    step: AtomicUsize,
}

#[async_trait]
impl Gateway for Script {
    async fn request(
        &self,
        provider: &Provider,
        messages: &[Message],
        tools: &[Definition],
        delta: &mut (dyn FnMut(&str) + Send),
    ) -> std::result::Result<Answer, Failure> {
        assert_eq!(provider.model(), "lab");
        assert!(
            messages
                .iter()
                .any(|m| m.role == "user" && m.content.contains(self.title))
        );
        let mut message = Message::new("assistant", "");
        let args = json!({"id":self.task, "title":self.title});
        let call = match self.step.fetch_add(1, Ordering::SeqCst) {
            0 => Some(request("get_task", json!({"id":self.task}))),
            1 => Some(request("find_tools", json!({"query":"update_task"}))),
            2 => Some(request(
                "invoke_tool",
                json!({"name":"update_task","arguments":args}),
            )),
            3 => {
                for part in ["已更新任务标题", "为「", self.title, "」。"] {
                    message.content.push_str(part);
                    delta(part);
                    sleep(Duration::from_millis(220)).await;
                }
                None
            }
            _ => panic!("unexpected additional model request"),
        };
        if let Some(mut action) = call {
            assert!(tools.iter().any(|d| d.name == action.function.name));
            action.id = Uuid::new_v4().simple().to_string();
            message.tool_calls.push(action);
            sleep(Duration::from_millis(460)).await;
        }
        Ok(Answer {
            message,
            model: "lab".into(),
            streaming: true,
            ..Default::default()
        })
    }
}

async fn check(app: Application) {
    let lab = lab(app).await;
    let app = &lab.app;
    let views = invoke(
        app,
        &lab.owner,
        "list_project_views",
        json!({"project_id":lab.project}),
    )
    .await
    .unwrap();
    let view = views["views"]
        .as_array()
        .unwrap()
        .iter()
        .find(|v| v["view_kind"] == "kanban")
        .unwrap()["id"]
        .as_i64()
        .unwrap();
    let pass = Uuid::new_v4().simple().to_string();
    sqlx::query("UPDATE users SET password=$1 WHERE id=72")
        .bind(bcrypt::hash(&pass, 4).unwrap())
        .execute(&app.0.pool)
        .await
        .unwrap();
    let _settings = Chat::new(app, &lab.token).await;
    let mut before = "测绘";
    for (width, title) in [(1366, "核对海岸剖面基准点"), (390, "复核潮位观测记录")]
    {
        let calls = Arc::new(Script {
            task: lab.task,
            title,
            step: AtomicUsize::new(0),
        });
        let ai = app.0.conversations.router_with_gateway(
            app.0.auth.clone(),
            Arc::new(app.clone()),
            calls.clone(),
        );
        run_page(
            app.routes_with_assistant(ai),
            "tests/assistant-board.mjs",
            width,
            &pass,
            &[
                ("PROJECT", lab.project.to_string()),
                ("VIEW", view.to_string()),
                ("TARGET", lab.task.to_string()),
                ("TITLE", title.to_owned()),
                ("BEFORE", before.to_owned()),
            ],
        )
        .await;
        assert_eq!(calls.step.load(Ordering::SeqCst), 4);
        let persisted = sqlx::query_scalar::<_, String>(
            "SELECT title FROM tasks WHERE id=$1 AND project_id=$2",
        )
        .bind(lab.task)
        .bind(lab.project)
        .fetch_one(&app.0.pool)
        .await
        .unwrap();
        assert_eq!(persisted, title);
        before = title;
    }
}
