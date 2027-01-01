//! Exercise the real chat persistence, application operations and ACLs with
//! a deterministic dependency injected in place of every model/network call.
use super::*;
mod assignee_checks;
mod board_checks;
mod browser;
mod collaboration_checks;
mod compass_checks;
mod file_checks;
mod image_checks;
mod note_checks;
mod routine_checks;
mod wellness_checks;
use crate::live::tests::{api, isolated, user};
use astering_agent_runtime::{Answer, Failure, Gateway, Message, Provider};
use axum::Router;
use sha2::{Digest, Sha256};
use std::{
    collections::VecDeque,
    sync::{
        Arc, Mutex,
        atomic::{AtomicUsize, Ordering},
    },
    time::Duration,
};

#[derive(Default)]
struct Fixture {
    calls: Mutex<VecDeque<Call>>,
    downloads: AtomicUsize,
    attachment_context: Mutex<String>,
}
#[async_trait]
impl Gateway for Fixture {
    async fn public_picture(&self, url: url::Url) -> std::result::Result<Vec<u8>, Failure> {
        assert_eq!(url.as_str(), "https://images.example.test/coast.png");
        self.downloads.fetch_add(1, Ordering::SeqCst);
        Ok(png(12))
    }
    async fn request(
        &self,
        _: &Provider,
        messages: &[Message],
        tools: &[Definition],
        _: &mut (dyn FnMut(&str) + Send),
    ) -> std::result::Result<Answer, Failure> {
        *self.attachment_context.lock().unwrap() = messages
            .iter()
            .map(|message| message.attachment_context.as_str())
            .collect::<Vec<_>>()
            .join("\n");
        let mut message = Message::new("assistant", "");
        if let Some(call) = self.calls.lock().unwrap().pop_front() {
            assert!(
                tools.iter().any(|d| d.name == call.function.name),
                "unavailable tool {}",
                call.function.name
            );
            message.tool_calls.push(call)
        } else {
            message.content = "done".into()
        }
        Ok(Answer {
            message,
            model: "fixture".into(),
            ..Default::default()
        })
    }
}
fn png(side: u32) -> Vec<u8> {
    let mut data = std::io::Cursor::new(Vec::new());
    image::DynamicImage::new_rgba8(side, side)
        .write_to(&mut data, image::ImageFormat::Png)
        .unwrap();
    data.into_inner()
}
struct Chat {
    mock: Arc<Fixture>,
    auth: String,
    path: String,
    service: Router,
}
impl Chat {
    async fn new(app: &Application, auth: &str) -> Self {
        let mock = Arc::new(Fixture::default());
        let service = Router::new().nest(
            "/api/v2",
            app.0.conversations.router_with_gateway(
                app.0.auth.clone(),
                Arc::new(app.clone()),
                mock.clone(),
            ),
        );
        let body = json!({"assistant":"chat","persona":"none","connections":[
            {"id":"chat","name":"Share","input_types":["text","image"],"model":"lab","api_key":"never-export","kind":"chat","protocol":"openai-chat","web_search_protocol":"openai-responses","base_url":"https://synthetic.example.test/lab/v1"}]});
        api(&service, auth, "POST", "/ai/settings", body, 200).await;
        let row = api(
            &service,
            auth,
            "POST",
            "/ai/conversations",
            json!({"title":"local project"}),
            201,
        )
        .await;
        let path = format!("/ai/conversations/{}", row["id"].as_str().unwrap());
        Self {
            mock,
            service,
            path,
            auth: auth.into(),
        }
    }
    async fn upload(&self) -> Value {
        self.upload_file("sky.png", &png(8)).await
    }
    async fn upload_file(&self, name: &str, data: &[u8]) -> Value {
        upload_form(
            &self.service,
            &self.auth,
            &format!("{}/attachments", self.path),
            name,
            data,
            StatusCode::CREATED,
        )
        .await
    }
    async fn wait(&self, expected: &str) -> Value {
        for _ in 0..180 {
            tokio::time::sleep(Duration::from_millis(32)).await;
            let response = api(
                &self.service,
                &self.auth,
                "GET",
                &self.path,
                Value::Null,
                200,
            )
            .await;
            let last = response["turns"].as_array().unwrap().last().unwrap();
            if last["status"] == expected {
                return last.clone();
            }
            if last["status"] != "running" {
                panic!(
                    "expected {expected}, status {} code {} actions {}",
                    last["status"], last["result"]["error_code"], last["result"]["actions"]
                )
            }
        }
        panic!("waited too long for {expected}")
    }
    async fn dispatch(&self, name: &str, args: Value, settings: Value, status: &str) -> Value {
        let mut discovery = request("find_tools", json!({"query":name}));
        discovery.id = Uuid::new_v4().simple().to_string();
        let mut action = request("invoke_tool", json!({"name":name,"arguments":args}));
        action.id = Uuid::new_v4().simple().to_string();
        self.mock.calls.lock().unwrap().extend([discovery, action]);
        let mut body = json!({"message":"fixture","request_id":Uuid::new_v4(),"connection_id":"chat","mode":"write","approval":"unattended"});
        body.as_object_mut()
            .unwrap()
            .extend(settings.as_object().unwrap().clone());
        let send = format!("{}/messages", self.path);
        api(&self.service, &self.auth, "POST", &send, body, 201).await;
        self.wait(status).await
    }
    async fn approve(&self, pending: &Value) -> Value {
        let review = format!("{}/review", self.path);
        api(&self.service,&self.auth,"POST",&review,json!({"decision":"approve","turn_id":pending["id"],"operation_id":pending["result"]["pending"]["id"]}),201).await;
        self.wait("completed").await
    }
}
async fn upload_form(
    router: &Router,
    token: &str,
    path: &str,
    name: &str,
    data: &[u8],
    expected: StatusCode,
) -> Value {
    let req = Request::post(format!("/api/v2{path}"))
        .header(header::AUTHORIZATION, token)
        .header(header::CONTENT_TYPE, "multipart/form-data; boundary=TEST");
    let head = format!(
        "--TEST\r\nContent-Disposition: form-data; name=\"file\"; filename=\"{name}\"\r\n\r\n"
    );
    let body = [head.as_bytes(), data, b"\r\n--TEST--\r\n"].concat();
    let response = router
        .clone()
        .oneshot(req.body(Body::from(body)).unwrap())
        .await
        .unwrap();
    assert_eq!(response.status(), expected);
    serde_json::from_slice(&to_bytes(response.into_body(), 1024 * 1024).await.unwrap()).unwrap()
}

