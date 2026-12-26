//! CalDAV app passwords use .81 kind-4 bcrypt records. They never authorize
//! an ordinary API request. Other token kinds and other users are invisible.
use crate::{Api, AuthError, token};
use axum::{
    Json,
    extract::{Path, Query, State, rejection::QueryRejection},
    http::{HeaderMap, StatusCode},
    response::{IntoResponse, Response},
};
use chrono::{DateTime, Utc};
use serde::Deserialize;
use serde_json::json;
use zeroize::Zeroizing;

mod basic;
pub(super) use basic::Cache;
pub use basic::CalendarUser;

#[derive(Deserialize)]
pub(super) struct Page {
    page: Option<u32>,
    per_page: Option<u32>,
}
pub(super) async fn list(
    State(api): State<Api>,
    headers: HeaderMap,
    query: Result<Query<Page>, QueryRejection>,
) -> Result<Response, AuthError> {
    let principal = api.authenticate(&headers).await?;
    let Page { page, per_page } = query.map_err(|_| AuthError::VALIDATION)?.0;
    let (page, limit, offset) = if api.legacy {
        (1, None, 0)
    } else {
        if page == Some(0) || per_page == Some(0) {
            return Err(AuthError::VALIDATION);
        }
        let maximum = api.config.max_items_per_page.max(1);
        let limit = i64::from(per_page.unwrap_or(maximum).min(maximum));
        let page = page.unwrap_or(1);
        let offset = i64::from(page - 1)
            .checked_mul(limit)
            .ok_or(AuthError::VALIDATION)?;
        (page, Some(limit), offset)
    };
    let mut tx = api.begin_authorized(&principal).await?;
    let (total,items):(i64,sqlx::types::Json<serde_json::Value>)=sqlx::query_as(
        "WITH mine AS (SELECT id,created FROM user_tokens WHERE kind=4 AND user_id=$1)
        SELECT (SELECT count(*) FROM mine),
           COALESCE(jsonb_agg(jsonb_build_object('id',id,'token','','created',created AT TIME ZONE 'UTC')
           ORDER BY id),'[]'::jsonb) FROM (SELECT * FROM mine ORDER BY id LIMIT $2 OFFSET $3) visible")
        .bind(principal.user_id.get()).bind(limit).bind(offset).fetch_one(&mut *tx).await?;
    tx.commit().await?;
    if let Some(size) = limit {
        Ok(api.response(
            "PaginatedToken",
            json!({"page":page,"per_page":size,"total":total,"items":items.0,
            "total_pages":total/size+i64::from(total%size>0)}),
        ))
    } else {
        Ok(Json(items.0).into_response())
    }
}
pub(super) async fn create(
    State(api): State<Api>,
    headers: HeaderMap,
) -> Result<Response, AuthError> {
    let principal = api.authenticate(&headers).await?;
    let token = Zeroizing::new(token::random::<32>()?);
    let hash = api.bcrypt(token.clone()).await?;
    let mut tx = api.begin_authorized(&principal).await?;
    let (id,created):(i64,DateTime<Utc>)=sqlx::query_as("INSERT INTO user_tokens(user_id,token,kind,created)
        VALUES($1,$2,4,clock_timestamp() AT TIME ZONE 'UTC') RETURNING id,created AT TIME ZONE 'UTC'")
        .bind(principal.user_id.get()).bind(&*hash).fetch_one(&mut *tx).await?;
    tx.commit().await?;
    let mut response = api.response("Token", json!({"id":id,"created":created,"token":&*token}));
    *response.status_mut() = StatusCode::CREATED;
    Ok(response)
}
pub(super) async fn remove(
    State(api): State<Api>,
    headers: HeaderMap,
    Path(id): Path<i64>,
) -> Result<Response, AuthError> {
    let principal = api.authenticate(&headers).await?;
    let mut tx = api.begin_authorized(&principal).await?;
    sqlx::query("DELETE FROM user_tokens WHERE user_id=$1 AND id=$2 AND kind=4")
        .bind(principal.user_id.get())
        .bind(id)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    if api.legacy {
        Ok(api.action("The token was deleted successfully."))
    } else {
        Ok(StatusCode::NO_CONTENT.into_response())
    }
}
