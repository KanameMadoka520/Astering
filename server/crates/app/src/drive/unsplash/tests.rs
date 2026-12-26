use super::*;
use crate::{Application, Config};
use astering_agent_runtime::async_trait;
use astering_identity::IdentityConfig;
use axum::{
    body::{Body, to_bytes},
    http::Request,
};
use futures_util::FutureExt;
use source::{Gateway, Source};
use sqlx::{
    PgPool,
    postgres::{PgConnectOptions, PgPoolOptions},
};
use std::{
    io::Cursor,
    panic::AssertUnwindSafe,
    sync::{
        Mutex,
        atomic::{AtomicU8, Ordering},
    },
};
use tower::ServiceExt;
use uuid::Uuid;

const ETAG: &str = "x-astering-background-etag";
const PATH: &str = "/backgrounds/unsplash";
const ITEM: &str = "PX_1";
fn record() -> Value {
    json!({"id":ITEM,"urls":{"raw":"https://images.unsplash.com/photo-12345?ixid=provider&foo=ignored"},
       "links":{"download_location":"https://api.unsplash.com/photos/PX_1/download?ixid=provider"},
       "blur_hash":"LEHV6nWB2yk8pyo0adR*.7kCMdnj","user":{"username":"example","name":"示例"}})
}

struct Simulated {
    jpg: Vec<u8>,
    urls: Mutex<Vec<String>>,
    db: Option<PgPool>,
    mode: AtomicU8,
}
impl Simulated {
    fn new(db: Option<PgPool>) -> Arc<Self> {
        let mut bytes = Cursor::new(Vec::new());
        image::DynamicImage::new_rgb8(48, 24)
            .write_to(&mut bytes, image::ImageFormat::Jpeg)
            .unwrap();
        Arc::new(Self {
            jpg: bytes.into_inner(),
            urls: Mutex::default(),
            db,
            mode: AtomicU8::default(),
        })
    }
    fn provider(self: &Arc<Self>) -> Provider {
        Provider::new(Gateway::new("demo-7".to_owned(), "synthetic", self.clone()).unwrap())
    }
    fn count(&self, path: &str) -> usize {
        self.urls
            .lock()
            .unwrap()
            .iter()
            .filter(|u| u.contains(path))
            .count()
    }
}
#[async_trait]
impl Source for Simulated {
    async fn get(&self, req: source::Request) -> Result<Vec<u8>> {
        let url = req.url;
        let mode = self.mode.load(Ordering::Acquire);
        self.urls.lock().unwrap().push(url.to_string());
        assert!(!url.as_str().contains("synthetic"));
        if url.host_str() == Some("api.unsplash.com") {
            let auth = req.auth.unwrap();
            assert!(auth.is_sensitive());
            assert!(auth == "Client-ID synthetic");
        } else {
            assert!(req.auth.is_none())
        }
        let value = match (url.host_str().unwrap(), url.path()) {
            ("api.unsplash.com", "/topics/wallpapers/photos") => json!([record()]),
            ("api.unsplash.com", "/search/photos") => json!({"results":[record()]}),
            ("api.unsplash.com", "/photos/PX_1") => record(),
            ("api.unsplash.com", "/photos/missing") => return Err(source::NOT_FOUND),
            ("api.unsplash.com", "/photos/mismatch") => record(),
            ("api.unsplash.com", "/photos/PX_1/download") => {
                if mode == 1 {
                    return Err(source::UPSTREAM);
                }
                if mode == 2 {
                    sqlx::query(
                        "UPDATE projects SET background_blur_hash='raced' WHERE title='Backdrop'",
                    )
                    .execute(self.db.as_ref().unwrap())
                    .await?;
                }
                return Ok(Vec::new());
            }
            ("images.unsplash.com", "/photo-12345") => {
                if mode == 3 {
                    return Ok(b"invalid".to_vec());
                }
                return Ok(self.jpg.clone());
            }
            ("views.unsplash.com", "/v") => return Ok(Vec::new()),
            _ => panic!("Unexpected destination"),
        };
        Ok(serde_json::to_vec(&value).unwrap())
    }
}
#[test]
fn exact_paths_only_and_streaming_budget() {
    for raw in [
        "https://other.invalid/photo-12345",
        "http://images.unsplash.com/photo-12345",
        "https://images.unsplash.com/a/b",
        "https://images.unsplash.com/photo%2F123",
        "https://images.unsplash.com/photo#abc",
    ] {
        assert!(source::image(raw).is_err())
    }
    for raw in [
        "https://other.invalid/photos/PX_1/download",
        "https://api.unsplash.com/photos/none/download",
        "https://api.unsplash.com/photos/PX_1/download?x=3#abc",
    ] {
        assert!(source::download(raw, ITEM).is_err());
    }
    assert!(Gateway::new("a".into(), "missing key", Simulated::new(None)).is_err());
    let mut buffer = Vec::new();
    source::extend(&mut buffer, b"a", 3).unwrap();
    source::extend(&mut buffer, b"bc", 3).unwrap();
    assert!(source::extend(&mut buffer, b"d", 3).is_err());
    assert_eq!(buffer, b"abc");
}

