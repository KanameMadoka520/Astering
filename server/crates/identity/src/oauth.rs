//! Native-app authorization. Codes are one-use even on a failed exchange.
//! OAuth accepts only explicit JSON/form token fields, never a browser cookie.
use crate::{
    Api, AuthError, Identity, handshake, local, sessions,
    token::{self, Delivery},
};
use astering_partial::object::{NamedJson, Object};
use axum::{
    Extension,
    body::Bytes,
    extract::{ConnectInfo, State, rejection::JsonRejection},
    http::{HeaderMap, StatusCode, header::CONTENT_TYPE},
    response::Response,
};
use base64::{Engine as _, engine::general_purpose::URL_SAFE_NO_PAD};
use chrono::{NaiveDateTime, Utc};
use serde::Deserialize;
use serde_json::json;
use sha2::{Digest, Sha256};
use std::net::{IpAddr, SocketAddr};
use subtle::ConstantTimeEq;
use url::Url;
use zeroize::Zeroizing;

const fn invalid(code: u32, detail: &'static str) -> AuthError {
    AuthError::new(StatusCode::BAD_REQUEST, code, detail)
}
const CLIENT: AuthError = invalid(17001, "The OAuth client ID is not recognized.");
const REDIRECT: AuthError = invalid(17002, "The redirect URI is not allowed for this client.");
const PKCE: AuthError = invalid(17003, "PKCE (code_challenge with S256 method) is required.");
const INVALID: AuthError = invalid(
    17004,
    "The authorization code is invalid or has already been used.",
);
const EXPIRED: AuthError = invalid(17005, "The authorization code has expired.");
const PROOF: AuthError = invalid(
    17006,
    "The code_verifier does not match the code_challenge.",
);
const GRANT: AuthError = invalid(
    17007,
    "The grant_type is not supported. Use 'authorization_code' or 'refresh_token'.",
);

#[derive(Default, Deserialize)]
#[serde(default)]
pub(super) struct Authorize {
    #[serde(deserialize_with = "handshake::zero")]
    response_type: String,
    #[serde(deserialize_with = "handshake::zero")]
    client_id: String,
    #[serde(deserialize_with = "handshake::zero")]
    redirect_uri: String,
    #[serde(deserialize_with = "handshake::zero")]
    code_challenge: String,
    #[serde(deserialize_with = "handshake::zero")]
    code_challenge_method: String,
    #[serde(deserialize_with = "handshake::zero")]
    state: String,
    #[serde(flatten)]
    extra: handshake::Extra,
}
#[derive(Default, Deserialize)]
#[serde(default)]
struct Exchange {
    #[serde(deserialize_with = "handshake::zero")]
    grant_type: String,
    #[serde(deserialize_with = "handshake::zero")]
    code: String,
    #[serde(deserialize_with = "handshake::zero")]
    client_id: String,
    #[serde(deserialize_with = "handshake::zero")]
    redirect_uri: String,
    #[serde(deserialize_with = "handshake::zero")]
    code_verifier: String,
    #[serde(deserialize_with = "handshake::zero")]
    refresh_token: String,
    #[serde(flatten)]
    extra: handshake::Extra,
}

fn redirect(value: &str) -> bool {
    if value.len() > 4096
        || value.contains(['#', '\\'])
        || value.chars().any(|c| c.is_control() || c.is_whitespace())
    {
        return false;
    }
    let Ok(url) = Url::parse(value) else {
        return false;
    };
    if !url.username().is_empty() || url.password().is_some() {
        return false;
    }
    let scheme = url.scheme();
    if scheme.starts_with("astering-") || scheme.starts_with("vikunja-") {
        return true;
    }
    if scheme != "http" {
        return false;
    }
    // Check the literal host too. URL normalization admits non-standard integer
    // and shortened host names not accepted by .81.
    let Some((_, rest)) = value.split_once("://") else {
        return false;
    };
    let authority = rest.split(['?', '/']).next().unwrap_or_default();
    if authority.contains('@') {
        return false;
    }
    let host = if let Some(stripped) = authority.strip_prefix('[') {
        stripped.split(']').next().unwrap_or_default()
    } else {
        authority.split(':').next().unwrap_or_default()
    };
    host.eq_ignore_ascii_case("localhost")
        || host.parse::<IpAddr>().is_ok_and(|ip| ip.is_loopback())
}

