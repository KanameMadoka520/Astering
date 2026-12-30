use super::*;
use reqwest::{Url, header::HeaderMap};
use std::sync::{
    Arc,
    atomic::{AtomicUsize, Ordering},
};

#[derive(Default, Clone)]
pub(super) struct Server {
    logout: Arc<AtomicUsize>,
    jwt: bool,
}
impl Server {
    pub(super) fn reply(
        &self,
        url: &Url,
        headers: &HeaderMap,
        body: Option<&[u8]>,
    ) -> Result<(StatusCode, Vec<u8>)> {
        assert_eq!(url.host_str(), Some("fixture.invalid"));
        let path = url.path().strip_prefix("/root").unwrap();
        if path == "/api/access-tokens" {
            assert!(headers.get("authorization").is_none());
            assert!(body.is_some());
            return Ok((StatusCode::OK, br#"{"item":"x"}"#.to_vec()));
        }
        if self.jwt && headers.contains_key("x-api-key") {
            return Ok((StatusCode::UNAUTHORIZED, Vec::new()));
        }
        if self.jwt {
            if path.starts_with("/attachments/") {
                assert_eq!(headers["cookie"], "accessToken=x");
            } else {
                assert_eq!(headers["authorization"], "Bearer x");
            }
        } else {
            assert_eq!(headers["x-api-key"], "x");
        }
        let input: &[u8] = match path {
            "/api/users/me" => br#"{"item":{"id":"1"}}"#,
            "/api/projects" => include_bytes!(
                "../../../../../../../compat/v81/pkg/modules/migration/planka/testdata/projects.json"
            ),
            "/api/boards/10" => include_bytes!(
                "../../../../../../../compat/v81/pkg/modules/migration/planka/testdata/board_10.json"
            ),
            "/api/boards/11" => include_bytes!(
                "../../../../../../../compat/v81/pkg/modules/migration/planka/testdata/board_11.json"
            ),
            "/api/boards/20" => include_bytes!(
                "../../../../../../../compat/v81/pkg/modules/migration/planka/testdata/board_20.json"
            ),
            "/api/lists/1003/cards" if url.query().is_none() => include_bytes!(
                "../../../../../../../compat/v81/pkg/modules/migration/planka/testdata/list_1003_cards.json"
            ),
            "/api/cards/2000/comments" if url.query().is_none() => include_bytes!(
                "../../../../../../../compat/v81/pkg/modules/migration/planka/testdata/card_2000_comments.json"
            ),
            "/api/lists/1003/cards" => {
                assert!(url.query().unwrap().contains("2100"));
                br#"{"items":[]}"#
            }
            "/api/cards/2000/comments" => {
                assert_eq!(url.query(), Some("beforeId=6000"));
                br#"{"items":[]}"#
            }
            "/attachments/3000/download/cover.png" => {
                let mut bytes = std::io::Cursor::new(Vec::new());
                image::DynamicImage::new_rgba8(8, 8)
                    .write_to(&mut bytes, image::ImageFormat::Png)
                    .unwrap();
                return Ok((StatusCode::OK, bytes.into_inner()));
            }
            "/attachments/3001/download/broken.txt" => {
                return Ok((StatusCode::NOT_FOUND, Vec::new()));
            }
            _ => panic!("Unknown fixture endpoint"),
        };
        Ok((StatusCode::OK, input.to_vec()))
    }
    pub(super) fn logout(&self, url: &Url) {
        assert_eq!(
            url.as_str(),
            "https://fixture.invalid/root/api/access-tokens/me"
        );
        self.logout.fetch_add(1, Ordering::SeqCst);
    }
}

#[tokio::test]
async fn api_key_session_password_and_nested_boards() {
    for mode in 0..3 {
        let mut config = Planka {
            private: None,
            url: "https://fixture.invalid/root/api/".to_string(),
            token: String::new(),
            username: String::new(),
            password: String::new(),
        };
        if mode < 2 {
            config.token = "x".into();
        } else {
            config.username = "A".into();
            config.password = "synthetic".into();
        }
        let mut client = Client::new(&config.url).unwrap();
        let server = Server {
            jwt: mode > 0,
            ..Default::default()
        };
        client.fixture = Some(server.clone());
        client.login(&config).await.unwrap();
        let rows = collect(&mut client).await.unwrap();
        client.logout().await;
        assert_eq!(server.logout.load(Ordering::SeqCst), usize::from(mode == 2));
        assert_eq!(rows.len(), 5);
        let board = &rows[2];
        assert_eq!(board.title, "Board A");
        assert_eq!(board.parent, Some(rows[1].id));
        assert_eq!(board.buckets, ["To Do", "In Progress", "Done", "Archive"]);
        assert_eq!(board.tasks[0].title, "Zeroth card");
        let task = &board.tasks[1];
        assert!(task.description.contains("Estimate") && task.description.contains("Base Group"));
        assert!(task.description.contains("a_(b)%20c"));
        assert!(task.comments[0].text.contains("Other Person"));
        assert!(task.comments[1].text.contains("Reply from me"));
        assert_eq!(task.attachments.len(), 1);
        assert!(task.attachments[0].cover);
        assert!(board.tasks.last().unwrap().done);
        assert_eq!(rows[4].tasks[0].title, "Lonely card");
    }
}
#[test]
fn no_credentials_on_cross_origin_downloads() {
    let root = Url::parse("https://a.example.test/app").unwrap();
    assert!(client::redirect(&root, &root, "https://b.example.test", false, true).is_err());
    let (other, send) =
        client::redirect(&root, &root, "https://b.example.test", true, true).unwrap();
    assert!(!send);
    assert!(
        !client::redirect(&root, &other, root.as_str(), true, send)
            .unwrap()
            .1
    );
    assert!(client::redirect(&root, &other, "http://a.example.test", true, true).is_err());
    assert!(Client::new("https://someone@a.example.test").is_err());
}

#[tokio::test]
#[ignore = "isolated .81 identity database and a synthetic Planka instance"]
async fn route_imports_board_archive_and_discussion() {
    use crate::{
        Application,
        test_http::{self, Session},
    };
    use serde_json::{Value, json};
    test_http::isolated(async |db, options| {
        let temp = tempfile::tempdir().unwrap();
        let cfg = test_http::config(options, temp.path().into());
        let app = Application::assemble(cfg, db.clone()).unwrap();
        let guest = Session {
            router: app.routes(),
            token: String::new(),
        };
        let owner = guest.login(db, "plankaowner").await;
        let peer = guest.login(db, "plankapeer").await;
        let start = "/migration/planka/migrate";
        let status = "/migration/planka/status";
        let url = "https://fixture.invalid/root/api";
        owner.json("POST", start, json!({"url":url}), 400).await;
        assert_eq!(owner.json("GET", status, Value::Null, 200).await["id"], 0);
        owner
            .json("POST", start, json!({"url":url,"token":"x"}), 200)
            .await;
        tokio::time::timeout(std::time::Duration::from_secs(8), async {
            loop {
                let state = owner.json("GET", status, Value::Null, 200).await;
                assert!(state["id"].as_i64().unwrap() > 0);
                assert!(!state.to_string().contains("fixture.invalid"));
                if state["finished_at"] != crate::imports::ZERO {
                    assert_eq!(state["error_kind"], "", "{}", state["error_message"]);
                    break;
                }
                tokio::time::sleep(std::time::Duration::from_millis(20)).await;
            }
        })
        .await
        .unwrap();
        assert_eq!(peer.json("GET", status, Value::Null, 200).await["id"], 0);
        let id: i64 = sqlx::query_scalar(
            "SELECT t.id FROM tasks t JOIN projects p ON t.project_id=p.id
            JOIN task_attachments a ON a.task_id=t.id AND a.id=t.cover_image_attachment_id
            WHERE p.title='Board A' AND t.description LIKE '%Estimate%'",
        )
        .fetch_one(db)
        .await
        .unwrap();
        let route = format!("/tasks/{id}");
        let task = owner.json("GET", &route, Value::Null, 200).await;
        assert!(task["description"].as_str().unwrap().contains("Base Group"));
        peer.json("GET", &route, Value::Null, 403).await;
        let comments: Vec<String> =
            sqlx::query_scalar("SELECT comment FROM task_comments WHERE task_id=$1 ORDER BY id")
                .bind(id)
                .fetch_all(db)
                .await
                .unwrap();
        assert_eq!(comments.len(), 2);
        assert!(comments[0].contains("Other Person") && comments[1].contains("Reply from me"));
        let archived: i64 = sqlx::query_scalar(
            "SELECT count(*) FROM tasks t JOIN task_buckets tb ON tb.task_id=t.id
            JOIN buckets b ON b.id=tb.bucket_id WHERE t.done AND b.title='Archive'",
        )
        .fetch_one(db)
        .await
        .unwrap();
        assert!(archived > 0);
        assert_eq!(
            sqlx::query_scalar::<_, i64>("SELECT count(*) FROM projects")
                .fetch_one(db)
                .await
                .unwrap(),
            5
        );
    })
    .await;
}
