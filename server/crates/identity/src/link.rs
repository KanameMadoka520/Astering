//! .81 link credentials. Only explicit project handlers opt in. A link can
//! never be converted into a human Principal or receive a refresh cookie.
use crate::{Api, AuthError, Identity, local, token};
use astering_partial::object::Object;
use axum::{
    body::Bytes,
    extract::{Path, State},
    http::{HeaderMap, StatusCode},
    response::Response,
};
use chrono::{NaiveDateTime, Utc};
use jsonwebtoken::{Algorithm, Header, encode};
use serde::Deserialize;
use serde_json::json;
use sqlx::PgConnection;
use zeroize::Zeroizing;

const MISSING: AuthError = AuthError::new(
    StatusCode::NOT_FOUND,
    3006,
    "The project share does not exist.",
);
const REQUIRED: AuthError = AuthError::new(
    StatusCode::PRECONDITION_FAILED,
    13001,
    "This link share requires a password for authentication, but none was provided.",
);
const INVALID: AuthError = AuthError::new(
    StatusCode::FORBIDDEN,
    13002,
    "The provided link share password is invalid.",
);
const REVOKED: AuthError = AuthError::new(
    StatusCode::BAD_REQUEST,
    13003,
    "The provided link share token is invalid.",
);

#[derive(Deserialize)]
struct Claims {
    r#type: u8,
    id: i64,
    hash: String,
    project_id: i64,
    iat: i64,
    exp: i64,
}

pub struct Link(Claims);

#[derive(sqlx::FromRow)]
struct Scope {
    project_id: i64,
    permission: i64,
    name: String,
    created: NaiveDateTime,
    updated: NaiveDateTime,
}

impl Link {
    /// Negative actor IDs are a .81 attribution convention, never account IDs.
    pub fn actor_id(&self) -> i64 {
        -self.0.id
    }

    async fn scope(&self, db: &mut PgConnection, lock: bool) -> Result<Scope, AuthError> {
        const SCOPE: &str =
            "SELECT s.project_id,s.permission,COALESCE(s.name,'') AS name,s.created,s.updated
            FROM link_shares s JOIN projects p ON p.id=s.project_id
            WHERE s.id=$1 AND s.hash=$2 AND s.project_id=$3 AND s.permission BETWEEN 0 AND 2";
        let row: Scope = sqlx::query_as(if lock {
            const_str::concat!(SCOPE, " FOR SHARE OF s")
        } else {
            SCOPE
        })
        .bind(self.0.id)
        .bind(&self.0.hash)
        .bind(self.0.project_id)
        .fetch_optional(db)
        .await?
        .ok_or(REVOKED)?;
        if self.0.exp <= Utc::now().timestamp() {
            return Err(AuthError::TOKEN);
        }
        crate::activity::verified(self.actor_id());
        Ok(row)
    }

    /// The caller holds project locks first and the share lock last. Ignore
    /// historical permission and sharer claims; the DB is authoritative.
    pub async fn current(
        &self,
        db: &mut PgConnection,
        write: bool,
    ) -> Result<(i64, i64), AuthError> {
        let row = self.scope(db, write).await?;
        Ok((row.project_id, row.permission))
    }
}

impl Identity {
    pub fn links_enabled(&self) -> bool {
        self.config.link_sharing_enabled
    }

    /// Parse only the signed identity. Call current() within each snapshot and
    /// again after waiting for any writer locks, before using shared resources.
    pub fn parse_link(&self, headers: &HeaderMap) -> Result<Link, AuthError> {
        if !self.links_enabled() {
            return Err(AuthError::TOKEN);
        }
        let token: Claims = self.config.claim(headers)?;
        if token.r#type != 2
            || token.id <= 0
            || token.project_id <= 0
            || token.hash.is_empty()
            || token.hash.len() > 40
            || token.exp <= token.iat
            || token.exp <= Utc::now().timestamp()
        {
            return Err(AuthError::TOKEN);
        }
        Ok(Link(token))
    }

