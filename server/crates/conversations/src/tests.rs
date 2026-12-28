use super::*;
use serde_json::{Value, json};
use std::{
    fs,
    os::unix::fs::{PermissionsExt, symlink},
    time::Duration,
};

#[cfg(feature = "http")]
mod routes;

const A: Owner = Owner(71);
const B: Owner = Owner(72);
const TURN: Uuid = Uuid::from_u128(17);
const CHAT: Uuid = Uuid::from_u128(91);
const SECRET: &str = "synthetic-conversation-compatibility";

struct Lab(tempfile::TempDir, Directory);

#[tokio::test]
async fn reader_and_writer_bursts_wait_before_dispatch_without_replaying_work() {
    let Lab(_tmp, dir) = Lab::new();
    for slots in [&dir.0.readers, &dir.0.writers] {
        let all = 3;
        let mut held = Vec::new();
        for _ in 0..all {
            held.push(slots.try_now().unwrap());
        }
        let count = Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let seen = count.clone();
        let mut queued = std::pin::pin!(dir.job(slots, move |_, _| {
            Ok(seen.fetch_add(1, Ordering::SeqCst))
        }));
        tokio::select! {
            biased;
            result = &mut queued => panic!("burst rejected before I/O admission: {result:?}"),
            _ = std::future::ready(()) => (),
        }
        drop(held);
        assert_eq!(queued.await.unwrap(), 0);
        assert_eq!(count.load(Ordering::SeqCst), 1);
        let mut held_again = Vec::new();
        for _ in 0..all {
            held_again.push(slots.try_now().unwrap());
        }
    }
}

impl Lab {
    fn new() -> Self {
        let path = tempfile::Builder::new()
            .prefix("astering-test-")
            .tempdir()
            .unwrap();
        let store = Directory::new(path.path(), SECRET, 4).unwrap();
        Self(path, store)
    }

    fn files(&self, user: Owner) -> Files<'_> {
        Files::at(self.0.path(), &self.1.0.key, user, true).unwrap()
    }

    fn account(&self, user: Owner) -> PathBuf {
        self.0
            .path()
            .join(".tcymc-ai/conversations")
            .join(user.0.to_string())
    }

    fn write(&self, user: Owner, id: Uuid, value: &Value) {
        self.files(user)
            .save_record(id, serde_json::to_vec(value).unwrap(), || Ok(()))
            .unwrap();
    }
}

fn example(id: Uuid) -> Value {
    json!({
        "id":id, "title":"示例记录", "created":"2026-03-01T04:05:06Z",
        "updated":"2026-03-02T04:05:06Z", "read_through_reply_id":"",
        "compactions":[],
        "turns":[
            {"id":TURN,"prompt":"定位 αΣ", "status":"completed","request_id":"r1",
              "started":"2026-03-01T04:05:06Z",
              "finished":"2026-03-01T04:05:09.700001Z",
              "result":{"reply":"确定了答案", "steps":[{"secret":"never-export"}]}},
            {"id":Uuid::from_u128(18), "prompt":"重试", "status":"failed", "request_id":"r2",
              "started":"2026-03-02T04:05:06Z",
              "result":{"error_code":"DISCONNECTED","stage":"model","extra":"never-export"}}
        ],
        "states":[null,{"input":{"connection_id":"abc","secret":"never-export"},
        "messages":[{"role":"user","content":"never-export"}],"result":{"stage":"model"}}],
        "contexts":[[{"role":"user","native":{"provider":"never-export","precision":9007199254740993_u64}}],[]],
        "requests":{"r1":"fp1","r2":"fp2"},
        "context_rebased":{TURN.to_string():true},
        "future_field":"never-export"
    })
}

