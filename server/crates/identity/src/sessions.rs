use axum::{
    Json,
    extract::{Path, Query, State, rejection::QueryRejection},
    http::{HeaderMap, HeaderValue, StatusCode},
    response::{IntoResponse, Response},
};
use chrono::{DateTime, NaiveDateTime, Utc};
use serde::{Deserialize, Serialize};
use serde_json::json;
use sqlx::{PgConnection, Postgres, Transaction};
use zeroize::Zeroizing;

use crate::{
    Api, AuthError,
    token::{self, User},
};

#[derive(sqlx::FromRow)]
pub(super) struct Session {
    pub id: String,
    token_hash: String,
    is_long_session: bool,
    last_active: NaiveDateTime,
}

impl Api {
    pub(super) async fn lock_user(
        &self,
        conn: &mut PgConnection,
        id: i64,
    ) -> Result<User, AuthError> {
        sqlx::query_as(
            "SELECT id, username, is_admin, status, bot_owner_id FROM users WHERE id=$1 FOR UPDATE",
        )
        .bind(id)
        .fetch_optional(conn)
        .await?
        .ok_or(AuthError::REFRESH)
    }

    pub(super) async fn lock_session(
        &self,
        conn: &mut PgConnection,
        user: &User,
        sid: &str,
    ) -> Result<Session, AuthError> {
        sqlx::query_as(
            "SELECT id, token_hash, is_long_session, last_active FROM sessions
             WHERE id=$1 AND user_id=$2 FOR UPDATE",
        )
        .bind(sid)
        .bind(user.id)
        .fetch_optional(conn)
        .await?
        .ok_or(AuthError::REFRESH)
    }

    pub(super) fn expired(&self, session: &Session) -> bool {
        let age = Utc::now().naive_utc() - session.last_active;
        age > chrono::Duration::seconds(self.config.ttl(session.is_long_session).into())
    }

    pub(super) async fn rotate(
        &self,
        mut tx: Transaction<'_, Postgres>,
        user: User,
        session: Session,
        mode: token::Delivery,
    ) -> Result<Response, AuthError> {
        let raw = Zeroizing::new(token::random::<128>()?);
        let response = self.tokens(&user, &session.id, &raw, session.is_long_session, mode)?;
        let changed = sqlx::query(
            "UPDATE sessions SET token_hash=$1, last_active=$2
             WHERE id=$3 AND user_id=$4 AND token_hash=$5",
        )
        .bind(token::digest(&raw))
        .bind(Utc::now().naive_utc())
        .bind(&session.id)
        .bind(user.id)
        .bind(&session.token_hash)
        .execute(&mut *tx)
        .await?;
        if changed.rows_affected() != 1 {
            return Err(AuthError::ROTATED);
        }
        tx.commit().await?;
        Ok(response)
    }
}

pub(super) async fn refresh(
    State(api): State<Api>,
    headers: HeaderMap,
) -> Result<Response, AuthError> {
    let raw = token::cookie(&headers, token::REFRESH)?.ok_or(AuthError::NO_REFRESH)?;
    renew(&api, raw, token::Delivery::Cookie).await
}

pub(super) async fn renew(
    api: &Api,
    raw: &str,
    mode: token::Delivery,
) -> Result<Response, AuthError> {
    if raw.is_empty() || raw.len() > 4096 {
        return Err(AuthError::REFRESH);
    }
    let hash = token::digest(raw);
    let mut tx = api.pool.begin().await?;
    // Only the lock order comes from this snapshot. Compare the token again once locked.
    let (sid, uid): (String, i64) =
        sqlx::query_as("SELECT id,user_id FROM sessions WHERE token_hash=$1")
            .bind(&hash)
            .fetch_optional(&mut *tx)
            .await?
            .ok_or(AuthError::REFRESH)?;
    let user = api.lock_user(&mut tx, uid).await?;
    let session = api.lock_session(&mut tx, &user, &sid).await?;
    if session.token_hash != hash {
        return Err(AuthError::ROTATED);
    }
    let unusable = user
        .active()
        .err()
        .or_else(|| api.expired(&session).then_some(AuthError::EXPIRED));
    if let Some(reason) = unusable {
        sqlx::query("DELETE FROM sessions WHERE id=$1 AND user_id=$2 AND token_hash=$3")
            .bind(sid)
            .bind(uid)
            .bind(hash)
            .execute(&mut *tx)
            .await?;
        tx.commit().await?;
        // Never clear cookies on a lost rotation race or an operational error.
        let mut response = reason.into_response();
        if mode == token::Delivery::Cookie {
            api.config.set_refresh(&mut response, "", 0)?;
        }
        return Ok(response);
    }
    api.rotate(tx, user, session, mode).await
}