#[tokio::test]
async fn metadata_and_proxy_budget() {
    let mock = Simulated::new(None);
    let provider = mock.provider();
    assert!(provider.lookup("..", false).await.is_err());
    assert!(provider.search("q", 0).await.is_err());
    assert!(mock.urls.lock().unwrap().is_empty());
    assert!(provider.lookup("mismatch", false).await.is_err());
    let photo = provider.lookup(ITEM, true).await.unwrap();
    let result = provider.search("布景 & a", 1).await.unwrap();
    assert_eq!(result[0].response()["url"], "photo-12345");
    assert_eq!(mock.count("query=%E5%B8%83%E6%99%AF+%26+a"), 1);
    assert!(provider.jpeg(&photo, Kind::Image, 12).await.is_err());
    let thumb = provider.jpeg(&photo, Kind::Thumbnail, MIB).await.unwrap();
    assert_eq!(thumb.as_ref(), mock.jpg);
    assert_eq!(mock.count("w=200"), 1);
    assert_eq!(mock.count("ignored"), 0);
    for page in [1, 1, 2, 2, 3, 4, 5, 1] {
        provider.search("", page).await.unwrap();
    }
    assert_eq!(mock.count("/topics/wallpapers"), 6);
}

struct Session {
    router: Router,
    token: String,
}
impl Session {
    async fn send(
        &self,
        method: &str,
        path: &str,
        data: Value,
        tag: Option<&str>,
        code: u16,
    ) -> (HeaderMap, Bytes) {
        let mut req = Request::builder()
            .method(method)
            .uri(format!("/api/v2{path}"))
            .header("Content-Type", "application/json");
        if !self.token.is_empty() {
            req = req.header("Authorization", format!("Bearer {}", self.token))
        }
        if let Some(tag) = tag {
            req = req.header(
                if method == "GET" {
                    "If-None-Match"
                } else {
                    "If-Match"
                },
                tag,
            )
        }
        let req = req.body(Body::from(data.to_string())).unwrap();
        let reply = self.router.clone().oneshot(req).await.unwrap();
        let status = reply.status();
        let (parts, body) = reply.into_parts();
        let bytes = to_bytes(body, 2 * MIB).await.unwrap();
        assert_eq!(
            status.as_u16(),
            code,
            "{method} {path}, response length {}",
            bytes.len()
        );
        (parts.headers, bytes)
    }
    async fn json(&self, method: &str, path: &str, data: Value, status: u16) -> Value {
        let (_, body) = self.send(method, path, data, None, status).await;
        serde_json::from_slice(&body).unwrap()
    }
    async fn login(&self, db: &PgPool, name: &str) -> Self {
        sqlx::query(
            "INSERT INTO users (username,email,issuer,password,created,updated)
          VALUES ($1,$2,'local',$3,now(),now())",
        )
        .bind(name)
        .bind(format!("{name}@example.test"))
        .bind(bcrypt::hash(name, 4).unwrap())
        .execute(db)
        .await
        .unwrap();
        let value = self
            .json(
                "POST",
                "/login",
                json!({"username":name,"password":name}),
                200,
            )
            .await;
        Self {
            router: self.router.clone(),
            token: value["token"].as_str().unwrap().into(),
        }
    }
}
async fn flow(db: &PgPool, options: PgConnectOptions) {
    let temp = tempfile::tempdir().unwrap();
    let files = temp.path().to_path_buf();
    let secret = Uuid::new_v4().simple().to_string();
    let public_url = "http://127.0.0.1:13457/".to_owned();
    let mut auth = IdentityConfig::new(&secret, &public_url).unwrap();
    auth.set_bcrypt_cost(4).unwrap();
    let cfg = Config {
        address: "127.0.0.1:0".parse().unwrap(),
        auth,
        secret,
        public_url,
        database: options,
        connections: 4,
        page_max: 50,
        web_root: None,
        files: files.clone(),
    };
    let mock = Simulated::new(Some(db.clone()));
    let mut app = Application::assemble(cfg, db.clone()).unwrap();
    let shared = Arc::get_mut(&mut app.0).unwrap();
    assert!(shared.drive.unsplash.is_none());
    shared.drive.unsplash = Some(mock.provider());
    let visitor = Session {
        router: app.routes(),
        token: String::new(),
    };
    let owner = visitor.login(db, "owner9876").await;
    let other = visitor.login(db, "other4321").await;
    let info = visitor.json("GET", "/info", Value::Null, 200).await;
    assert_eq!(
        info["enabled_background_providers"],
        json!(["upload", "unsplash"])
    );
    let project = owner
        .json("POST", "/projects", json!({"title":"Backdrop"}), 201)
        .await;
    let p = format!("/projects/{}", project["id"].as_i64().unwrap());
    let put = format!("{p}/backgrounds/unsplash");
    let search = format!("{PATH}/search");
    let jpg = format!("{PATH}/images/{ITEM}");
    visitor.send("GET", &search, Value::Null, None, 401).await;
    other.send("PUT", &put, json!({"id":ITEM}), None, 403).await;
    owner
        .send("PUT", &put, json!({"id":ITEM}), Some("\"stale\""), 412)
        .await;
    assert!(mock.urls.lock().unwrap().is_empty());
    let list = owner.json("GET", &search, Value::Null, 200).await;
    assert_eq!(list["items"][0]["info"]["unsplash_id"], ITEM);
    assert_eq!(list["total_pages"], 1);
    let (h, b) = owner.send("GET", &jpg, Value::Null, None, 200).await;
    assert_eq!(b, mock.jpg);
    owner
        .send(
            "GET",
            &jpg,
            Value::Null,
            Some(h["etag"].to_str().unwrap()),
            304,
        )
        .await;
    owner
        .send("GET", &format!("{jpg}/thumb"), Value::Null, None, 200)
        .await;
    owner
        .send(
            "GET",
            &format!("{PATH}/images/missing"),
            Value::Null,
            None,
            404,
        )
        .await;
    let payload = json!({"id":ITEM,"url":"https://other.invalid/photo","info":{"author":"wrong"}});
    for (mode, code) in [(1, 502), (3, 502), (2, 412), (0, 200)] {
        let (h, _) = owner.send("GET", &p, Value::Null, None, 200).await;
        mock.mode.store(mode, Ordering::Release);
        let (headers, body) = owner
            .send(
                "PUT",
                &put,
                payload.clone(),
                Some(h[ETAG].to_str().unwrap()),
                code,
            )
            .await;
        if code != 200 {
            assert_eq!(
                sqlx::query_scalar::<_, i64>("SELECT count(*) FROM files")
                    .fetch_one(db)
                    .await
                    .unwrap(),
                0
            );
            assert!(std::fs::read_dir(&files).unwrap().all(|e| {
                e.unwrap()
                    .file_name()
                    .to_str()
                    .unwrap()
                    .parse::<i64>()
                    .is_err()
            }));
        } else {
            assert_ne!(h[ETAG], headers[ETAG]);
            let p: Value = serde_json::from_slice(&body).unwrap();
            assert_eq!(p["background_information"]["author"], "example");
        }
    }
    let file = sqlx::query_scalar::<_, i64>("SELECT file_id FROM unsplash_photos")
        .fetch_one(db)
        .await
        .unwrap();
    assert!(files.join(file.to_string()).is_file());
    assert_eq!(
        sqlx::query_scalar::<_, i64>("SELECT count(*) FROM drive_files")
            .fetch_one(db)
            .await
            .unwrap(),
        0
    );
    let bg = format!("{p}/background");
    assert_eq!(
        owner.send("GET", &bg, Value::Null, None, 200).await.1,
        mock.jpg
    );
    let history = format!("{p}/versions");
    let version = owner
        .json(
            "POST",
            &history,
            json!({"name":"keep","request_id":Uuid::new_v4().simple().to_string()}),
            200,
        )
        .await;
    owner.send("DELETE", &bg, Value::Null, None, 200).await;
    assert!(files.join(file.to_string()).is_file());
    owner
        .send(
            "DELETE",
            &format!("{history}/{}", version["id"].as_i64().unwrap()),
            json!({"confirm_name":"keep"}),
            None,
            204,
        )
        .await;
    assert!(!files.join(file.to_string()).exists());
    assert_eq!(
        sqlx::query_scalar::<_, i64>("SELECT count(*) FROM unsplash_photos")
            .fetch_one(db)
            .await
            .unwrap(),
        0
    );
    assert_eq!(mock.count("photo_id=PX_1"), 4);
    assert_eq!(mock.count("wrong"), 0);
    assert_eq!(mock.count("/download?"), 3);
}