    pub async fn prepare_link(
        &self,
        password: String,
    ) -> Result<(String, Zeroizing<String>), AuthError> {
        let password = Zeroizing::new(password);
        if !self.links_enabled() || password.len() > 72 {
            return Err(AuthError::VALIDATION);
        }
        let hash = token::random::<20>()?;
        let encoded = if password.is_empty() {
            Zeroizing::new(String::new())
        } else {
            self.bcrypt(password).await?
        };
        Ok((hash, encoded))
    }
}

impl Api {
    /// A signed share may invoke session-less actions only while the link
    /// still exists. Do not convert a link into an account or trust its
    /// historical permission.
    pub(super) async fn active_link(&self, headers: &HeaderMap) -> Result<(), AuthError> {
        let link = self.parse_link(headers)?;
        let mut db = self.pool.acquire().await?;
        link.current(&mut db, false).await?;
        Ok(())
    }

    pub(super) async fn test_credential(&self, headers: &HeaderMap) -> Result<(), AuthError> {
        match self.authenticate(headers).await {
            Ok(_) => Ok(()),
            Err(AuthError::TOKEN) if Identity::is_api_key(headers) => {
                let key = self.api_key(headers).await?;
                if key.notification_only() {
                    return Err(AuthError::TOKEN);
                }
                self.record_token_use(&key);
                Ok(())
            }
            Err(AuthError::TOKEN) => self.active_link(headers).await,
            Err(other) => Err(other),
        }
    }

    pub(super) async fn link_user(&self, headers: &HeaderMap) -> Result<Response, AuthError> {
        let link = self.parse_link(headers)?;
        let mut db = self.pool.acquire().await?;
        let row = link.scope(&mut db, false).await?;
        let name = if row.name.is_empty() {
            "Link Share".into()
        } else {
            format!("{} (Link Share)", row.name)
        };
        // Do not load the sharer's profile. This is a virtual guest identity.
        Ok(self.response("UserInfoBody",json!({
            "id":link.actor_id(),"username":format!("link-share-{}",link.0.id),"name":name,
            "created":row.created.and_utc(),"updated":row.updated.and_utc(),
            "settings":{"name":name,"email_reminders_enabled":false,"discoverable_by_name":false,
                        "discoverable_by_email":false,"overdue_tasks_reminders_enabled":false,
                        "overdue_tasks_reminders_time":"","week_start":0,"default_project_id":0,
                        "language":"","timezone":self.config.timezone,
                        "frontend_settings":null,"extra_settings_links":null},
            "deletion_scheduled_at":"0001-01-01T00:00:00Z","is_local_user":false,"auth_provider":"","is_admin":false
        })))
    }
}

#[derive(Default, Deserialize)]
#[serde(default, deny_unknown_fields)]
struct Password {
    #[serde(deserialize_with = "astering_partial::object::empty_if_null")]
    password: String,
    #[serde(rename = "$schema")]
    _schema: Option<String>,
}

#[derive(sqlx::FromRow)]
struct Record {
    id: i64,
    #[sqlx(flatten)]
    scope: Scope,
    shared_by_id: i64,
    sharing_type: i64,
    password: String,
}

async fn find(db: &mut PgConnection, hash: &str, lock: bool) -> Result<Record, AuthError> {
    const LOOKUP: &str = "SELECT s.id,s.project_id,s.permission,COALESCE(s.name,'') AS name,s.created,s.updated,
        s.shared_by_id,s.sharing_type,COALESCE(s.password,'') AS password FROM link_shares s JOIN projects p ON p.id=s.project_id
        WHERE s.hash=$1 AND s.id>0 AND s.permission BETWEEN 0 AND 2";
    sqlx::query_as(if lock {
        const_str::concat!(LOOKUP, " FOR SHARE OF s")
    } else {
        LOOKUP
    })
    .bind(hash)
    .fetch_optional(db)
    .await?
    .ok_or(MISSING)
}