fn action(turn: &Value) -> &Value {
    turn["result"]["actions"]
        .as_array()
        .unwrap()
        .last()
        .unwrap()
}
fn verified(turn: &Value) {
    let op = turn["result"]["operations"]
        .as_array()
        .unwrap()
        .last()
        .unwrap();
    assert_eq!(op["tool"], action(turn)["tool"]);
    assert_eq!(op["status"], "succeeded", "{op}");
    assert_eq!(op["verified"], true, "{op}");
    assert_eq!(reply(turn)["verified"], true);
}
fn reply(turn: &Value) -> Value {
    let action = action(turn);
    assert_eq!(action["success"], true, "{action}");
    serde_json::from_str(action["result"].as_str().unwrap()).unwrap()
}
struct Lab {
    app: Application,
    project: i64,
    task: i64,
    owner: Principal,
    reader: Principal,
    visitor: Principal,
    token: String,
    reader_token: String,
    visitor_token: String,
    _headers: HeaderMap,
}
async fn account(app: &Application, id: i64) -> (String, HeaderMap, Principal) {
    let token = user(&app.0.pool, &app.routes(), id).await;
    let mut headers = HeaderMap::new();
    headers.insert(header::AUTHORIZATION, token.parse().unwrap());
    let principal = app.0.auth.authenticate(&headers).await.unwrap();
    (token, headers, principal)
}
async fn lab(app: Application) -> Lab {
    crate::live::tests::install_domains(&app).await;
    let (token, headers, owner) = account(&app, 72).await;
    let (reader_token, _, reader) = account(&app, 73).await;
    let (visitor_token, _, visitor) = account(&app, 74).await;
    let project = post(
        &app,
        "/projects",
        &headers,
        json!({"title":"任务工具 · 海岸"}),
    )
    .await["id"]
        .as_i64()
        .unwrap();
    sqlx::query("INSERT INTO users_projects(user_id,project_id,permission,created,updated) VALUES(73,$1,0,now(),now())").bind(project).execute(&app.0.pool).await.unwrap();
    let task = invoke(
        &app,
        &owner,
        "create_task",
        json!({"project_id":project,"title":"测绘","description":"<p>起点</p><p>终点</p>"}),
    )
    .await
    .unwrap()["id"]
        .as_i64()
        .unwrap();
    Lab {
        app,
        project,
        task,
        owner,
        reader,
        visitor,
        token,
        reader_token,
        visitor_token,
        _headers: headers,
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
#[ignore = "ASTERING_TEST_PG must point at isolated conversations"]
async fn real_chat_file_actions() {
    isolated(file_checks::run).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
#[ignore = "ASTERING_TEST_PG must point at isolated conversations"]
async fn real_image_actions() {
    isolated(image_checks::run).await;
}
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
#[ignore = "ASTERING_TEST_PG must point at isolated conversations"]
async fn real_board_actions() {
    isolated(board_checks::run).await;
}
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
#[ignore = "ASTERING_TEST_PG must point at isolated conversations"]
async fn real_note_actions() {
    isolated(note_checks::run).await;
}
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
#[ignore = "ASTERING_TEST_PG must point at isolated conversations"]
async fn real_compass_actions() {
    isolated(compass_checks::run).await;
}
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
#[ignore = "ASTERING_TEST_PG must point at isolated conversations"]
async fn real_routine_actions() {
    isolated(routine_checks::run).await;
}
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
#[ignore = "ASTERING_TEST_PG must point at isolated conversations"]
async fn real_collaboration_actions() {
    isolated(collaboration_checks::run).await;
}
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
#[ignore = "ASTERING_TEST_PG must point at isolated conversations"]
async fn real_task_assignee_lookup() {
    isolated(assignee_checks::run).await;
}
mod sharing_checks;
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
#[ignore = "ASTERING_TEST_PG must point at isolated conversations"]
async fn real_sharing_actions() {
    isolated(sharing_checks::run).await;
}
mod project_checks;
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
#[ignore = "ASTERING_TEST_PG must point at isolated conversations"]
async fn real_project_actions() {
    isolated(project_checks::run).await;
}
mod batch_checks;
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
#[ignore = "ASTERING_TEST_PG must point at isolated conversations"]
async fn real_batch_actions() {
    isolated(batch_checks::run).await;
}

mod saved_checks;
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
#[ignore = "ASTERING_TEST_PG must point at isolated conversations"]
async fn real_saved_board_actions() {
    isolated(saved_checks::run).await;
}

mod read_checks;

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
#[ignore = "ASTERING_TEST_PG must point at isolated conversations"]
async fn real_read_visibility() {
    isolated(read_checks::run).await;
}

mod legacy;
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
#[ignore = "ASTERING_TEST_PG must point at isolated conversations"]
async fn real_secondary_board_impact() {
    isolated(board_checks::other_views).await;
}
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
#[ignore = "ASTERING_TEST_PG must point at isolated conversations"]
async fn real_wellness_actions() {
    isolated(wellness_checks::run).await;
}
