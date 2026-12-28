//! Exercise the real HTTP router without constructing a network transport.
use super::*;
use axum::{
    body::{Body, to_bytes},
    http::Request,
};
use tower::ServiceExt;

const CDN: &str = "/photo-12345";
const RECEIPT: &str = "/photos/PX_1/download";
const SEARCH: &str = "/search/photos";

enum Fault {
    MalformedJpeg,
    Oversize,
    ForeignMetadata,
    Fail,
    Expire,
    Revoke,
    Change,
}

struct Controlled {
    mock: Arc<Simulated>,
    db: PgPool,
    next: Mutex<Option<(&'static str, Fault)>>,
}
impl Controlled {
    fn when(&self, path: &'static str, action: Fault) {
        assert!(self.next.lock().unwrap().replace((path, action)).is_none());
    }
}

#[async_trait]
impl Source for Controlled {
    async fn get(&self, req: source::Request) -> Result<Vec<u8>> {
        let limit = req.limit;
        let action = self
            .next
            .lock()
            .unwrap()
            .take_if(|(path, _)| req.url.path() == *path);
        let mut data = self.mock.get(req).await?;
        let Some((_, action)) = action else {
            return Ok(data);
        };
        let sql = match action {
            Fault::MalformedJpeg => {
                // Both the JPEG signature and the final marker are genuine.
                data.truncate(20);
                data.extend_from_slice(&[0xff, 0xd9]);
                assert_eq!(blob::mime(&data), "image/jpeg");
                return Ok(data);
            }
            Fault::Oversize => return Ok(vec![0; limit + 1]),
            Fault::ForeignMetadata => {
                let mut fake = record();
                fake["urls"]["raw"] = json!("https://other.invalid/photo-12345");
                return Ok(serde_json::to_vec(&json!({"results":[fake]})).unwrap());
            }
            Fault::Fail => return Err(source::UPSTREAM),
            Fault::Expire => {
                "DELETE FROM sessions WHERE user_id=(SELECT id FROM users WHERE username='writer246')"
            }
            Fault::Revoke => {
                "DELETE FROM users_projects WHERE user_id=(SELECT id FROM users WHERE username='writer246')"
            }
            Fault::Change => {
                "UPDATE projects SET background_blur_hash='raced' WHERE title='Backdrop'"
            }
        };
        // This separate connection must be able to acquire the relevant lock
        // while the application awaits the simulated response.
        let result = tokio::time::timeout(
            std::time::Duration::from_secs(3),
            sqlx::query(sql).execute(&self.db),
        )
        .await
        .unwrap()?;
        assert_eq!(result.rows_affected(), 1);
        Ok(data)
    }
}

async fn legacy(user: &Session, method: &str, path: &str, data: Value, code: u16) -> Value {
    let req = Request::builder()
        .method(method)
        .uri(format!("/api/v1{path}"))
        .header("Content-Type", "application/json")
        .header("Authorization", format!("Bearer {}", user.token))
        .body(Body::from(data.to_string()))
        .unwrap();
    let response = user.router.clone().oneshot(req).await.unwrap();
    assert_eq!(response.status().as_u16(), code);
    let bytes = to_bytes(response.into_body(), MIB).await.unwrap();
    serde_json::from_slice(&bytes).unwrap()
}

#[tokio::test]
#[ignore = "requires the isolated .81 identity lab"]
async fn provider_changes_and_rechecks() {
    test_http::isolated(exercise).await
}

async fn exercise(db: &PgPool, options: PgConnectOptions) {
    let temp = tempfile::tempdir().unwrap();
    let files = temp.path();
    let mock = Simulated::new(None);
    let source = Arc::new(Controlled {
        mock: mock.clone(),
        db: db.clone(),
        next: Mutex::default(),
    });
    let gateway = Gateway::new("demo-7".to_owned(), "synthetic", source.clone()).unwrap();
    let mut app =
        Application::assemble(test_http::config(options, files.into()), db.clone()).unwrap();
    Arc::get_mut(&mut app.0).unwrap().drive.unsplash = Some(Provider::new(gateway));
    let visitor = Session {
        router: app.routes(),
        token: String::new(),
    };
    let owner = visitor.login(db, "owner234").await;
    let writer = visitor.login(db, "writer246").await;
    let project = owner
        .json("POST", "/projects", json!({"title":"Backdrop"}), 201)
        .await;
    let path = format!("/projects/{}", project["id"].as_i64().unwrap());
    let put = format!("{path}/backgrounds/unsplash");
    let search = format!("{PATH}/search");
    let proxy = format!("{PATH}/images/{ITEM}");
    let payload = json!({"id":ITEM,"info":{"author":"forged"},"url":"https://other.invalid/"});

    owner
        .send("GET", &format!("{search}?page=bad"), Value::Null, None, 422)
        .await;
    legacy(&owner, "GET", &format!("{search}?p=bad"), Value::Null, 400).await;
    for value in [
        json!({"id":ITEM,"unknown":1}),
        json!({"id":ITEM,"thumb":1}),
        json!({"id":ITEM,"url":false}),
        json!({"id":ITEM,"blur_hash":[]}),
    ] {
        owner.send("PUT", &put, value, None, 422).await;
    }
    assert!(mock.urls.lock().unwrap().is_empty());
    let list = legacy(
        &owner,
        "GET",
        &format!("{search}?s=one%20two&p=3"),
        Value::Null,
        200,
    )
    .await;
    assert_eq!(list[0]["id"], ITEM);
    assert_eq!(mock.count("query=one+two&page=3"), 1);
    let (h, _) = owner
        .send(
            "GET",
            &format!("{search}?q=sea&page="),
            Value::Null,
            None,
            200,
        )
        .await;
    assert_eq!(h["x-astering-has-next"], "1");
    assert_eq!(mock.count("query=sea&page=1"), 1);
    let q = format!("{search}?q=coastal");
    source.when(SEARCH, Fault::ForeignMetadata);
    owner.send("GET", &q, Value::Null, None, 502).await;
    assert_eq!(mock.count(CDN), 0);
    for (fault, code) in [(Fault::Oversize, 413), (Fault::MalformedJpeg, 502)] {
        source.when(CDN, fault);
        let (h, body) = owner
            .send(
                "GET",
                &format!("{proxy}/thumb"),
                Value::Null,
                Some("*"),
                code,
            )
            .await;
        assert!(!h.contains_key("etag"));
        assert!(!body.starts_with(&[0xff, 0xd8]));
    }
    assert_eq!(mock.count("/v?"), 0);
    let mut chosen = payload.clone();
    chosen["extra"] = json!("v1");
    let stored = legacy(&owner, "POST", &put, chosen, 200).await;
    assert_eq!(stored["background_information"]["author"], "example");
    let file = sqlx::query_scalar::<_, i64>("SELECT file_id FROM unsplash_photos")
        .fetch_one(db)
        .await
        .unwrap();
    assert_eq!(mock.count(RECEIPT), 1);
    let prior = || async {
        let counts = sqlx::query_as::<_,(i64,i64,i64,i64)>("SELECT
            (SELECT count(*) FROM files), (SELECT count(*) FROM drive_files),
            (SELECT count(*) FROM unsplash_photos),background_file_id FROM projects WHERE title='Backdrop'")
            .fetch_one(db).await.unwrap();
        assert_eq!(counts, (1, 0, 1, file));
        assert_eq!(
            std::fs::read(files.join(file.to_string())).unwrap(),
            mock.jpg
        );
        assert_eq!(
            std::fs::read_dir(files)
                .unwrap()
                .filter_map(|entry| entry
                    .unwrap()
                    .file_name()
                    .to_str()
                    .unwrap()
                    .parse::<i64>()
                    .ok())
                .collect::<Vec<_>>(),
            [file]
        );
    };
    prior().await;
    for (fault, code) in [(Fault::MalformedJpeg, 502), (Fault::Change, 412)] {
        let (h, _) = owner.send("GET", &path, Value::Null, None, 200).await;
        source.when(CDN, fault);
        owner
            .send(
                "PUT",
                &put,
                payload.clone(),
                Some(h[ETAG].to_str().unwrap()),
                code,
            )
            .await;
        assert_eq!(mock.count(RECEIPT), 1);
        prior().await;
    }

    for (stage, notices) in [(CDN, 1), (RECEIPT, 2)] {
        owner
            .send(
                "POST",
                &format!("{path}/users"),
                json!({"username":"writer246","permission":1}),
                None,
                201,
            )
            .await;
        source.when(stage, Fault::Revoke);
        writer.send("PUT", &put, payload.clone(), None, 403).await;
        assert_eq!(mock.count(RECEIPT), notices);
        prior().await;
    }
    source.when(RECEIPT, Fault::Fail);
    owner.send("PUT", &put, payload.clone(), None, 502).await;
    prior().await;

    // A view receipt is best effort. Revoking the session before the proxy
    // returns must suppress both the cached response and the view receipt.
    source.when("/v", Fault::Fail);
    let (h, jpg) = owner.send("GET", &proxy, Value::Null, None, 200).await;
    assert_eq!(jpg, mock.jpg);
    tokio::time::timeout(std::time::Duration::from_secs(2), async {
        while mock.count("/v?") != 1 {
            tokio::task::yield_now().await;
        }
    })
    .await
    .unwrap();
    let tag = h["etag"].to_str().unwrap();
    source.when(CDN, Fault::Expire);
    let (denied, _) = writer
        .send("GET", &proxy, Value::Null, Some(tag), 401)
        .await;
    assert!(!denied.contains_key("etag"));
    let fresh = visitor
        .json(
            "POST",
            "/login",
            json!({"username":"writer246","password":"writer246"}),
            200,
        )
        .await;
    let writer = Session {
        router: visitor.router,
        token: fresh["token"].as_str().unwrap().into(),
    };
    source.when(SEARCH, Fault::Expire);
    writer.send("GET", &q, Value::Null, None, 401).await;
    assert!(source.next.lock().unwrap().is_none());
    assert_eq!(mock.count("/v?"), 1);
    assert_eq!(mock.count(RECEIPT), 3);
    prior().await;
}
