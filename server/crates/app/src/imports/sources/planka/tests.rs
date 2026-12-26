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
                "../../../../../../../pkg/modules/migration/planka/testdata/projects.json"
            ),
            "/api/boards/10" => include_bytes!(
                "../../../../../../../pkg/modules/migration/planka/testdata/board_10.json"
            ),
            "/api/boards/11" => include_bytes!(
                "../../../../../../../pkg/modules/migration/planka/testdata/board_11.json"
            ),
            "/api/boards/20" => include_bytes!(
                "../../../../../../../pkg/modules/migration/planka/testdata/board_20.json"
            ),
            "/api/lists/1003/cards" if url.query().is_none() => include_bytes!(
                "../../../../../../../pkg/modules/migration/planka/testdata/list_1003_cards.json"
            ),
            "/api/cards/2000/comments" if url.query().is_none() => include_bytes!(
                "../../../../../../../pkg/modules/migration/planka/testdata/card_2000_comments.json"
            ),
            "/api/lists/1003/cards" => {
                assert!(url.query().unwrap().contains("2100"));
                br#"{"items":[]}"#
            }
            "/api/cards/2000/comments" => {
                assert_eq!(url.query(), Some("beforeId=6000"));
                br#"{"items":[]}"#
            }
            "/attachments/3000/download/cover.png" => b"test",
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
