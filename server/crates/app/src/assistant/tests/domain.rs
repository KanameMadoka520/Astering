//! Exercise the real chat persistence, application operations and ACLs with
//! a deterministic dependency injected in place of every model/network call.
use super::*;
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
        _: &[Message],
        tools: &[Definition],
        _: &mut (dyn FnMut(&str) + Send),
    ) -> std::result::Result<Answer, Failure> {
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
        let path = format!("/api/v2{}/attachments", self.path);
        let req = Request::post(path)
            .header(header::AUTHORIZATION, &self.auth)
            .header(header::CONTENT_TYPE, "multipart/form-data; boundary=TEST");
        let body=[b"--TEST\r\nContent-Disposition: form-data; name=\"file\"; filename=\"sky.png\"\r\nContent-Type: image/png\r\n\r\n".as_slice(),&png(8),b"\r\n--TEST--\r\n"].concat();
        let response = self
            .service
            .clone()
            .oneshot(req.body(Body::from(body)).unwrap())
            .await
            .unwrap();
        assert_eq!(response.status().as_u16(), 201);
        serde_json::from_slice(&to_bytes(response.into_body(), 1024 * 1024).await.unwrap()).unwrap()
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
        let mut action = request(name, args);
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
fn action(turn: &Value) -> &Value {
    turn["result"]["actions"]
        .as_array()
        .unwrap()
        .last()
        .unwrap()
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
    // live::tests::isolated creates a fresh, random schema on the designated
    // conversations database, removes it on panic, and creates identity tables.
    // Copy DDL only. Never share sequence counters or rows with public.
    sqlx::raw_sql(r#"
    DO $block$
    DECLARE tbl text;
    BEGIN
      IF current_schema !~ '^live_[0-9a-f]{32}$' THEN RAISE EXCEPTION 'expected isolated schema'; END IF;
      FOR tbl IN SELECT tablename FROM pg_tables WHERE schemaname='public' AND NOT EXISTS
        (SELECT FROM pg_tables own WHERE own.schemaname=current_schema AND own.tablename=pg_tables.tablename)
      LOOP
        EXECUTE format('CREATE TABLE %I (LIKE public.%I INCLUDING ALL)',tbl,tbl);
        IF EXISTS(SELECT FROM information_schema.columns WHERE table_schema='public' AND table_name=tbl AND column_name='id' AND column_default LIKE 'nextval%') THEN
          EXECUTE format('CREATE SEQUENCE %I OWNED BY %I.id',tbl||'_seq',tbl);
          EXECUTE format('ALTER TABLE %I ALTER COLUMN id SET DEFAULT nextval(%L)',tbl,tbl||'_seq');
        END IF;
      END LOOP;
    END $block$;"#).execute(&app.0.pool).await.unwrap();
    let (token, headers, owner) = account(&app, 72).await;
    let (_, _, reader) = account(&app, 73).await;
    let (_, _, visitor) = account(&app, 74).await;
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
        _headers: headers,
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
#[ignore = "ASTERING_TEST_PG must point at isolated conversations"]
async fn real_image_actions() {
    isolated(|app|async{
        let Lab{app,project,task,owner,reader,visitor,token,..}=lab(app).await;
        let service=Chat::new(&app,&token).await;
        let image=service.upload().await;
        let params=json!({"project_id":project});
        let read=||invoke(&app,&reader,"get_project_background",params.clone());
        assert_eq!(read().await.unwrap()["has_background"],false);
        assert!(invoke(&app,&visitor,"get_project_background",params.clone()).await.is_err());
        let set=json!({"project_id":project,"source_id":image["id"],"request_review":true});
        assert!(app.check_image_destination(&reader,&request("set_project_background",set.clone())).await.is_err());
        let draft=service.dispatch("list_project_background_images",json!({}),json!({}),"completed").await;
        assert_eq!(reply(&draft)["items"],json!([]));
        let sent=service.dispatch("list_project_background_images",json!({}),json!({"attachment_ids":[image["id"]]}),"completed").await;
        assert_eq!(reply(&sent)["items"][0]["source_id"],image["id"]);
        let denied=service.dispatch("set_project_background",set.clone(),json!({"write_project_ids":[project+1]}),"completed").await;
        assert_eq!(action(&denied)["success"],false);
        let pending=service.dispatch("set_project_background",set,json!({}),"awaiting_approval").await;
        let preview:Value=serde_json::from_str(pending["result"]["pending"]["after"].as_str().unwrap()).unwrap();
        assert!(preview["preview_jpeg"].as_str().unwrap().len()>40);
        let committed=service.approve(&pending).await;
        assert_eq!(reply(&committed)["reused"],true);
        let id=reply(&committed)["drive_file_id"].as_i64().unwrap();
        let seen=read().await.unwrap();
        assert_eq!(seen,json!({"project_id":project,"has_background":true}));
        assert_eq!(invoke(&app,&owner,"get_project_background",params.clone()).await.unwrap()["drive_file_id"],id);
        let cleared=service.dispatch("clear_project_background",params,json!({}),"completed").await;
        assert_eq!(reply(&cleared)["has_background"],false);
        let layout=||invoke(&app,&owner,"get_task_description_layout",json!({"id":task}));
        let body=layout().await.unwrap();
        let insert=json!({"id":task,"attachment_id":image["id"],"description_version":body["description_version"],"position":"after","block_index":0,"alt":"海岸"});
        let inserted=service.dispatch("insert_chat_image",insert.clone(),json!({}),"completed").await;
        let attachment=reply(&inserted)["attachment_id"].as_i64().unwrap();
        let stale=service.dispatch("insert_chat_image",insert,json!({}),"completed").await;
        assert_eq!(action(&stale)["success"],false);
        let target=|v:&Value|json!({"id":task,"description_version":v["description_version"],"image_index":0,"image_hash":v["images"][0]["image_hash"]});
        let body=layout().await.unwrap();
        assert_eq!(body["images"][0]["alt"],"海岸");
        let mut update=target(&body);
        update["alt"]="群星".into();
        let changed=service.dispatch("update_task_description_image",update,json!({}),"completed").await;
        assert_eq!(reply(&changed)["verified"],true);
        let body=layout().await.unwrap();
        assert_eq!(body["images"][0]["alt"],"群星");
        let removed=service.dispatch("remove_task_description_image",target(&body),json!({}),"completed").await;
        assert_eq!(reply(&removed)["preserved_original"],true);
        assert_eq!(layout().await.unwrap()["images"],json!([]));
        let url="https://images.example.test/coast.png";
        let save=json!({"source_id":format!("{:x}",Sha256::digest(format!("web-image\n{url}").as_bytes()))});
        let denied=service.dispatch("save_chat_image_to_drive",save.clone(),json!({"message":url,"search_mode":"off"}),"completed").await;
        assert_eq!(action(&denied)["success"],false);
        assert_eq!(service.mock.downloads.load(Ordering::SeqCst),0);
        let imported=service.dispatch("save_chat_image_to_drive",save.clone(),json!({"message":url}),"completed").await;
        assert_eq!(reply(&imported)["reused"],false);
        let reused=service.dispatch("save_chat_image_to_drive",save,json!({"search_mode":"off"}),"completed").await;
        assert_eq!(reply(&reused)["reused"],true);
        assert_eq!(reply(&imported)["drive_file_id"],reply(&reused)["drive_file_id"]);
        assert_eq!(service.mock.downloads.load(Ordering::SeqCst),1);
        api(&service.service,&token,"DELETE",&service.path,Value::Null,204).await;
        let proof=sqlx::query_scalar::<_,i64>("SELECT count(*) FROM task_attachments WHERE task_id=$1 AND id=$2 AND file_id=$3").bind(task).bind(attachment).bind(id).fetch_one(&app.0.pool).await.unwrap();
        assert_eq!(proof,1);
    }).await;
}
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
#[ignore = "ASTERING_TEST_PG must point at isolated conversations"]
async fn real_board_actions() {
    isolated(|app|async{
        let Lab{app,project,task,owner,reader,visitor,token,..}=lab(app).await;
        let chat=Chat::new(&app,&token).await;
        let views=invoke(&app,&reader,"list_project_views",json!({"project_id":project})).await.unwrap();
        let board=views["views"].as_array().unwrap().iter().find(|r|r["view_kind"]=="kanban").unwrap();
        let view=board["id"].as_i64().unwrap();
        assert_eq!(board["bucket_count"],3);
        let read=json!({"project_id":project,"view_id":view});
        let base=invoke(&app,&reader,"list_buckets",read.clone()).await.unwrap();
        let first=base["buckets"][0]["id"].as_i64().unwrap();
        let end=base["buckets"][2]["id"].as_i64().unwrap();
        assert_eq!(base["total"],3);
        assert!(invoke(&app,&visitor,"list_buckets",read.clone()).await.is_err());
        let create=json!({"project_id":project,"view_id":view,"title":"待复核","after_bucket_id":first,"limit":1});
        assert!(app.prepare(&reader,&request("create_bucket",create.clone())).await.is_err());
        let made=chat.dispatch("create_bucket",create,json!({}),"completed").await;
        let lane=reply(&made)["bucket_id"].as_i64().unwrap();
        assert_eq!(reply(&made)["order"],2);
        let update=json!({"project_id":project,"view_id":view,"bucket_id":lane,"title":"待归档","after_bucket_id":end});
        let position=invoke(&app,&owner,"update_bucket",update).await.unwrap();
        assert_eq!(position["order"],4);
        assert_eq!(position["bucket"]["limit"],1);
        let set=json!({"project_id":project,"view_id":view,"default_bucket_id":first,"done_bucket_id":end});
        let (_,_,editor)=account(&app,75).await;
        sqlx::query("INSERT INTO users_projects(user_id,project_id,permission,created,updated) VALUES(75,$1,1,now(),now())").bind(project).execute(&app.0.pool).await.unwrap();
        assert!(app.prepare(&editor,&request("set_view_buckets",set.clone())).await.is_err());
        invoke(&app,&owner,"set_view_buckets",set).await.unwrap();
        let place=|id:i64,bucket:i64|json!({"project_id":project,"view_id":view,"bucket_id":bucket,"task_id":id});
        let policy=json!({"project_id":project,"view_id":view,"task_id":task,"repeat_return_mode":"bucket","repeat_return_bucket_id":lane});
        let rule=invoke(&app,&editor,"set_task_repeat_bucket",policy).await.unwrap();
        assert_eq!(rule["repeat_return_bucket_id"],lane);
        let pull=invoke(&app,&reader,"get_task_repeat_bucket",json!({"project_id":project,"view_id":view,"task_id":task})).await.unwrap();
        assert_eq!(pull["repeat_return_bucket_id"],lane);
        let card=invoke(&app,&editor,"move_task_to_bucket",place(task,end)).await.unwrap();
        assert_eq!(card["task"]["done"],true);
        let reopened=invoke(&app,&editor,"move_task_to_bucket",place(task,lane)).await.unwrap();
        assert_eq!(reopened["task"]["done"],false);
        let take=invoke(&app,&reader,"list_buckets",json!({"project_id":project,"view_id":view,"bucket_id":lane,"page":1})).await.unwrap();
        assert_eq!(take["total"],1);
        assert_eq!(take["bucket"]["full"],true);
        assert_eq!(take["tasks"][0]["id"],task);
        let schedule=json!({"project_id":project,"title":"第二次观察","due_date":"2029-01-03T08:30:00Z"});
        let second=invoke(&app,&owner,"create_task",schedule).await.unwrap()["id"].as_i64().unwrap();
        let calendar=json!({"project_id":project,"from":"2029-01-01","to":"2029-01-04","timezone":"Asia/Shanghai","per_page":1});
        let events=invoke(&app,&reader,"list_calendar_events",calendar.clone()).await.unwrap();
        assert_eq!(events["items"][0]["id"],second);
        assert_eq!(events["per_page"],1);
        assert!(invoke(&app,&editor,"move_task_to_bucket",place(second,lane)).await.is_err());
        let remove=request("delete_bucket",json!({"project_id":project,"view_id":view,"bucket_id":lane}));
        let stale=app.prepare(&editor,&remove).await.unwrap();
        assert_eq!(stale.after["moved_task_count"],1);
        invoke(&app,&editor,"update_bucket",json!({"project_id":project,"view_id":view,"bucket_id":lane,"limit":3})).await.unwrap();
        assert!(app.execute(&editor,&remove,&stale,Uuid::new_v4()).await.is_err());
        invoke(&app,&editor,"move_task_to_bucket",place(second,lane)).await.unwrap();
        let read_order=||invoke(&app,&reader,"list_view_tasks",json!({"project_id":project,"view_id":view,"bucket_id":lane}));
        let before=read_order().await.unwrap();
        let a=&before["items"][0]["id"];
        let b=&before["items"][1]["id"];
        let order=json!({"project_id":project,"view_id":view,"bucket_id":lane,"task_ids":[b],"after_task_id":0,"before_task_id":a,"order_version":before["order_version"]});
        let moved=invoke(&app,&editor,"reorder_view_tasks",order.clone()).await.unwrap();
        assert_eq!(moved["manual_order_saved"],true);
        assert_eq!(read_order().await.unwrap()["items"][0]["id"],*b);
        assert!(invoke(&app,&editor,"reorder_view_tasks",order).await.is_err());
        let review=chat.dispatch("delete_bucket",json!({"project_id":project,"view_id":view,"bucket_id":lane}),json!({"approval":"auto"}),"awaiting_approval").await;
        let receipt=reply(&chat.approve(&review).await);
        assert_eq!(receipt["moved_task_count"],2);assert_eq!(receipt["tasks_preserved"],true);
        assert_eq!(invoke(&app,&reader,"list_buckets",read).await.unwrap()["total"],3);
    }).await;
}