pub(super) async fn authorize(
    State(api): State<Api>,
    headers: HeaderMap,
    input: Result<NamedJson<Authorize>, JsonRejection>,
) -> Result<Response, AuthError> {
    if Identity::is_api_key(&headers) {
        api.api_key(&headers).await?;
        return Err(AuthError::new(
            StatusCode::FORBIDDEN,
            1,
            "API tokens cannot be used to authorize OAuth clients",
        ));
    }
    let actor = match api.config.parse_access(&headers) {
        Ok(actor) => actor,
        Err(AuthError::TOKEN) => {
            api.active_link(&headers).await?;
            return Err(AuthError::new(
                StatusCode::FORBIDDEN,
                1023,
                "This action requires a user account.",
            ));
        }
        Err(error) => return Err(error),
    };
    let fields = handshake::document(input, api.legacy, handshake::BAD_BODY)?;
    handshake::validate(&fields.extra, api.legacy)?;
    if fields.response_type != "code" {
        return Err(invalid(0, "response_type must be 'code'"));
    }
    if !redirect(&fields.redirect_uri) {
        return Err(REDIRECT);
    }
    if fields.client_id.is_empty()
        || fields.client_id.chars().count() > 255
        || fields.client_id.chars().any(char::is_control)
    {
        return Err(CLIENT);
    }
    if fields.code_challenge_method != "S256"
        || fields.code_challenge.len() != 43
        || !URL_SAFE_NO_PAD
            .decode(&fields.code_challenge)
            .is_ok_and(|bytes| bytes.len() == 32)
    {
        return Err(PKCE);
    }
    let code = Zeroizing::new(token::random::<32>()?);
    let mut tx = api.begin_authorized(&actor).await?;
    sqlx::query("INSERT INTO oauth_codes(user_id,code,expires_at,created,client_id,redirect_uri,code_challenge,code_challenge_method)
        VALUES($1,$2,$3::timestamp+INTERVAL '10 minutes',$3,$4,$5,$6,'S256')")
        .bind(actor.user_id.get()).bind(token::digest(&code)).bind(Utc::now().naive_utc())
        .bind(fields.client_id).bind(&fields.redirect_uri).bind(fields.code_challenge)
        .execute(&mut *tx).await?;
    tx.commit().await?;
    Ok(api.response(
        "AuthorizeResponse",
        json!({"code":&*code,"state":fields.state,"redirect_uri":fields.redirect_uri}),
    ))
}

#[derive(sqlx::FromRow)]
struct Grant {
    expires_at: NaiveDateTime,
    client_id: String,
    redirect_uri: String,
    code_challenge: String,
    code_challenge_method: String,
}
impl Grant {
    fn verify(&self, input: &Exchange) -> Result<(), AuthError> {
        if self.expires_at <= Utc::now().naive_utc() {
            return Err(EXPIRED);
        }
        if self.client_id != input.client_id || input.client_id.is_empty() {
            return Err(CLIENT);
        }
        if self.redirect_uri != input.redirect_uri || !redirect(&input.redirect_uri) {
            return Err(REDIRECT);
        }
        let expected = URL_SAFE_NO_PAD.encode(Sha256::digest(input.code_verifier.as_bytes()));
        // Keep the legacy native clients' shorter verifiers readable.
        if self.code_challenge_method != "S256"
            || input.code_verifier.is_empty()
            || input.code_verifier.len() > 128
            || !input
                .code_verifier
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'.' | b'_' | b'~'))
            || !bool::from(expected.as_bytes().ct_eq(self.code_challenge.as_bytes()))
        {
            return Err(PROOF);
        }
        Ok(())
    }
}

