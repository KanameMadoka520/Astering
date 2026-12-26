use axum::{
    http::{HeaderMap, HeaderValue, header},
    response::Response,
};
use chrono::Utc;
use jsonwebtoken::{Algorithm, Header, Validation, decode, encode};
use serde::{Deserialize, Serialize};
use serde_json::json;
use sha2::{Digest, Sha256};
use uuid::Uuid;

use crate::{AccountId, Api, AuthError, IdentityConfig, Principal};

pub(super) const REFRESH: &str = "vikunja_refresh_token";

#[derive(Deserialize, Serialize)]
struct Claims {
    r#type: u8,
    id: i64,
    username: String,
    is_admin: bool,
    iat: i64,
    exp: i64,
    sid: String,
    jti: String,
}

pub(super) fn digest(token: &str) -> String {
    hex::encode(Sha256::digest(token.as_bytes()))
}

pub(super) fn random<const BYTES: usize>() -> Result<String, AuthError> {
    let mut bytes = [0u8; BYTES];
    getrandom::fill(&mut bytes).map_err(|_| AuthError::INTERNAL)?;
    Ok(hex::encode(bytes))
}

/// Reject ambiguous security cookies, including cookies split across HTTP/2 headers.
pub(super) fn cookie<'a>(headers: &'a HeaderMap, key: &str) -> Result<Option<&'a str>, AuthError> {
    let mut only = None;
    for header in headers.get_all(header::COOKIE) {
        for entry in header.to_str().map_err(|_| AuthError::REFRESH)?.split(';') {
            if let Some((name, value)) = entry.trim().split_once('=')
                && name == key
                && only.replace(value).is_some()
            {
                return Err(AuthError::REFRESH);
            }
        }
    }
    Ok(only.filter(|token| !token.is_empty()))
}

impl IdentityConfig {
    pub(super) fn secure(&self) -> bool {
        self.public_url.scheme() == "https"
    }

    pub(super) fn claim<T: serde::de::DeserializeOwned>(
        &self,
        headers: &HeaderMap,
    ) -> Result<T, AuthError> {
        let mut auth = headers.get_all(header::AUTHORIZATION).iter();
        let credential = auth
            .next()
            .and_then(|h| h.to_str().ok())
            .and_then(|h| h.split_once(' '))
            .filter(|(scheme, value)| {
                scheme.eq_ignore_ascii_case("Bearer")
                    && value.len() <= 16_384
                    && auth.next().is_none()
            })
            .ok_or(AuthError::TOKEN)?
            .1;
        let mut checks = Validation::new(Algorithm::HS256);
        checks.leeway = 0;
        checks.validate_nbf = true;
        decode::<T>(credential, &self.verification, &checks)
            .map(|t| t.claims)
            .map_err(|_| AuthError::TOKEN)
    }

    pub(super) fn parse_access(&self, headers: &HeaderMap) -> Result<Principal, AuthError> {
        let claims: Claims = self.claim(headers)?;
        if claims.r#type != 1
            || claims.id <= 0
            || Uuid::try_parse(&claims.sid).is_err()
            || claims.sid.len() != 36
            || claims.exp <= Utc::now().timestamp()
            || claims.exp <= claims.iat
        {
            return Err(AuthError::TOKEN);
        }
        Ok(Principal {
            automation: false,
            user_id: AccountId(claims.id),
            sid: claims.sid,
            expires_at: claims.exp,
        })
    }

    fn issue(&self, user: &User, sid: &str) -> Result<String, AuthError> {
        let iat = Utc::now().timestamp();
        let claims = Claims {
            r#type: 1,
            id: user.id,
            username: user.username.clone(),
            is_admin: user.is_admin,
            iat,
            exp: iat + i64::from(self.access_ttl),
            sid: sid.into(),
            jti: Uuid::new_v4().to_string(),
        };
        encode(&Header::new(Algorithm::HS256), &claims, &self.signing)
            .map_err(|_| AuthError::INTERNAL)
    }

    pub(super) fn set_refresh(
        &self,
        response: &mut Response,
        value: &str,
        max_age: u32,
    ) -> Result<(), AuthError> {
        let base = self.public_url.path().trim_end_matches('/');
        let secure = if self.secure() { "; Secure" } else { "" };
        for version in [1, 2] {
            let mut cookie = HeaderValue::try_from(format!(
                "{REFRESH}={value}; Path={base}/api/v{version}/user/token/refresh; Max-Age={max_age}; HttpOnly{secure}; SameSite=Lax"
            )).map_err(|_| AuthError::INTERNAL)?;
            cookie.set_sensitive(true);
            response.headers_mut().append(header::SET_COOKIE, cookie);
        }
        Ok(())
    }
}

#[derive(sqlx::FromRow)]
pub(super) struct User {
    pub id: i64,
    pub username: String,
    pub is_admin: bool,
    pub status: i32,
    pub bot_owner_id: Option<i64>,
}

impl User {
    pub(super) fn active(&self) -> Result<(), AuthError> {
        if self.id <= 0 || self.bot_owner_id.unwrap_or(0) != 0 {
            return Err(AuthError::BOT);
        }
        AuthError::check_status(self.status)
    }
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub(super) enum Delivery {
    Cookie,
    OAuth,
}

impl Api {
    pub(super) fn tokens(
        &self,
        user: &User,
        sid: &str,
        raw: &str,
        long: bool,
        mode: Delivery,
    ) -> Result<Response, AuthError> {
        user.active()?;
        let token = self.config.issue(user, sid)?;
        if mode == Delivery::OAuth {
            return Ok(self.response(
                "TokenResponse",
                json!({"access_token":token,"token_type":"bearer",
                "expires_in":self.config.access_ttl,"refresh_token":raw}),
            ));
        }
        let mut response = self.response("AuthTokenBodyBody", json!({"token":token}));
        self.config
            .set_refresh(&mut response, raw, self.config.ttl(long))?;
        Ok(response)
    }
}
