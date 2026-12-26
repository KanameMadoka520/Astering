use super::*;
use base64::{
    Engine as _,
    engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD},
};
use sha2::{Digest, Sha256};
const DAV: &str = "/api/v2/user/settings/token/caldav";
const AUTH: &str = "/api/v2/oauth/authorize";
const TOKEN: &str = "/api/v2/oauth/token";

fn basic(name: &str, password: &str) -> HeaderMap {
    let mut headers = HeaderMap::new();
    let value = format!("Basic {}", STANDARD.encode(format!("{name}:{password}")));
    headers.insert(header::AUTHORIZATION, value.parse().unwrap());
    headers
}

#[tokio::test]
#[ignore = "uses isolated .81 identity DB"]
async fn calendar_credentials_preserve_scope_after_hot_cache() {
    let f = Fixture::prepare().await;
    let uid = f.user("calendar-owner").await;
    let login = f.login("calendar-owner").await.bearer();
    let local = basic("calendar-owner", "calendar-owner");
    let ip = "127.0.0.1".parse().unwrap();
    let user = f.identity.calendar_user(&local, ip).await.unwrap();
    assert_eq!(user.id(), uid);
    sqlx::query("INSERT INTO totp(user_id,secret,enabled) VALUES($1,'synthetic',true)")
        .bind(uid)
        .execute(&f.db)
        .await
        .unwrap();
    assert!(f.identity.calendar_user(&local, ip).await.is_err());
    let credential = request(&f.app, "POST", DAV, None, &[("authorization", &login)])
        .await
        .expect(201);
    let id = credential.json["id"].as_i64().unwrap();
    let value = credential.json["token"].as_str().unwrap();
    assert_eq!(value.len(), 64);
    let headers = basic("calendar-owner", value);
    let actor = f.identity.calendar_user(&headers, ip).await.unwrap();
    assert_eq!(actor.username(), "calendar-owner");
    assert_eq!(actor.id(), uid);
    let listed = request(&f.app, "GET", DAV, None, &[("authorization", &login)])
        .await
        .expect(200);
    assert_eq!(listed.json["items"][0]["token"], "");
    for _ in 0..15 {
        assert_eq!(
            f.identity.calendar_user(&headers, ip).await.unwrap().id(),
            uid
        )
    }
    assert!(
        f.identity
            .calendar_user(&basic("different", value), ip)
            .await
            .is_err()
    );
    assert!(f.identity.authenticate(&headers).await.is_err());
    request(
        &f.app,
        "DELETE",
        &format!("{DAV}/{id}"),
        None,
        &[("authorization", &login)],
    )
    .await
    .expect(204);
    assert!(f.identity.calendar_user(&headers, ip).await.is_err());
    let mut tx = f.db.begin().await.unwrap();
    assert!(actor.revalidate(&mut tx, true).await.is_err());
    tx.rollback().await.unwrap();
    f.finish().await
}

fn native(verifier: &str) -> Value {
    json!({"response_type":"code","client_id":"test-app","redirect_uri":"astering-desktop://callback",
        "code_challenge":URL_SAFE_NO_PAD.encode(Sha256::digest(verifier.as_bytes())),"code_challenge_method":"S256","state":"xyz"})
}
async fn grant(f: &Fixture, bearer: &str, verifier: &str) -> Value {
    let params = native(verifier);
    let response = request(
        &f.app,
        "POST",
        AUTH,
        Some(params.clone()),
        &[("authorization", bearer)],
    )
    .await
    .expect(200);
    assert_eq!(response.json["state"], "xyz");
    json!({"code":response.json["code"],"client_id":"test-app","redirect_uri":params["redirect_uri"],
        "grant_type":"authorization_code","code_verifier":verifier})
}

#[tokio::test]
#[ignore = "uses isolated .81 identity DB"]
async fn one_time_native_grants_and_rotation_without_cookie_impact() {
    let f = Fixture::prepare().await;
    let uid = f.user("app-owner").await;
    let bearer = f.login("app-owner").await.bearer();
    let verifier = URL_SAFE_NO_PAD.encode(Sha256::digest(Uuid::new_v4().as_bytes()));
    let data = grant(&f, &bearer, &verifier).await;
    let (a, b) = tokio::join!(
        request(&f.app, "POST", TOKEN, Some(data.clone()), &[]),
        request(&f.app, "POST", TOKEN, Some(data.clone()), &[])
    );
    let (success, fail) = if a.status == 200 { (a, b) } else { (b, a) };
    fail.error(400, 17004);
    assert_eq!(success.cookies().count(), 0);
    assert_eq!(success.json["token_type"], "bearer");
    assert_eq!(success.json["expires_in"], 600);
    let access = format!("Bearer {}", success.json["access_token"].as_str().unwrap());
    assert_eq!(me(&f.app, &access).await.expect(200).json["id"], uid);
    let refresh =
        json!({"grant_type":"refresh_token","refresh_token":success.json["refresh_token"]});
    let next = request(&f.app, "POST", TOKEN, Some(refresh.clone()), &[])
        .await
        .expect(200);
    assert_eq!(next.cookies().count(), 0);
    assert_ne!(next.json["refresh_token"], refresh["refresh_token"]);
    let old = request(&f.app, "POST", TOKEN, Some(refresh), &[]).await;
    assert_eq!(old.cookies().count(), 0);
    old.error(401, 16002);
    let exchange = grant(&f, &bearer, &verifier).await;
    sqlx::query("UPDATE oauth_codes SET expires_at=now()-INTERVAL '1 hour'")
        .execute(&f.db)
        .await
        .unwrap();
    let _next = grant(&f, &bearer, &verifier).await;
    assert_eq!(f.identity.cleanup_expired(5).await.unwrap().grants, 1);
    request(&f.app, "POST", TOKEN, Some(exchange), &[])
        .await
        .error(400, 17004);
    assert_eq!(
        sqlx::query_scalar::<_, i64>("SELECT count(*) FROM oauth_codes")
            .fetch_one(&f.db)
            .await
            .unwrap(),
        1
    );
    f.finish().await
}
