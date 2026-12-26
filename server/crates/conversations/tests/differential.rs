//! Invoke the pinned Go search implementation only in this offline test.
//! Build tests/legacy/main.go as the oracle described in CONVERSATIONS.md.
use astering_conversations::{Directory, Error, ListQuery, Metadata, Owner};
use serde::Deserialize;
use serde_json::Value;
use std::{process::Command, time::Instant};

#[derive(Deserialize)]
struct Report {
    query: String,
    scope: String,
    us: Vec<u64>,
    results: Vec<Value>,
}

fn go(root: &std::path::Path, count: usize, runs: usize) -> Vec<Report> {
    let output = Command::new(
        std::env::var_os("ASTERING_TEST_ORACLE").expect("build the synthetic Go oracle first"),
    )
    .arg(root)
    .arg(count.to_string())
    .arg(runs.to_string())
    .output()
    .unwrap();
    assert!(output.status.success());
    serde_json::Deserializer::from_slice(&output.stdout)
        .into_iter()
        .map(|value| value.unwrap())
        .collect()
}

fn median<T: Ord + Copy>(samples: &mut [T]) -> T {
    samples.sort_unstable();
    samples[samples.len() / 2]
}

async fn compare(count: usize, runs: usize) {
    let root = tempfile::Builder::new()
        .prefix("astering-test-")
        .tempdir()
        .unwrap();
    let user = Owner::new(71).unwrap();
    let expected = go(root.path(), count, runs);
    let load = || Directory::new(root.path(), "synthetic-conversation-compatibility", 50).unwrap();
    let store = load();
    let started = Instant::now();
    let stats = store.reconcile(user).await.unwrap();
    let cold = started.elapsed();
    assert_eq!(stats.records_opened, count);
    assert!(!stats.cache_write_failed);
    let before = Instant::now();
    let after_restart = load().reconcile(user).await.unwrap();
    let reload = before.elapsed();
    assert_eq!(after_restart.reused, count);
    assert_eq!(after_restart.records_opened, 0);
    println!(
        "files={count} migration_us={} migration_bytes={} restart_us={} metadata_bytes={}",
        cold.as_micros(),
        stats.record_bytes,
        reload.as_micros(),
        after_restart.cache_bytes
    );
    let mut unread = None;
    for (i, mut report) in expected.into_iter().enumerate() {
        let q = ListQuery {
            q: report.query,
            scope: serde_json::from_value(Value::String(report.scope)).unwrap(),
            ..Default::default()
        };
        let mut rust = Vec::new();
        let mut stats = None;
        for _ in 0..runs {
            let start = Instant::now();
            let (page, metrics) = store.measured_list(user, q.clone()).await.unwrap();
            rust.push(start.elapsed());
            stats = Some(metrics);
            assert_eq!(page.total, report.results.len());
            assert_eq!(page.total_pages, report.results.len().div_ceil(50));
            check_items(&page.items, &report.results[..page.total.min(50)]);
            if i == 0 {
                assert_eq!(metrics.record_bytes, 0);
                assert_eq!(metrics.records_opened, 0);
                unread = page.items.iter().find(|row| row.unread).cloned();
            }
        }
        let stats = stats.unwrap();
        println!(
            "case={i} runs={runs} total={} go_median_us={} rust_median_us={} opened={} bytes={}",
            report.results.len(),
            median(&mut report.us),
            median(&mut rust).as_micros(),
            stats.records_opened,
            stats.record_bytes
        );
        for n in [2, report.results.len().div_ceil(50).max(1), count + 1] {
            let page = store
                .list(
                    user,
                    ListQuery {
                        page: n,
                        ..q.clone()
                    },
                )
                .await
                .unwrap();
            let start = ((n - 1) * 50).min(report.results.len());
            let end = (start + 50).min(report.results.len());
            check_items(&page.items, &report.results[start..end]);
        }
    }

    let target = unread.unwrap();
    let changed = store
        .organize(
            user,
            target.id,
            Metadata {
                archived: Some(true),
                title: Some("新标题".into()),
                ..Default::default()
            },
        )
        .await
        .unwrap();
    assert!(!changed.pinned && changed.archived && changed.unread);
    let receipt = store
        .mark_read(user, target.id, target.latest_reply_id)
        .await
        .unwrap();
    assert!(!receipt.unread);
    let other = Owner::new(72).unwrap();
    assert!(
        store
            .list(other, Default::default())
            .await
            .unwrap()
            .items
            .is_empty()
    );
    assert!(matches!(
        store
            .mark_read(other, target.id, receipt.latest_reply_id)
            .await,
        Err(Error::Missing)
    ));
    // A real Go read validates Rust-written ciphertext, ordering, receipt and
    // preservation of every originally indexed user and assistant message.
    for report in go(root.path(), 0, 1) {
        let page = load()
            .list(
                user,
                ListQuery {
                    q: report.query,
                    scope: serde_json::from_value(Value::String(report.scope)).unwrap(),
                    ..Default::default()
                },
            )
            .await
            .unwrap();
        assert_eq!(page.total, report.results.len());
        check_items(&page.items, &report.results[..page.total.min(50)]);
    }
}

fn check_items(items: &[astering_conversations::Summary], expected: &[Value]) {
    assert_eq!(items.len(), expected.len());
    for (row, old) in items.iter().zip(expected) {
        assert_eq!(serde_json::to_value(row).unwrap(), *old);
    }
}

#[tokio::test]
#[ignore = "requires separately built .81 test-only oracle"]
async fn old_and_new_round_trip() {
    compare(80, 2).await;
}

#[tokio::test]
#[ignore = "release stress test with separately built .81 oracle"]
async fn stress_10k() {
    compare(10_000, 7).await;
}