#[tokio::test]
async fn metadata_repair_restarts_and_damaged_sources() {
    let lab = Lab::new();
    let d = &lab.1;
    let other = Uuid::new_v4();
    lab.write(A, CHAT, &example(CHAT));
    lab.write(A, other, &example(other));
    let first = d.reconcile(A).await.unwrap();
    assert_eq!((first.records_opened, first.reused), (2, 0));
    let second = d.reconcile(A).await.unwrap();
    assert_eq!((second.records_opened, second.reused), (0, 2));
    let cache = lab.account(A).join(".directory-v1");
    assert_eq!(
        fs::metadata(&cache).unwrap().permissions().mode() & 0o777,
        0o600
    );
    assert!(!String::from_utf8_lossy(&fs::read(&cache).unwrap()).contains("示例"));
    fs::write(&cache, b"interrupted snapshot").unwrap();
    assert_eq!(d.reconcile(A).await.unwrap().records_opened, 2);
    let mut changed = example(CHAT);
    changed["title"] = json!("更新后的记录");
    lab.write(A, CHAT, &changed);
    let partial = d.reconcile(A).await.unwrap();
    assert_eq!((partial.records_opened, partial.reused), (1, 1));
    fs::remove_file(lab.account(A).join(format!("{other}.enc"))).unwrap();
    d.reconcile(A).await.unwrap();
    let (page, hot) = d.measured_list(A, Default::default()).await.unwrap();
    assert_eq!(page.total, 1);
    assert_eq!(page.items[0].title, "更新后的记录");
    assert_eq!((hot.cache_bytes, hot.record_bytes), (0, 0));
    let source = lab.account(A).join(format!("{CHAT}.enc"));
    fs::write(&source, b"corrupt").unwrap();
    assert!(matches!(d.reconcile(A).await, Err(Error::InvalidRecord)));
    assert!(matches!(
        d.list(A, Default::default()).await,
        Err(Error::InvalidRecord)
    ));
    assert_eq!(fs::read(&source).unwrap(), b"corrupt");
}

#[tokio::test]
async fn credentials_and_files_are_account_and_conversation_bound() {
    let lab = Lab::new();
    assert!(matches!(Owner::new(-1), Err(Error::Forbidden)));
    assert!(matches!(
        Directory::new(lab.0.path(), "", 1),
        Err(Error::Config)
    ));
    lab.write(A, CHAT, &example(CHAT));
    let d = &lab.1;
    let invalid = Directory::new(lab.0.path(), "another secret", 4).unwrap();
    assert!(matches!(
        invalid.reconcile(A).await,
        Err(Error::InvalidRecord)
    ));
    let src = lab.account(A).join(format!("{CHAT}.enc"));
    let dst = lab.account(B).join(format!("{CHAT}.enc"));
    lab.files(B);
    fs::copy(&src, &dst).unwrap();
    assert!(matches!(d.reconcile(B).await, Err(Error::InvalidRecord)));
    let other = lab.account(A).join(format!("{}.enc", Uuid::new_v4()));
    fs::copy(&src, &other).unwrap();
    assert!(matches!(d.reconcile(A).await, Err(Error::InvalidRecord)));
    fs::remove_file(other).unwrap();
    fs::remove_file(&dst).unwrap();
    symlink(&src, &dst).unwrap();
    assert!(matches!(d.reconcile(B).await, Err(Error::UnsafePath)));
    fs::remove_file(&dst).unwrap();
    fs::hard_link(&src, &dst).unwrap();
    assert!(matches!(d.reconcile(B).await, Err(Error::UnsafePath)));
    fs::remove_file(&dst).unwrap();
    fs::remove_dir(lab.account(B)).unwrap();
    symlink(lab.account(A), lab.account(B)).unwrap();
    assert!(matches!(d.reconcile(B).await, Err(Error::UnsafePath)));
    assert_eq!(d.list(A, Default::default()).await.unwrap().total, 1);
}