pub(super) async fn logout(
    State(api): State<Api>,
    headers: HeaderMap,
) -> Result<Response, AuthError> {
    if crate::Identity::is_api_key(&headers) {
        // .81 cleared the caller's local refresh cookie only. A scoped
        // credential has no session ID, and must never revoke a user's
        // browser session or select an identity-provider logout endpoint.
        if api.legacy {
            return Err(AuthError::TOKEN);
        }
        let key = api.api_key(&headers).await?;
        if !key.allows("other", "logout") {
            return Err(AuthError::TOKEN);
        }
        api.record_token_use(&key);
        let mut response = api.response(
            "LogoutBodyBody",
            json!({"message":"Successfully logged out."}),
        );
        api.config.set_refresh(&mut response, "", 0)?;
        return Ok(response);
    }
    let principal = match api.config.parse_access(&headers) {
        Ok(principal) => principal,
        Err(AuthError::TOKEN) => {
            // A share has no SID. The browser may still own an independent
            // account's refresh cookies, so this must not set either cookie.
            api.active_link(&headers).await?;
            return Ok(api.response(
                "LogoutBodyBody",
                json!({"message":"Successfully logged out."}),
            ));
        }
        Err(error) => return Err(error),
    };
    let mut tx = api.pool.begin().await?;
    let owner = api
        .lock_user(&mut tx, principal.user_id.get())
        .await
        .map_err(|e| {
            if e == AuthError::REFRESH {
                AuthError::TOKEN
            } else {
                e
            }
        })?;
    owner.active().map_err(|_| AuthError::TOKEN)?;
    let endpoint = if api.config.openid.is_some() {
        let meta: Option<(String, String)> = sqlx::query_as(
            "SELECT oidc_provider_key,coalesce(oidcid_token,'') FROM sessions
          WHERE id=$1 AND user_id=$2 AND oidc_provider_key<>'' FOR UPDATE",
        )
        .bind(principal.session_id())
        .bind(principal.user_id.get())
        .fetch_optional(&mut *tx)
        .await?;
        meta.and_then(|(key, hint)| api.config.end_session(&key, &hint))
    } else {
        None
    };
    let deleted = sqlx::query("DELETE FROM sessions WHERE id=$1 AND user_id=$2")
        .bind(principal.session_id())
        .bind(principal.user_id.get())
        .execute(&mut *tx)
        .await?;
    if deleted.rows_affected() != 1 {
        return Err(AuthError::TOKEN);
    }
    tx.commit().await?;
    api.record_boundary(principal.user_id.get(), crate::licensing::Boundary::Logout);
    let mut payload = json!({"message":"Successfully logged out."});
    if let Some(url) = endpoint {
        payload["oidc_logout_url"] = url.into()
    }
    let mut response = api.response("LogoutBodyBody", payload);
    api.config.set_refresh(&mut response, "", 0)?;
    Ok(response)
}

pub(super) async fn test(
    State(api): State<Api>,
    headers: HeaderMap,
) -> Result<Response, AuthError> {
    api.test_credential(&headers).await?;
    Ok(api.response("TokenTestBodyBody", json!({"message":"ok"})))
}

pub(super) async fn check(
    State(api): State<Api>,
    headers: HeaderMap,
) -> Result<Response, AuthError> {
    if !api.legacy {
        return test(State(api), headers).await;
    }
    api.test_credential(&headers).await?;
    Ok((StatusCode::IM_A_TEAPOT, Json(json!({"message":"🍵"}))).into_response())
}

