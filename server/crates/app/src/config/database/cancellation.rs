//! A browser leaving a route may drop its request future at any await.
//! Synchronize the exact BEGIN/ReadyForQuery boundary without sleep races.
use super::{PgConnectOptions, PgPoolOptions};
use sqlx::{Connection, PgConnection};
use tokio::time::{Duration, sleep, timeout};

#[tokio::test]
#[ignore = "tools/rewrite/connection_cancel.py supplies a disposable database"]
async fn cancelled_begin_releases_the_transaction_before_reuse() {
    let options: PgConnectOptions = std::env::var("ASTERING_CANCEL_TEST_DATABASE")
        .unwrap()
        .parse()
        .unwrap();
    assert_eq!(options.get_username(), "lab");
    let name = options.get_database().unwrap();
    assert!(name.starts_with("rehearsal_") && name.ends_with("_b"));
    let mut observer = PgConnection::connect_with(&options).await.unwrap();
    let db = PgPoolOptions::new()
        .max_connections(1)
        .connect_with(options)
        .await
        .unwrap();
    let pid: i32 = sqlx::query_scalar("SELECT pg_backend_pid()")
        .fetch_one(&db)
        .await
        .unwrap();
    let mut dirty = 0;
    for _ in 0..10 {
        sqlx::query("SELECT pg_advisory_lock(63711, $1)")
            .bind(pid)
            .execute(&mut observer)
            .await
            .unwrap();
        {
            // Hold the BEGIN packet after it entered the server, before
            // the driver receives its acknowledgment. Only this test owns
            // these two connections in their otherwise empty database.
            let pending =
                db.begin_with("BEGIN; SELECT pg_advisory_xact_lock(63711, pg_backend_pid())");
            tokio::pin!(pending);
            tokio::select! {
                _ = &mut pending => panic!("the observer still holds the barrier"),
                ready = timeout(Duration::from_secs(5), async {
                    loop {
                        let queued: bool = sqlx::query_scalar(
                            "SELECT EXISTS(SELECT FROM pg_locks
                              WHERE pid=$1 AND locktype='advisory' AND NOT granted)",
                        ).bind(pid).fetch_one(&mut observer).await.unwrap();
                        if queued { break }
                        sleep(Duration::from_millis(5)).await;
                    }
                }) => ready.expect("BEGIN never reached the private barrier"),
            }
        } // cancel before the acknowledgment
        let unlocked: bool = sqlx::query_scalar("SELECT pg_advisory_unlock(63711, $1)")
            .bind(pid)
            .fetch_one(&mut observer)
            .await
            .unwrap();
        assert!(unlocked);
        let mut next = db.acquire().await.unwrap();
        let owner: i32 = sqlx::query_scalar("SELECT pg_backend_pid()")
            .fetch_one(&mut *next)
            .await
            .unwrap();
        assert_eq!(owner, pid);
        let held: bool = sqlx::query_scalar(
            "SELECT EXISTS(SELECT FROM pg_locks WHERE pid=$1 AND locktype='advisory')",
        )
        .bind(pid)
        .fetch_one(&mut observer)
        .await
        .unwrap();
        if held {
            dirty += 1;
            sqlx::query("ROLLBACK").execute(&mut *next).await.unwrap();
        }
        let mut tx = next.begin().await.unwrap();
        sqlx::query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY")
            .execute(&mut *tx)
            .await
            .unwrap();
        tx.commit().await.unwrap();
    }
    db.close().await;
    observer.close().await.unwrap();
    assert_eq!(
        dirty, 0,
        "a cancelled transaction leaked into the next checkout"
    );
}
