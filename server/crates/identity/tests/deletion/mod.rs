use super::*;
use astering_identity::{AccountMail, Notice};

async fn send(app: &Router, bearer: &str, action: &str, body: Value) -> Reply {
    request(
        app,
        "POST",
        &format!("/api/v2/user/deletion/{action}"),
        Some(body),
        &[("authorization", bearer)],
    )
    .await
}

fn read(mail: &mut tokio::sync::mpsc::Receiver<AccountMail>) -> String {
    let msg = mail.try_recv().unwrap();
    let Notice::Deletion { link } = msg.notice else {
        panic!("expected a deletion confirmation")
    };
    link.strip_prefix(&format!("{ORIGIN}/app/#accountDeletionConfirm="))
        .unwrap()
        .to_owned()
}

#[tokio::test]
#[ignore = "requires isolated identity PostgreSQL .81 schema"]
async fn deletion_proof_is_one_time_and_cancellable() {
    let mut f = Fixture::prepare().await;
    let (sender, mut mail) = tokio::sync::mpsc::channel(10);
    let mut cfg = config();
    cfg.enable_account_mail(sender);
    f.app = app(&Identity::new(f.db.clone(), cfg));
    let uid = f.user("one-user").await;
    f.user("two-user").await;
    let first = f.login("one-user").await.bearer();
    let second = f.login("two-user").await.bearer();
    let body = json!({"password":"one-user"});
    let ask = || send(&f.app, &first, "request", body.clone());
    let cancel = || send(&f.app, &first, "cancel", body.clone());
    let confirm = |raw: &str| send(&f.app, &first, "confirm", json!({"token":raw}));
    send(
        &f.app,
        &first,
        "request",
        json!({"password":"not-the-password"}),
    )
    .await
    .error(403, 1011);
    assert!(mail.try_recv().is_err());
    ask().await.expect(204);
    let prior = read(&mut mail);
    ask().await.expect(204);
    let token = read(&mut mail);
    assert_ne!(token, prior);
    confirm(&prior).await.error(400, 1028);
    send(&f.app, &second, "confirm", json!({"token":token}))
        .await
        .error(403, 1029);
    let (left, right) = tokio::join!(confirm(&token), confirm(&token));
    assert!(matches!(
        (left.status, right.status),
        (204, 400) | (400, 204)
    ));
    let scheduled = || {
        sqlx::query_scalar::<_,bool>(
        "SELECT COALESCE(deletion_scheduled_at - (clock_timestamp() AT TIME ZONE 'UTC') BETWEEN interval '71 hours 59 minutes' AND interval '72 hours',false) FROM users WHERE id=$1")
        .bind(uid).fetch_one(&f.db)
    };
    assert!(scheduled().await.unwrap());
    send(&f.app, &first, "cancel", json!({"password":""}))
        .await
        .error(403, 1011);
    assert!(scheduled().await.unwrap());
    cancel().await.expect(204);
    assert!(!scheduled().await.unwrap());
    ask().await.expect(204);
    let canceled = read(&mut mail);
    cancel().await.expect(204);
    confirm(&canceled).await.error(400, 1028);
    ask().await.expect(204);
    let expired = read(&mut mail);
    sqlx::query("UPDATE user_tokens SET created=created-interval '25 hours' WHERE user_id=$1")
        .bind(uid)
        .execute(&f.db)
        .await
        .unwrap();
    confirm(&expired).await.error(400, 1028);
    drop(mail);
    ask().await.expect(503);
    assert!(!scheduled().await.unwrap());
    f.finish().await;
}