// This test never constructs an HTTP client. Make a separate schema and
// independent serials so even the other synthetic accounts are not touched.
#[tokio::test]
#[ignore = "requires the isolated .81 identity lab"]
async fn routes_are_private_and_retain_version_media() {
    let options: PgConnectOptions = std::env::var("DATABASE_URL").unwrap().parse().unwrap();
    assert_eq!(options.get_database(), Some("identity"));
    assert_eq!(options.get_username(), "lab");
    let schema = format!("unsplash_{}", Uuid::new_v4().simple());
    let options = options.options([("search_path", schema.clone())]);
    let db = PgPoolOptions::new()
        .max_connections(4)
        .connect_with(options.clone())
        .await
        .unwrap();
    sqlx::query(&format!("CREATE SCHEMA {schema}"))
        .execute(&db)
        .await
        .unwrap();
    let result=AssertUnwindSafe(async{
        sqlx::query("DO $$
            DECLARE t text; seq text;
            BEGIN
              FOR t IN SELECT tablename FROM pg_tables WHERE schemaname='public' AND tablename NOT LIKE 'astering_%' LOOP
                EXECUTE format('CREATE TABLE %I (LIKE public.%I INCLUDING ALL)',t,t);
                IF EXISTS (SELECT FROM information_schema.columns WHERE table_schema='public' AND table_name=t
                    AND column_name='id' AND column_default LIKE 'nextval%') THEN
                   seq:=t||'_test_seq';
                   EXECUTE format('CREATE SEQUENCE %I OWNED BY %I.id',seq,t);
                   EXECUTE format('ALTER TABLE %I ALTER COLUMN id SET DEFAULT nextval(%L)',t,seq);
                END IF;
              END LOOP;
            END $$;").execute(&db).await.unwrap();
        flow(&db,options).await
    }).catch_unwind().await;
    sqlx::query(&format!("DROP SCHEMA {schema} CASCADE"))
        .execute(&db)
        .await
        .unwrap();
    db.close().await;
    if let Err(e) = result {
        std::panic::resume_unwind(e)
    }
}
