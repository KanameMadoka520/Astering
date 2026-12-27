use super::*;
use axum::{extract::ConnectInfo, routing::get};
use rustls::{ClientConfig, RootCertStore};
use rustls_pki_types::{CertificateDer, ServerName, pem::PemObject};
use std::os::unix::fs::PermissionsExt;
use std::path::Path;
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::TcpStream,
    time::{sleep, timeout},
};
fn policy(dir: &Path) -> Policy {
    Policy::new(
        "https://coast.example.test/",
        "operator@coast.example.test",
        Duration::ZERO,
        dir.to_owned(),
    )
    .unwrap()
}
#[test]
fn validate_contacts_and_domains() {
    for raw in [
        "https://../",
        "https://127.0.0.1/",
        "http://app.example.test/",
        "https://localhost/",
        "https://owner@coast.example.test/",
        "https://sub..example.test/",
        "https://*.example.test/",
    ] {
        assert!(Policy::new(raw, "team@example.test", Duration::ZERO, PathBuf::new()).is_err())
    }
    for raw in ["", "a", "operator@example.test?bad", "a@.com"] {
        assert!(
            Policy::new(
                "https://coast.example.test",
                raw,
                Duration::ZERO,
                PathBuf::new()
            )
            .is_err()
        )
    }
}
#[test]
fn exclusive_storage_rejects_substituted_files() {
    let dir = tempfile::Builder::new()
        .permissions(std::fs::Permissions::from_mode(0o700))
        .tempdir()
        .unwrap();
    let policy = policy(dir.path());
    let cache = Cache::open(&policy).unwrap();
    assert!(Cache::open(&policy).is_err());
    cache.store("fixture", b"data").unwrap();
    let path = dir
        .path()
        .join(".certs/astering-v3/coast.example.test/fixture");
    assert_eq!(
        std::fs::metadata(&path).unwrap().permissions().mode() & 0o777,
        0o600
    );
    std::fs::hard_link(&path, path.with_extension("other")).unwrap();
    assert!(cache.read("fixture").is_err());
    std::fs::remove_file(&path).unwrap();
    std::os::unix::fs::symlink(path.with_extension("other"), &path).unwrap();
    assert!(cache.read("fixture").is_err());
    drop(cache);
    assert!(Cache::open(&policy).is_ok());
}

async fn fetch(port: u16, roots: Arc<RootCertStore>, name: &'static str) -> Option<String> {
    let io = TcpStream::connect(("127.0.0.1", port)).await.ok()?;
    let config = ClientConfig::builder_with_provider(signing::provider())
        .with_safe_default_protocol_versions()
        .unwrap()
        .with_root_certificates((*roots).clone())
        .with_no_client_auth();
    let connector = tokio_rustls::TlsConnector::from(Arc::new(config));
    let mut tls = connector
        .connect(ServerName::try_from(name).unwrap(), io)
        .await
        .ok()?;
    tls.write_all(b"GET /probe HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n")
        .await
        .ok()?;
    let mut response = String::new();
    let _ = tls.read_to_string(&mut response).await;
    Some(response)
}

