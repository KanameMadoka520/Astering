//! Signing keys are generated per fixture and never serialized to disk.
use super::*;
use astering_identity::{
    AuthError,
    openid::{Host, Request as OidcRequest, UNAVAILABLE},
};
use base64::{Engine as _, engine::general_purpose::URL_SAFE_NO_PAD as B64};
use ring::{
    rand::SystemRandom,
    signature::{Ed25519KeyPair, KeyPair},
};
use std::{
    future::Future,
    pin::Pin,
    sync::{
        Arc,
        atomic::{AtomicUsize, Ordering},
    },
};
use url::Url;
use zeroize::Zeroizing;
const ISS: &str = "https://login.example.test";
const CALLBACK: &str = "/api/v2/auth/openid/signin/callback";
struct Provider {
    signing: Ed25519KeyPair,
    external: bool,
    calls: AtomicUsize,
    removals: AtomicUsize,
}
fn settings() -> Value {
    json!({"signin":{"name":"Fixture","authurl":ISS,"clientid":"public-client","clientsecret":"private-string",
        "scope":"openid profile email","emailfallback":true}})
}
impl Provider {
    fn new(external: bool) -> Arc<Self> {
        let pk = Ed25519KeyPair::generate_pkcs8(&SystemRandom::new()).unwrap();
        Arc::new(Self {
            signing: Ed25519KeyPair::from_pkcs8(pk.as_ref()).unwrap(),
            external,
            calls: AtomicUsize::new(0),
            removals: AtomicUsize::new(0),
        })
    }
    fn issue(&self, code: &str) -> String {
        let now = chrono::Utc::now().timestamp();
        let mut claims = json!({"sub":"subject-01","iss":ISS,"aud":"public-client","exp":now+300,"iat":now,
           "preferred_username":"fresh","email":"fresh@example.test","email_verified":"true","name":"Real Provider",
           "picture":format!("{ISS}/img"),
           "vikunja_groups":[{"oidcID":"group-id","name":"SCIENCE","description":"Example"}],
           "extra_settings_links":{"Profile":"https://login.example.test/users/me","Invalid":"javascript:invalid"}});
        match code {
            "access" => claims["at_hash"] = json!("invalid"),
            "expired" => claims["exp"] = json!(now - 300),
            "different" => claims["iss"] = json!("https://third.example.test"),
            "client" => claims["aud"] = json!("other-client"),
            "azp" => claims["azp"] = json!("different"),
            "multi" => claims["aud"] = json!(["public-client", "other"]),
            "nonce" => claims["nonce"] = json!("other"),
            "mismatch" => claims["name"] = json!(""),
            "supplement" => {
                claims["picture"] = Value::Null;
                claims["vikunja_groups"] = json!([]);
                claims["extra_settings_links"] = json!({});
            }
            "removed" => claims["vikunja_groups"] = json!([]),
            "unverified" | "linked" => {
                claims["sub"] = json!(code);
                claims["preferred_username"] = json!("local-user");
                claims["email"] = json!("local-user@example.test");
                claims["email_verified"] = json!(code == "linked");
            }
            _ => {}
        }
        let payload = format!(
            "{}.{}",
            B64.encode(br#"{"alg":"EdDSA","kid":"local"}"#),
            B64.encode(serde_json::to_vec(&claims).unwrap())
        );
        format!(
            "{}.{}",
            payload,
            B64.encode(self.signing.sign(payload.as_bytes()).as_ref())
        )
    }
}
type Work<'a, T> = Pin<Box<dyn Future<Output = Result<T, AuthError>> + Send + 'a>>;
impl Host for Provider {
    fn fetch<'a>(
        &'a self,
        provider: &'a str,
        url: &'a Url,
        request: OidcRequest<'a>,
    ) -> Work<'a, Zeroizing<Vec<u8>>> {
        Box::pin(async move {
            assert_eq!(provider, "signin");
            assert_eq!(url.origin().ascii_serialization(), ISS);
            self.calls.fetch_add(1, Ordering::Relaxed);
            let result = match (url.path(), request) {
                ("/.well-known/openid-configuration", OidcRequest::Metadata) => {
                    json!({"issuer":ISS,
                    "authorization_endpoint":format!("{ISS}/authorize"),
                    "end_session_endpoint":format!("{ISS}/end"),
                    "token_endpoint":if self.external{"https://unrelated.example.test/token".to_owned()}else{format!("{ISS}/token")},
                    "jwks_uri":format!("{ISS}/jwks"),"userinfo_endpoint":format!("{ISS}/userinfo"),
                    "id_token_signing_alg_values_supported":["EdDSA"],"token_endpoint_auth_methods_supported":["client_secret_post"]})
                }
                ("/jwks", OidcRequest::Metadata) => {
                    json!({"keys":[{"use":"sig","kty":"OKP","alg":"EdDSA","kid":"local","crv":"Ed25519","x":B64.encode(self.signing.public_key().as_ref())}]})
                }
                (
                    "/token",
                    OidcRequest::Exchange {
                        client,
                        secret,
                        code,
                        redirect,
                        post,
                    },
                ) => {
                    assert!(post && client == "public-client" && secret == "private-string");
                    assert_eq!(redirect, format!("{ORIGIN}/app/auth/openid/signin"));
                    let token = if code == "signature" {
                        Provider::new(false).issue(code)
                    } else {
                        self.issue(code)
                    };
                    json!({"id_token":token,"access_token":code})
                }
                ("/userinfo", OidcRequest::UserInfo("supplement")) => json!({
                    "sub":"subject-01", "picture":format!("{ISS}/img"),
                    "vikunja_groups":[{"oidcID":"group-id","name":"SCIENCE","description":"Example"}],
                    "extra_settings_links":{"Profile":"https://login.example.test/account"}
                }),
                ("/userinfo", OidcRequest::UserInfo(_)) => {
                    json!({"sub":"wrong-subject","name":"Other"})
                }
                _ => return Err(UNAVAILABLE),
            };
            Ok(Zeroizing::new(serde_json::to_vec(&result).unwrap()))
        })
    }
    fn cleanup<'a>(
        &'a self,
        _: &'a mut sqlx::PgConnection,
        _: i64,
        teams: &'a [i64],
    ) -> Work<'a, ()> {
        self.removals.fetch_add(teams.len(), Ordering::Relaxed);
        Box::pin(async { Ok(()) })
    }
}
#[tokio::test]
async fn rejected_discovery_never_exports_client_credentials() {
    let mut cfg = config();
    let mut duplicated = settings();
    duplicated["second"] = duplicated["signin"].clone();
    assert!(
        cfg.set_openid(&duplicated.to_string(), Provider::new(false))
            .is_err()
    );
    let host = Provider::new(true);
    cfg.set_openid(&settings().to_string(), host.clone())
        .unwrap();
    let id = Identity::new(PgPool::connect_lazy_with(PgConnectOptions::new()), cfg);
    id.prepare_openid().await.unwrap();
    assert_eq!(id.openid_health()["status"], "degraded");
    assert_eq!(id.openid_info()["providers"], json!([]));
    assert_eq!(host.calls.load(Ordering::Relaxed), 1)
}
async fn callback(router: &Router, code: &str) -> Reply {
    request(
        router,
        "POST",
        CALLBACK,
        Some(json!({"code":code,"redirect_url":format!("{ORIGIN}/app/auth/openid/signin")})),
        &[],
    )
    .await
}
#[tokio::test]
#[ignore = "uses disposable .81 schema in identity database"]
async fn validated_identity_memberships_totp_and_logout() {
    let f = Fixture::prepare().await;
    let host = Provider::new(false);
    let mut config = config();
    config
        .set_openid(&settings().to_string(), host.clone())
        .unwrap();
    let auth = Identity::new(f.db.clone(), config);
    auth.prepare_openid().await.unwrap();
    assert_eq!(auth.openid_health()["status"], "OK");
    assert_eq!(
        auth.openid_info()["providers"][0]["auth_url"],
        format!("{ISS}/authorize")
    );
    assert!(!auth.openid_info().to_string().contains("private-string"));
    let router = app(&auth);
    request(
        &router,
        "POST",
        CALLBACK,
        Some(json!({"code":"valid","redirect_url":"https://wrong.example.test"})),
        &[],
    )
    .await
    .error(400, 15001);
    assert_eq!(host.calls.load(Ordering::Relaxed), 2);
    for code in [
        "signature",
        "access",
        "expired",
        "different",
        "client",
        "azp",
        "multi",
        "nonce",
        "mismatch",
    ] {
        callback(&router, code).await.error(400, 15001)
    }
    assert_eq!(
        sqlx::query_scalar::<_, i64>("SELECT count(*) FROM users")
            .fetch_one(&f.db)
            .await
            .unwrap(),
        0
    );
    let issued = callback(&router, "valid").await.expect(200);
    issued.check_pair();
    let auth = issued.bearer();
    let user = request(
        &router,
        "GET",
        "/api/v2/user",
        None,
        &[("authorization", &auth)],
    )
    .await
    .expect(200)
    .json;
    assert_eq!(user["auth_provider"], "Fixture");
    assert_eq!(user["username"], "fresh");
    assert_eq!(user["is_admin"], false);
    assert_eq!(user["is_local_user"], false);
    assert!(!user.to_string().contains("javascript:"));
    let id = user["id"].as_i64().unwrap();
    let profile: (i64, bool) =
        sqlx::query_as("SELECT default_project_id,password='' FROM users WHERE id=$1")
            .bind(id)
            .fetch_one(&f.db)
            .await
            .unwrap();
    assert!(profile.0 > 0 && profile.1);
    let teams = || {
        sqlx::query_scalar::<_, i64>("SELECT count(*) FROM team_members WHERE user_id=$1")
            .bind(id)
            .fetch_one(&f.db)
    };
    assert_eq!(teams().await.unwrap(), 1);
    callback(&router, "supplement").await.expect(200);
    assert_eq!(teams().await.unwrap(), 1);
    let links: Value =
        sqlx::query_scalar("SELECT extra_settings_links::jsonb FROM users WHERE id=$1")
            .bind(id)
            .fetch_one(&f.db)
            .await
            .unwrap();
    assert_eq!(links["Profile"], "https://login.example.test/account");
    sqlx::query("INSERT INTO totp(user_id,secret,enabled) VALUES($1,'synthetic',true)")
        .bind(id)
        .execute(&f.db)
        .await
        .unwrap();
    callback(&router, "removed").await.error(412, 1017);
    assert_eq!(teams().await.unwrap(), 1);
    sqlx::query("DELETE FROM totp WHERE user_id=$1")
        .bind(id)
        .execute(&f.db)
        .await
        .unwrap();
    callback(&router, "removed").await.expect(200);
    assert_eq!(teams().await.unwrap(), 0);
    assert_eq!(host.removals.load(Ordering::Relaxed), 1);
    let logout = request(
        &router,
        "POST",
        "/api/v2/logout",
        None,
        &[("authorization", &auth)],
    )
    .await
    .expect(200)
    .json;
    let url = Url::parse(logout["oidc_logout_url"].as_str().unwrap()).unwrap();
    assert_eq!(url.path(), "/end");
    assert!(
        url.query_pairs()
            .any(|(key, value)| key == "id_token_hint" && !value.is_empty())
    );
    let local = f.user("local-user").await;
    for code in ["unverified", "linked"] {
        let credential = callback(&router, code).await.expect(200).bearer();
        let user = request(
            &router,
            "GET",
            "/api/v2/user",
            None,
            &[("authorization", &credential)],
        )
        .await
        .expect(200)
        .json;
        assert_eq!(user["id"] == local, code == "linked");
    }
    sqlx::query("UPDATE users SET status=2 WHERE id=$1")
        .bind(id)
        .execute(&f.db)
        .await
        .unwrap();
    callback(&router, "valid").await.error(412, 1020);
    f.finish().await
}