#[tokio::test]
#[ignore = "requires isolated identity PostgreSQL .81 schema"]
async fn last_active_administrator_cannot_be_scheduled_twice() {
    let mut f = Fixture::prepare().await;
    let (sender, mut mail) = tokio::sync::mpsc::channel(10);
    let mut cfg = config();
    cfg.enable_account_mail(sender);
    f.app = app(&Identity::new(f.db.clone(), cfg));
    let one = f.user("one-user").await;
    f.user("two-user").await;
    let a = f.login("one-user").await.bearer();
    let b = f.login("two-user").await.bearer();
    sqlx::query("UPDATE users SET is_admin=true WHERE id=$1")
        .bind(one)
        .execute(&f.db)
        .await
        .unwrap();
    send(&f.app, &a, "request", json!({"password":"one-user"}))
        .await
        .error(400, 1030);
    sqlx::query("UPDATE users SET is_admin=true")
        .execute(&f.db)
        .await
        .unwrap();
    send(&f.app, &a, "request", json!({"password":"one-user"}))
        .await
        .expect(204);
    send(&f.app, &b, "request", json!({"password":"two-user"}))
        .await
        .expect(204);
    let left = read(&mut mail);
    let right = read(&mut mail);
    let (a, b) = tokio::join!(
        send(&f.app, &a, "confirm", json!({"token":left})),
        send(&f.app, &b, "confirm", json!({"token":right}))
    );
    match (a.status, b.status) {
        (204, 400) => b.error(400, 1030),
        (400, 204) => a.error(400, 1030),
        _ => panic!("only one active admin may be scheduled"),
    }
    let count: i64 =
        sqlx::query_scalar("SELECT COUNT(*) FROM users WHERE deletion_scheduled_at IS NULL")
            .fetch_one(&f.db)
            .await
            .unwrap();
    assert_eq!(count, 1);
    f.finish().await;
}

#[tokio::test]
#[ignore = "requires isolated identity PostgreSQL .81 schema"]
async fn unattended_sessions_cannot_outlive_revocation_or_revive_after_cancellation() {
    let mut f = Fixture::prepare().await;
    let (sender, mut mail) = tokio::sync::mpsc::channel(10);
    let mut cfg = config();
    cfg.enable_account_mail(sender);
    f.identity = Identity::new(f.db.clone(), cfg);
    f.app = app(&f.identity);
    let uid = f.user("signed-in").await;
    let other = f.user("untouched").await;
    let session = f.login("signed-in").await.bearer();
    let deadline = chrono::Utc::now().timestamp() + 120;
    let task = |id| f.identity.automation_session(id, Uuid::new_v4(), deadline);
    let old = task(uid).await.unwrap();
    let second = task(other).await.unwrap();
    let json = json!({"password":"signed-in"});
    send(&f.app, &session, "request", json.clone())
        .await
        .expect(204);
    let proof = read(&mut mail);
    send(&f.app, &session, "confirm", json!({"token":proof}))
        .await
        .expect(204);
    assert!(f.identity.begin_authorized(&old).await.is_err());
    assert!(task(uid).await.is_err());
    send(&f.app, &session, "cancel", json).await.expect(204);
    assert!(f.identity.begin_authorized(&old).await.is_err());
    let fresh = task(uid).await.unwrap();
    request(
        &f.app,
        "POST",
        "/api/v2/user/password",
        Some(json!({"old_password":"signed-in","new_password":"long-enough"})),
        &[("authorization", &session)],
    )
    .await
    .expect(200);
    me(&f.app, &session).await.error(401, 11);
    assert!(f.identity.begin_authorized(&fresh).await.is_err());
    let pending = task(uid).await.unwrap();
    sqlx::query("UPDATE users SET status=2 WHERE id=$1")
        .bind(uid)
        .execute(&f.db)
        .await
        .unwrap();
    assert!(f.identity.begin_authorized(&pending).await.is_err());
    assert!(task(uid).await.is_err());
    f.identity
        .begin_authorized(&second)
        .await
        .unwrap()
        .commit()
        .await
        .unwrap();
    f.identity.finish_automation(&second).await.unwrap();
    assert!(f.identity.begin_authorized(&second).await.is_err());
    f.finish().await;
}