#[tokio::test]
#[ignore = "uses only the local Pebble test directory"]
async fn pebble() {
    let location = PathBuf::from(std::env::var_os("ASTERING_TEST_ISSUER").unwrap());
    let test = |name: &str| location.join(name);
    let mut roots = RootCertStore::empty();
    roots
        .add(CertificateDer::from_pem_file(test("issuer.pem")).unwrap())
        .unwrap();
    let roots = Arc::new(roots);
    let ca = || order::Authority {
        roots: roots.clone(),
        directory: "https://localhost:24182/dir".into(),
        local: Some(test("root.pem")),
    };
    let dir = tempfile::Builder::new()
        .permissions(std::fs::Permissions::from_mode(0o700))
        .tempdir()
        .unwrap();
    let setup = || Policy {
        domain: "localhost".into(),
        origin: "https://localhost:24183".into(),
        ..policy(dir.path())
    };
    let bind = |port| TcpListener::bind(SocketAddr::from(([127, 0, 0, 1], port)));
    for http in [true, false] {
        let cfg = setup();
        let lease = Cache::open(&cfg).unwrap();
        let socket = bind(24183).await.unwrap();
        let http_listener = if http {
            Some(bind(24184).await.unwrap())
        } else {
            None
        };
        let site = Https {
            policy: cfg,
            cache: lease,
            socket,
            http: http_listener,
        };
        let router = Router::new().route(
            "/probe",
            get(|ConnectInfo(peer): ConnectInfo<SocketAddr>| async move {
                assert!(peer.ip().is_loopback());
                "accepted"
            }),
        );
        let (stop, rx) = tokio::sync::oneshot::channel::<()>();
        let task = tokio::spawn(site.run(router, async move { rx.await.unwrap() }, ca()));
        // Holding an incomplete handshake open must not block other connections.
        let _slow = TcpStream::connect(("127.0.0.1", 24183)).await.unwrap();
        if http {
            let mut socket = TcpStream::connect(("127.0.0.1", 24184)).await.unwrap();
            socket
                .write_all(b"GET /probe HTTP/1.1\r\nHost: localhost:24184\r\n\r\n")
                .await
                .unwrap();
            let mut response = String::new();
            socket.read_to_string(&mut response).await.unwrap();
            assert!(response.starts_with("HTTP/1.1 308"));
            assert!(
                response.contains("https://localhost:24183/probe")
                    && !response.contains("accepted")
            );
        }
        let ok = timeout(Duration::from_secs(40), async {
            loop {
                if let Some(value) = fetch(24183, roots.clone(), "localhost").await {
                    break value;
                }
                sleep(Duration::from_millis(200)).await;
            }
        })
        .await
        .unwrap();
        assert!(ok.contains("accepted"));
        assert!(
            fetch(24183, roots.clone(), "wrong.example.test")
                .await
                .is_none()
        );
        stop.send(()).unwrap();
        task.await.unwrap().unwrap();
        let cache = Cache::open(&setup()).unwrap();
        let pem = cache.read("current.pem").unwrap().unwrap();
        assert!(ca().cached(&cache, "localhost").unwrap().is_some());
        assert!(signing::load(&pem, "wrong.example.test", roots.clone()).is_err());
        let current = dir.path().join(".certs/astering-v3/localhost/current.pem");
        // Force a new order with the previous ACME account, then check .81 file layout.
        if http {
            std::fs::remove_file(current).unwrap();
        } else {
            std::fs::rename(current, dir.path().join(".certs/localhost")).unwrap();
            assert!(ca().cached(&cache, "localhost").unwrap().is_some())
        }
        println!("Issued, validated, collected cache and shut down. HTTP challenge = {http}");
    }
    // Simulate a restart from the legacy cache with the issuer offline.
    let mut offline = ca();
    offline.directory = "https://127.0.0.1:1/unreachable".into();
    let cfg = setup();
    let site = Https {
        cache: Cache::open(&cfg).unwrap(),
        policy: cfg,
        socket: bind(24183).await.unwrap(),
        http: None,
    };
    let router = Router::new().route("/probe", get(|| async { "restored" }));
    let (stop, rx) = tokio::sync::oneshot::channel::<()>();
    let task = tokio::spawn(site.run(router, async move { rx.await.unwrap() }, offline));
    let response = timeout(Duration::from_secs(3), async {
        loop {
            if let Some(value) = fetch(24183, roots.clone(), "localhost").await {
                break value;
            }
            sleep(Duration::from_millis(100)).await;
        }
    })
    .await
    .unwrap();
    assert!(response.contains("restored"));
    stop.send(()).unwrap();
    task.await.unwrap().unwrap();
    assert!(
        !dir.path()
            .join(".certs/astering-v3/localhost/current.pem")
            .exists()
    );
    println!("Passed offline restart from the autocert layout.");
}

#[test]
fn alpn_proof_only_negotiates_the_acme_protocol() {
    let server = signing::proof("localhost", &[123; 32]).unwrap();
    assert_eq!(server.alpn_protocols, [b"acme-tls/1"]);
}