#[tokio::test]
async fn concurrent_metadata_receipts_search_and_opaque_context() {
    let lab = Lab::new();
    let d = &lab.1;
    let source = example(CHAT);
    lab.write(A, CHAT, &source);
    let mut jobs = tokio::task::JoinSet::new();
    for _ in 0..12 {
        let list = d.clone();
        jobs.spawn(async move { list.measured_list(A, Default::default()).await.unwrap() });
    }
    let mut opened = 0;
    while let Some(join) = jobs.join_next().await {
        let (page, stats) = join.unwrap();
        opened += stats.records_opened;
        assert!(page.items[0].unread);
    }
    assert_eq!(opened, 1);
    for (q, n) in [
        (" never-export ", 0),
        ("DISCONNECTED", 0),
        ("αΣ", 1),
        ("案", 1),
        ("示例", 1),
    ] {
        let page = d
            .list(
                A,
                ListQuery {
                    q: q.into(),
                    ..Default::default()
                },
            )
            .await
            .unwrap();
        assert_eq!(page.total, n);
    }
    let summary = d.list(A, Default::default()).await.unwrap().items.remove(0);
    let (title, read, pin) = tokio::join!(
        d.organize(
            A,
            CHAT,
            Metadata {
                title: Some("  变化  ".into()),
                ..Default::default()
            }
        ),
        d.mark_read(A, CHAT, summary.latest_reply_id.clone()),
        d.organize(
            A,
            CHAT,
            Metadata {
                pinned: Some(true),
                ..Default::default()
            }
        )
    );
    title.unwrap();
    read.unwrap();
    pin.unwrap();
    let after = d.list(A, Default::default()).await.unwrap().items.remove(0);
    assert!(after.pinned && !after.unread);
    assert_eq!(after.title, "变化");
    assert_eq!(summary.updated, after.updated);
    let (_, plain) = lab.files(A).load_record(CHAT).unwrap();
    let saved: Value = serde_json::from_slice(&plain).unwrap();
    for field in [
        "future_field",
        "turns",
        "states",
        "contexts",
        "requests",
        "context_rebased",
    ] {
        assert_eq!(source[field], saved[field]);
    }
    assert!(matches!(
        d.organize(
            A,
            CHAT,
            Metadata {
                pinned: Some(true),
                archived: Some(true),
                ..Default::default()
            }
        )
        .await,
        Err(Error::InvalidMetadata)
    ));
    assert!(
        d.organize(
            A,
            CHAT,
            Metadata {
                archived: Some(true),
                ..Default::default()
            }
        )
        .await
        .unwrap()
        .archived
    );
    let active = d
        .list(
            A,
            ListQuery {
                scope: Scope::Active,
                ..Default::default()
            },
        )
        .await
        .unwrap();
    assert_eq!(active.total, 0);
}

#[tokio::test]
async fn stale_receipts_never_hide_a_new_retry() {
    let lab = Lab::new();
    let d = &lab.1;
    let mut original = example(CHAT);
    original
        .as_object_mut()
        .unwrap()
        .remove("read_through_reply_id");
    lab.write(A, CHAT, &original);
    let summary = d.list(A, Default::default()).await.unwrap().items.remove(0);
    assert!(!summary.unread);
    d.organize(
        A,
        CHAT,
        Metadata {
            pinned: Some(true),
            ..Default::default()
        },
    )
    .await
    .unwrap();
    let mut fresh: Value =
        serde_json::from_slice(&lab.files(A).load_record(CHAT).unwrap().1).unwrap();
    assert_eq!(fresh["read_through_reply_id"], summary.latest_reply_id);
    fresh["turns"][1]["result"] = json!({"reply":"恢复后的结果"});
    fresh["turns"][1]["status"] = json!("completed");
    lab.write(A, CHAT, &fresh);
    d.reconcile(A).await.unwrap();
    let latest = d.list(A, Default::default()).await.unwrap().items.remove(0);
    assert!(latest.unread);
    assert!(matches!(
        d.mark_read(A, CHAT, summary.latest_reply_id).await,
        Err(Error::ReplyChanged)
    ));
    let ack = d.mark_read(A, CHAT, latest.latest_reply_id).await.unwrap();
    assert!(!ack.unread);
    original["turns"].as_array_mut().unwrap().pop();
    let old = Record::from_bytes(&serde_json::to_vec(&original).unwrap(), CHAT)
        .unwrap()
        .receipt()
        .unwrap();
    let stable = d.mark_read(A, CHAT, old.latest_reply_id).await.unwrap();
    assert_eq!(stable.read_through_reply_id, ack.read_through_reply_id);
}

