//! Run a real second process with the injected test gateway. SIGKILL must
//! leave the published intent intact, even though no destructor can run.
use super::*;
use std::process::{Child, Command, Stdio};

const CHILD: &str = "ASTERING_TEST_COMMAND_CHILD";
const ENDPOINT: &str = "/api/v2/ai/run";

struct Writer(Child);
impl Drop for Writer {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
#[ignore = "uses a disposable .81 schema and child test process"]
async fn standalone_forced_interrupt() {
    if env::var_os(CHILD).is_some() {
        child().await;
    } else {
        isolated(parent).await;
    }
}

async fn child() {
    let work = env::current_dir().unwrap();
    assert!(work.starts_with(env::temp_dir()));
    assert!(
        work.file_name()
            .unwrap()
            .to_str()
            .unwrap()
            .starts_with("astering-test-")
    );
    let (schema, secret, token, body): (String, String, String, Value) =
        serde_json::from_reader(std::io::stdin()).unwrap();
    let db = isolated_pool(&schema).await;
    let tools = Arc::new(TestTools::default());
    let barrier = Arc::new(WriteFence::default());
    *tools.fence.lock() = Some(barrier.clone());
    let dir = Directory::new(&work, SECRET, 4).unwrap();
    let service = dir.configured(
        identity_for(&db, &secret),
        vec![A.0],
        tools.clone(),
        Arc::new(Fixture),
    );
    let app = Router::new().nest("/api/v2", service);
    let response = api(&app, &token, "POST", ENDPOINT, body, 200);
    tokio::select! {
        _ = response => panic!("write returned before interruption"),
        _ = async {
            barrier.entered.notified().await;
            assert_eq!(tools.calls.lock().len(), 1);
            std::fs::File::create_new(work.join("executed")).unwrap();
            tokio::time::sleep(Duration::from_secs(30)).await;
        } => panic!("expected parent to stop only this child"),
    }
}

async fn parent(db: PgPool, schema: String) {
    use std::os::unix::process::ExitStatusExt;
    let secret = Uuid::new_v4().simple().to_string();
    let h = harness_for(&db, &secret).await;
    let command = json!({"request_id":Uuid::new_v4(), "connection_id":h.shared,
        "message":"move","mode":"write","approval":"unattended","write_project_ids":[4]});
    let mut child = Writer(
        Command::new(env::current_exe().unwrap())
            .args([
                "--exact",
                "tests::routes::agent::standalone::interruption::standalone_forced_interrupt",
                "--ignored",
            ])
            .env(CHILD, "1")
            .current_dir(h.lab.0.path())
            .stdin(Stdio::piped())
            .stdout(Stdio::null())
            .spawn()
            .unwrap(),
    );
    // Send synthetic login material only over the private pipe.
    serde_json::to_writer(
        child.0.stdin.take().unwrap(),
        &(schema, secret, &h.b, &command),
    )
    .unwrap();
    tokio::time::timeout(Duration::from_secs(15), async {
        while !h.lab.0.path().join("executed").is_file() {
            assert!(child.0.try_wait().unwrap().is_none());
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    })
    .await
    .unwrap();
    api(&h.app, &h.b, "POST", ENDPOINT, command.clone(), 429).await;
    child.0.kill().unwrap();
    assert_eq!(child.0.wait().unwrap().signal(), Some(9));
    for app in [&h.app, &reopen(&h)] {
        let result = api(app, &h.b, "POST", ENDPOINT, command.clone(), 503).await;
        assert_eq!(result["detail"], "conversation_outcome_unknown");
    }
    let mut changed = command;
    changed["message"] = "different".into();
    api(&reopen(&h), &h.b, "POST", ENDPOINT, changed, 409).await;
    assert!(h.tools.calls.lock().is_empty());
}