pub(super) async fn exchange(
    State(api): State<Api>,
    Path(hash): Path<String>,
    body: Bytes,
) -> Result<Response, AuthError> {
    if hash.is_empty() || hash.len() > 40 || hash.contains('\0') {
        return Err(MISSING);
    }
    let input = if body.is_empty() {
        Password::default()
    } else {
        serde_json::from_slice::<Object<Password>>(&body)
            .map_err(|err| {
                if !api.legacy && (err.is_syntax() || err.is_eof()) {
                    AuthError::new(StatusCode::BAD_REQUEST, 0, "Invalid request body.")
                } else {
                    AuthError::VALIDATION
                }
            })?
            .0
    };
    let prior = {
        let mut db = api.pool.acquire().await?;
        find(&mut db, &hash, false).await?
    };
    match prior.sharing_type {
        2 if input.password.is_empty() => return Err(REQUIRED),
        2 => {
            if let Err(err) =
                local::check_password(&api, input.password, Some(prior.password.clone())).await
            {
                return Err(if err == AuthError::PASSWORD {
                    INVALID
                } else {
                    err
                });
            }
        }
        0 | 1 if prior.password.is_empty() => (),
        _ => return Err(INVALID),
    }
    // Never hold database resources during bcrypt. Check the same proof again
    // under lock; a deletion or password change wins over authentication.
    let mut tx = api.pool.begin().await?;
    let row = find(&mut tx, &hash, true).await?;
    if row.id != prior.id
        || row.password != prior.password
        || row.sharing_type != prior.sharing_type
        || row.scope.project_id != prior.scope.project_id
    {
        return Err(REVOKED);
    }
    let token = issue(&api, &row, &hash)?;
    tx.commit().await?;
    Ok(api.response("LinkShareToken",json!({"token":token,"id":row.id,"hash":hash,"project_id":row.scope.project_id,
        "permission":row.scope.permission,"name":row.scope.name,"shared_by":null,"password":"","sharing_type":row.sharing_type,
        "created":row.scope.created.and_utc(),"updated":row.scope.updated.and_utc()})))
}

fn issue(api: &Api, row: &Record, hash: &str) -> Result<String, AuthError> {
    let now = Utc::now().timestamp();
    let claims = json!({"type":2,"id":row.id,"hash":hash,"project_id":row.scope.project_id,
        "permission":row.scope.permission,"sharedByID":row.shared_by_id,"iat":now,"exp":now+i64::from(api.config.session_ttl)});
    encode(&Header::new(Algorithm::HS256), &claims, &api.config.signing)
        .map_err(|_| AuthError::INTERNAL)
}

/// .81 renews only an existing, unexpired link identity. A browser account
/// must follow the rotating refresh-cookie flow and never receives this token.
pub(super) async fn renew(
    State(api): State<Api>,
    headers: HeaderMap,
) -> Result<Response, AuthError> {
    match api.authenticate(&headers).await {
        Ok(_) => {
            return Err(AuthError::new(
                StatusCode::BAD_REQUEST,
                0,
                "User tokens cannot be renewed via this endpoint. Use the refresh-token flow instead.",
            ));
        }
        Err(AuthError::TOKEN) => (),
        Err(e) => return Err(e),
    }
    let link = api.parse_link(&headers)?;
    let mut tx = api.pool.begin().await?;
    // Echo's v1 handler reports a missing resource for a removed share.
    // The v2 caller receives the existing explicit revoked-link error.
    if let Err(error) = link.current(&mut tx, true).await {
        return Err(if error == REVOKED && api.legacy {
            MISSING
        } else {
            error
        });
    }
    let row = find(&mut tx, &link.0.hash, false).await?;
    if row.id != link.0.id || row.scope.project_id != link.0.project_id {
        return Err(REVOKED);
    }
    let token = issue(&api, &row, &link.0.hash)?;
    tx.commit().await?;
    Ok(api.response("RenewTokenBodyBody", json!({"token":token})))
}