fn rename(r: &mut Record) -> Result<bool> {
    r.organize(Metadata {
        title: Some("未提交".into()),
        ..Default::default()
    })
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn held_write_does_not_block_other_chats_and_cancellation_does_not_publish() {
    let lab = Lab::new();
    let d = &lab.1;
    let other = Uuid::new_v4();
    for (owner, id) in [(A, CHAT), (A, other), (B, CHAT)] {
        lab.write(owner, id, &example(id));
    }
    d.reconcile(A).await.unwrap();
    let original = lab.files(A).load_record(CHAT).unwrap().1;
    let (staged, paused) = tokio::sync::oneshot::channel();
    let (release, gate) = std::sync::mpsc::channel();
    let copy = d.clone();
    let first = tokio::spawn(async move {
        copy.edit(
            A,
            CHAT,
            rename,
            move || {
                staged.send(()).unwrap();
                gate.recv_timeout(Duration::from_secs(8)).unwrap();
                Ok(())
            },
            |_, _| Ok(()),
        )
        .await
    });
    paused.await.unwrap();
    tokio::time::timeout(Duration::from_secs(3), async {
        d.organize(
            A,
            other,
            Metadata {
                archived: Some(true),
                ..Default::default()
            },
        )
        .await
        .unwrap();
        d.organize(
            B,
            CHAT,
            Metadata {
                pinned: Some(true),
                ..Default::default()
            },
        )
        .await
        .unwrap();
        assert_eq!(d.list(A, Default::default()).await.unwrap().total, 2);
    })
    .await
    .unwrap();
    first.abort();
    assert!(first.await.unwrap_err().is_cancelled());
    release.send(()).unwrap();
    let denied = d
        .edit(
            A,
            CHAT,
            rename,
            || Err::<(), _>(Error::Forbidden),
            |_, _| Ok(()),
        )
        .await;
    assert_eq!(denied, Err(Error::Forbidden));
    assert_eq!(lab.files(A).load_record(CHAT).unwrap().1, original);
    assert!(fs::read_dir(lab.account(A)).unwrap().all(|e| {
        !e.unwrap()
            .file_name()
            .to_string_lossy()
            .starts_with(".conversation-")
    }));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn search_snapshot_never_blocks_writes_or_releases_a_stale_page() {
    let lab = Lab::new();
    let d = &lab.1;
    lab.write(A, CHAT, &example(CHAT));
    lab.write(B, CHAT, &example(CHAT));
    d.reconcile(A).await.unwrap();
    let (staged, paused) = tokio::sync::oneshot::channel();
    let (release, gate) = std::sync::mpsc::channel();
    let copy = d.clone();
    let search = tokio::task::spawn_blocking(move || {
        let cancel = Cancellation(Arc::new(AtomicBool::new(false)));
        let query = ListQuery {
            q: "示例".into(),
            per_page: 4,
            ..Default::default()
        };
        copy.0.account(A).search(
            &query,
            || {
                staged.send(()).unwrap();
                gate.recv_timeout(Duration::from_secs(8)).unwrap();
                copy.0.files(A)
            },
            &mut Metrics::default(),
            &cancel,
        )
    });
    paused.await.unwrap();
    tokio::time::timeout(Duration::from_secs(3), async {
        d.organize(
            A,
            CHAT,
            Metadata {
                title: Some("已经更新".to_owned()),
                ..Default::default()
            },
        )
        .await
        .unwrap();
        d.organize(
            B,
            CHAT,
            Metadata {
                pinned: Some(true),
                ..Default::default()
            },
        )
        .await
        .unwrap();
        assert_eq!(
            d.list(A, Default::default()).await.unwrap().items[0].title,
            "已经更新"
        );
    })
    .await
    .unwrap();
    release.send(()).unwrap();
    assert!(matches!(search.await.unwrap(), Err(Error::Changed)));
}

#[cfg(feature = "http")]
#[test]
#[ignore = "uses the pinned Go detail implementation and 1,000 synthetic turns"]
fn thousand_turns() {
    use crate::detail::wire::Conversation;
    use std::{process::Command, time::Instant};
    let lab = Lab::new();
    let output = Command::new(std::env::var_os("ASTERING_TEST_ORACLE").unwrap())
        .arg(lab.0.path())
        .arg("1")
        .arg("detail")
        .output()
        .unwrap();
    assert!(output.status.success());
    let oracle: Value = serde_json::from_slice(&output.stdout).unwrap();
    let detail = &oracle["detail"];
    let mut go: Vec<u64> = serde_json::from_value(oracle["us"].clone()).unwrap();
    let mut rust = Vec::new();
    let mut raw_size = 0;
    let id = Uuid::parse_str(detail["id"].as_str().unwrap()).unwrap();
    for _ in 0..7 {
        let start = Instant::now();
        let files = lab.1.0.files(A).unwrap();
        let (stamp, raw) = files.load_record(id).unwrap();
        let parsed = Record::from_bytes(&raw, id).unwrap();
        let mut item = Conversation::from_record(&parsed, &raw).unwrap();
        item.decorate(&files, stamp.size(), &Default::default())
            .unwrap();
        rust.push(start.elapsed().as_micros());
        raw_size = stamp.size();
        let got = serde_json::to_value(item).unwrap();
        assert_eq!(got["turns"].as_array().unwrap().len(), 1000);
        for (i, (a, b)) in got["turns"]
            .as_array()
            .unwrap()
            .iter()
            .zip(detail["turns"].as_array().unwrap())
            .enumerate()
        {
            assert_eq!(a, b, "turn {i}");
        }
        assert!(got == *detail, "top-level detail fields differ");
        assert_eq!(got["compact_error"], "INTERRUPTED");
        assert_eq!(
            got["turns"][999]["result"]["operations"][0]["status"],
            "unknown"
        );
    }
    go.sort_unstable();
    rust.sort_unstable();
    println!(
        "turns=1000 runs=7 bytes={raw_size} go_median_us={} rust_median_us={}",
        go[3], rust[3]
    );
}

#[cfg(feature = "http")]
#[tokio::test]
async fn drive_sweep_private_context_and_missing_pin() {
    let lab = Lab::new();
    let mut raw = example(CHAT);
    let mut file = json!({"name":"test.png","id":"a".repeat(64),"mime":"image/png","size":12,"drive_file_id":51});
    raw["draft_attachments"] = json!([file]);
    raw["contexts"][0][0]["attachments"] = json!([file]);
    file["drive_file_id"] = 52.into();
    raw["states"][1]["known_attachments"] = json!([file]);
    lab.write(A, CHAT, &raw);
    let found = lab.1.drive_references(A, 51).await.unwrap();
    assert_eq!(found.len(), 1);
    assert!(found[0].sent && found[0].draft);
    let hidden = lab.1.drive_references(A, 52).await.unwrap();
    assert_eq!(hidden.len(), 1);
    assert!(!hidden[0].sent && !hidden[0].draft);
    assert!(lab.1.drive_references(B, 51).await.unwrap().is_empty());
    assert!(lab.1.drive_references(A, 53).await.unwrap().is_empty());
    fs::write(lab.account(A).join(format!("{CHAT}.enc")), b"broken").unwrap();
    assert!(lab.1.drive_references(A, 53).await.is_err());
}

#[cfg(feature = "http")]
mod migration_audit;