#[derive(Deserialize)]
pub(super) struct Page {
    page: Option<u32>,
    per_page: Option<u32>,
}

#[derive(Serialize, sqlx::FromRow)]
struct PublicSession {
    id: String,
    device_info: String,
    ip_address: String,
    last_active: DateTime<Utc>,
    created: DateTime<Utc>,
}

pub(super) async fn list(
    State(api): State<Api>,
    headers: HeaderMap,
    query: Result<Query<Page>, QueryRejection>,
) -> Result<Response, AuthError> {
    let principal = api.authenticate(&headers).await?;
    let page = query.map_err(|_| AuthError::VALIDATION)?.0;
    if !api.legacy && (page.page == Some(0) || page.per_page == Some(0)) {
        return Err(AuthError::VALIDATION);
    }
    let max = api.config.max_items_per_page.max(1);
    let per_page = page.per_page.filter(|p| *p > 0).unwrap_or(max).min(max);
    let page = page.page.unwrap_or(1).max(1);
    let offset = i64::from(page - 1)
        .checked_mul(i64::from(per_page))
        .ok_or(AuthError::VALIDATION)?;
    let mut tx = api.begin_authorized(&principal).await?;
    let sessions: Vec<PublicSession> = sqlx::query_as(
        "SELECT id, COALESCE(device_info,'') AS device_info, COALESCE(ip_address,'') AS ip_address,
            last_active AT TIME ZONE 'UTC' AS last_active, created AT TIME ZONE 'UTC' AS created
         FROM sessions WHERE user_id=$1 ORDER BY sessions.last_active DESC, id DESC LIMIT $2 OFFSET $3"
    )
    .bind(principal.user_id.get())
    .bind(i64::from(per_page))
    .bind(offset)
    .fetch_all(&mut *tx).await?;
    let total: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM sessions WHERE user_id=$1")
        .bind(principal.user_id.get())
        .fetch_one(&mut *tx)
        .await?;
    tx.commit().await?;
    let total_pages = (total + i64::from(per_page) - 1) / i64::from(per_page);
    if api.legacy {
        let mut response = Json(&sessions).into_response();
        let pages = if sessions.is_empty() { 0 } else { total_pages };
        response
            .headers_mut()
            .insert("x-pagination-total-pages", pages.into());
        response
            .headers_mut()
            .insert("x-pagination-result-count", sessions.len().into());
        response.headers_mut().insert(
            "access-control-expose-headers",
            HeaderValue::from_static("x-pagination-total-pages, x-pagination-result-count"),
        );
        return Ok(response);
    }
    Ok(api.response("PaginatedSession",json!({
        "page":page,"per_page":per_page,"total":total,"total_pages":total_pages,"items":sessions,
    })))
}

pub(super) async fn revoke(
    State(api): State<Api>,
    headers: HeaderMap,
    Path(sid): Path<String>,
) -> Result<Response, AuthError> {
    let principal = api.config.parse_access(&headers)?;
    let mut tx = api.pool.begin().await?;
    // Serialize revocations by owner before acquiring the caller and target SIDs.
    api.lock_user(&mut tx, principal.user_id.get()).await?;
    principal.revalidate(&mut tx).await?;
    let owner: i64 = sqlx::query_scalar("SELECT user_id FROM sessions WHERE id=$1")
        .bind(&sid)
        .fetch_optional(&mut *tx)
        .await?
        .ok_or(AuthError::MISSING_SESSION)?;
    if owner != principal.user_id.get() {
        return Err(AuthError::FORBIDDEN);
    }
    let count = sqlx::query("DELETE FROM sessions WHERE id=$1 AND user_id=$2")
        .bind(&sid)
        .bind(owner)
        .execute(&mut *tx)
        .await?;
    if count.rows_affected() != 1 {
        return Err(AuthError::MISSING_SESSION);
    }
    tx.commit().await?;
    Ok(if api.legacy {
        Json(json!({"message":"Successfully deleted."})).into_response()
    } else {
        StatusCode::NO_CONTENT.into_response()
    })
}