fn parse(headers: &HeaderMap, body: &[u8], legacy: bool) -> Result<Exchange, AuthError> {
    let mut types = headers.get_all(CONTENT_TYPE).iter();
    let content = types
        .next()
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.split(';').next())
        .unwrap_or_default()
        .trim();
    if types.next().is_some() {
        return Err(AuthError::VALIDATION);
    }
    if content.eq_ignore_ascii_case("application/x-www-form-urlencoded") {
        if body.contains(&b';')
            || body.iter().enumerate().any(|(i, b)| {
                *b == b'%'
                    && !body
                        .get(i + 1..i + 3)
                        .is_some_and(|s| s.iter().all(u8::is_ascii_hexdigit))
            })
        {
            return Err(invalid(0, "invalid form body"));
        }
        // Keep individual pairs so a repeated credential cannot disappear
        // into a map. All form values are non-null strings.
        let fields = url::form_urlencoded::parse(body)
            .into_owned()
            .map(|(key, value)| (key, serde_json::Value::String(value)));
        let form = Exchange::deserialize(
            serde::de::value::MapDeserializer::<_, serde_json::Error>::new(fields),
        )
        .map_err(|_| invalid(0, "invalid form body"))?;
        if !form.extra.is_empty() {
            return Err(invalid(0, "invalid form body"));
        }
        return Ok(form);
    }
    if !content.eq_ignore_ascii_case("application/json") {
        return Err(AuthError::new(
            StatusCode::UNSUPPORTED_MEDIA_TYPE,
            0,
            "Expected a JSON or form body.",
        ));
    }
    let Object(fields) = serde_json::from_slice::<Object<Exchange>>(body).map_err(|_| {
        if legacy {
            handshake::BAD_BODY
        } else {
            AuthError::VALIDATION
        }
    })?;
    handshake::validate(&fields.extra, legacy)?;
    Ok(fields)
}

pub(super) async fn exchange(
    State(api): State<Api>,
    peer: Option<Extension<ConnectInfo<SocketAddr>>>,
    headers: HeaderMap,
    body: Bytes,
) -> Result<Response, AuthError> {
    let input = parse(&headers, &body, api.legacy)?;
    match input.grant_type.as_str() {
        "authorization_code" => {}
        "refresh_token" => {
            return sessions::renew(&api, &input.refresh_token, Delivery::OAuth).await;
        }
        _ => return Err(GRANT),
    }
    let digest = token::digest(&input.code);
    let mut tx = api.pool.begin().await?;
    // The first read identifies only the user to lock. Grant state is obtained
    // exclusively from DELETE RETURNING, serialized with account revocation.
    let uid: i64 = sqlx::query_scalar("SELECT user_id FROM oauth_codes WHERE code=$1")
        .bind(&digest)
        .fetch_optional(&mut *tx)
        .await?
        .ok_or(INVALID)?;
    let user = api.lock_user(&mut tx, uid).await?;
    let grant: Grant = sqlx::query_as(
        "DELETE FROM oauth_codes WHERE code=$1 AND user_id=$2
        RETURNING expires_at,client_id,redirect_uri,code_challenge,code_challenge_method",
    )
    .bind(digest)
    .bind(uid)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or(INVALID)?;
    if let Err(reason) = grant.verify(&input).and_then(|_| user.active()) {
        tx.commit().await?;
        return Err(reason);
    }
    local::issue(&api, &user, false, peer, &headers, tx, Delivery::OAuth).await
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn native_and_literal_loopbacks_only() {
        for value in [
            "astering-desktop://callback",
            "vikunja-flutter://callback",
            "http://LOCALHOST:4200/cb",
            "http://127.9.8.7/",
            "http://[::1]:444/cb?extra=1",
        ] {
            assert!(redirect(value))
        }
        for value in [
            "astering://callback",
            "https://localhost/cb",
            "http://localhost.example.test",
            "http://localhost@localhost/",
            "http://127.1/",
            "http://example.test/",
            "data:x",
            "http://localhost/#abc",
        ] {
            assert!(!redirect(value))
        }
    }
    #[test]
    fn exchange_requires_named_json_fields() {
        let mut h = HeaderMap::new();
        h.insert(CONTENT_TYPE, "application/json".parse().unwrap());
        assert!(parse(&h, br#"["refresh_token","","","","","xyz"]"#, false).is_err());
        assert!(parse(&h, br#"[]"#, false).is_err());
        assert_eq!(
            parse(
                &h,
                br#"{"grant_type":"refresh_token","refresh_token":"xyz"}"#,
                false
            )
            .unwrap()
            .refresh_token,
            "xyz"
        );
    }

    #[test]
    fn form_does_not_absorb_duplicate_or_invalid_fields() {
        let mut h = HeaderMap::new();
        h.insert(
            CONTENT_TYPE,
            "application/x-www-form-urlencoded; charset=UTF-8"
                .parse()
                .unwrap(),
        );
        assert_eq!(
            parse(&h, b"grant_type=refresh_token&refresh_token=xyz", false)
                .unwrap()
                .refresh_token,
            "xyz"
        );
        assert!(parse(&h, b"code=1&code=2", false).is_err());
        assert!(parse(&h, b"code=%2", false).is_err());
    }
}
