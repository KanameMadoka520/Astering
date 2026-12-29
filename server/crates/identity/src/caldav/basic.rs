//! Cache only the cost of verifying a password, never authority. Every use
//! must still match the active owner, the precise bcrypt row and TOTP policy.
use crate::{Api, ApiKey, AuthError, Identity, local, token};
use axum::{
    http::{HeaderMap, HeaderValue, StatusCode, header::AUTHORIZATION},
    response::{IntoResponse, Response},
};
use base64::{Engine as _, engine::general_purpose::STANDARD};
use ring::hmac;
use sqlx::PgConnection;
use std::{
    collections::VecDeque,
    net::IpAddr,
    sync::Mutex,
    time::{Duration, Instant},
};
use zeroize::Zeroizing;

#[derive(Clone)]
enum Proof {
    Local(String),
    Token(i64, String),
}
struct Hit {
    key: hmac::Tag,
    id: i64,
    proof: Proof,
    until: Instant,
}
pub(crate) struct Cache {
    key: hmac::Key,
    entries: Mutex<VecDeque<Hit>>,
}
impl Cache {
    pub(crate) fn new() -> Result<Self, AuthError> {
        let key = hmac::Key::generate(hmac::HMAC_SHA256, &ring::rand::SystemRandom::new())
            .map_err(|_| AuthError::INTERNAL)?;
        Ok(Self {
            key,
            entries: Mutex::default(),
        })
    }
    fn find(&self, key: &hmac::Tag) -> Option<(i64, Proof)> {
        let now = Instant::now();
        self.entries
            .lock()
            .ok()?
            .iter()
            .find(|e| e.until > now && e.key.as_ref() == key.as_ref())
            .map(|e| (e.id, e.proof.clone()))
    }
    fn record(&self, key: hmac::Tag, id: i64, proof: Proof) {
        if let Ok(mut rows) = self.entries.lock() {
            let now = Instant::now();
            rows.retain(|e| e.until > now && e.key.as_ref() != key.as_ref());
            rows.push_front(Hit {
                key,
                id,
                proof,
                until: now + Duration::from_secs(120),
            });
            rows.truncate(256);
        }
    }
}

enum Credential {
    Password(Proof),
    Key(ApiKey),
}
pub struct CalendarUser {
    id: i64,
    username: String,
    credential: Credential,
}
impl CalendarUser {
    /// Only a local password has the account directory scope. A calendar
    /// credential or scoped token can still submit literal @handles.
    pub fn allows_mentions(&self) -> bool {
        matches!(&self.credential, Credential::Password(Proof::Local(_)))
    }

    pub fn id(&self) -> i64 {
        self.id
    }
    pub fn username(&self) -> &str {
        &self.username
    }

    pub async fn revalidate(&self, db: &mut PgConnection, write: bool) -> Result<(), AuthError> {
        const USER: &str = "SELECT coalesce(u.password,''),
            coalesce(u.issuer='local',false) AND NOT EXISTS(SELECT FROM totp WHERE user_id=u.id AND enabled)
            FROM users u WHERE u.id=$1 AND u.username=$2 AND u.status=0 AND COALESCE(u.bot_owner_id,0)=0";
        let row: Option<(String, bool)> = sqlx::query_as(if write {
            const_str::concat!(USER, " FOR SHARE OF u")
        } else {
            USER
        })
        .bind(self.id)
        .bind(&self.username)
        .fetch_optional(&mut *db)
        .await?;
        let (hash, local) = row.ok_or(AuthError::TOKEN)?;
        let valid = match &self.credential {
            Credential::Key(key) => return key.revalidate(db, write).await,
            Credential::Password(Proof::Local(current)) => {
                local && !hash.is_empty() && token::digest(&hash) == *current
            }
            Credential::Password(Proof::Token(id, current)) => {
                const TOKEN: &str = "SELECT token FROM user_tokens
                    WHERE id=$1 AND user_id=$2 AND kind=4";
                let hash: Option<String> = sqlx::query_scalar(if write {
                    const_str::concat!(TOKEN, " FOR SHARE")
                } else {
                    TOKEN
                })
                .bind(id)
                .bind(self.id)
                .fetch_optional(db)
                .await?;
                hash.is_some_and(|h| token::digest(&h) == *current)
            }
        };
        valid.then_some(()).ok_or(AuthError::TOKEN)
    }
}

fn read(headers: &HeaderMap) -> Result<Zeroizing<Vec<u8>>, AuthError> {
    let mut headers = headers.get_all(AUTHORIZATION).iter();
    let (scheme, content) = headers
        .next()
        .and_then(|h| h.to_str().ok())
        .and_then(|h| h.split_once(' '))
        .ok_or(AuthError::TOKEN)?;
    if headers.next().is_some() || !scheme.eq_ignore_ascii_case("Basic") || content.len() > 2048 {
        return Err(AuthError::TOKEN);
    }
    STANDARD
        .decode(content)
        .map(Zeroizing::new)
        .map_err(|_| AuthError::TOKEN)
}

impl Identity {
    pub fn calendar_enabled(&self) -> bool {
        self.config.caldav_enabled
    }

    /// Never return a JWT or an interactive SID for a DAV challenge.
    pub async fn calendar_user(
        &self,
        headers: &HeaderMap,
        source: IpAddr,
    ) -> Result<CalendarUser, Response> {
        let denied = || StatusCode::UNAUTHORIZED.into_response();
        if !self.calendar_enabled() {
            return Err(denied());
        }
        let bytes = read(headers).map_err(|_| denied())?;
        if !bytes.contains(&b':') {
            return Err(denied());
        }
        let charge = self
            .admit(crate::throttle::Kind::Basic, source)
            .await
            .map_err(IntoResponse::into_response)?;
        let result = self.authenticate_calendar(&bytes).await;
        if !matches!(&result,Err(error) if error.status==StatusCode::UNAUTHORIZED) {
            charge.refund().await.map_err(IntoResponse::into_response)?;
        }
        result.map_err(|e| e.status.into_response())
    }
    async fn authenticate_calendar(&self, bytes: &[u8]) -> Result<CalendarUser, AuthError> {
        if !self.calendar_enabled() {
            return Err(AuthError::TOKEN);
        }
        let (name, value) = std::str::from_utf8(bytes)
            .ok()
            .and_then(|s| s.split_once(':'))
            .ok_or(AuthError::TOKEN)?;
        if name.is_empty()
            || name.len() > 512
            || value.is_empty()
            || name.contains(char::is_control)
        {
            return Err(AuthError::TOKEN);
        }
        let cache = &self.config.calendar;
        let (id, credential) = if value.starts_with("tk_") {
            let mut auth = HeaderMap::new();
            let mut bearer =
                HeaderValue::try_from(format!("Bearer {value}")).map_err(|_| AuthError::TOKEN)?;
            bearer.set_sensitive(true);
            auth.insert(AUTHORIZATION, bearer);
            let key = self.api_key(&auth).await?;
            if !key.allows("caldav", "access") {
                return Err(AuthError::TOKEN);
            }
            (key.owner(), Credential::Key(key))
        } else {
            let tag = hmac::sign(&cache.key, bytes);
            let (id, proof) = if let Some(row) = cache.find(&tag) {
                row
            } else {
                let row = tokio::time::timeout(
                    Duration::from_secs(10),
                    self.verify_calendar(name, value),
                )
                .await
                .map_err(|_| AuthError::RATE)??;
                cache.record(tag, row.0, row.1.clone());
                row
            };
            (id, Credential::Password(proof))
        };
        let actor = CalendarUser {
            id,
            username: name.to_owned(),
            credential,
        };
        let mut db = self.pool.acquire().await?;
        actor.revalidate(&mut db, false).await?;
        Ok(actor)
    }
    async fn verify_calendar(&self, name: &str, value: &str) -> Result<(i64, Proof), AuthError> {
        let user: Option<(i64, Option<String>)> = sqlx::query_as(
            "SELECT id,
            CASE WHEN issuer='local' AND $2 THEN NULLIF(password,'') END
            FROM users WHERE username=$1 AND status=0 AND COALESCE(bot_owner_id,0)=0",
        )
        .bind(name)
        .bind(self.config.local_enabled)
        .fetch_optional(&self.pool)
        .await?;
        let api = Api {
            identity: self.clone(),
            legacy: false,
        };
        // .81 app passwords are 64 ASCII characters. Iterate in small pages
        // with no pool connection held during bcrypt work. Ordinary local
        // passwords skip the scan unless they have the exact token length.
        if let Some((id, _)) = user
            && value.len() == 64
        {
            let mut after = 0_i64;
            loop {
                let page: Vec<(i64, String)> = sqlx::query_as(
                    "SELECT id,token FROM user_tokens
                    WHERE kind=4 AND user_id=$1 AND id>$2 ORDER BY id LIMIT 8",
                )
                .bind(id)
                .bind(after)
                .fetch_all(&self.pool)
                .await?;
                let more = page.len() == 8;
                for (tid, hash) in page {
                    after = tid;
                    let stamp = token::digest(&hash);
                    match local::check_password(&api, value.to_owned(), Some(hash)).await {
                        Ok(()) => return Ok((id, Proof::Token(tid, stamp))),
                        Err(AuthError::PASSWORD) => (),
                        Err(error) => return Err(error),
                    }
                }
                if !more {
                    break;
                }
            }
        }
        let (id, hash) = user.unwrap_or_default();
        let fingerprint = hash.as_deref().map(token::digest);
        local::check_password(&api, value.to_owned(), hash)
            .await
            .map_err(|e| {
                if e == AuthError::PASSWORD {
                    AuthError::TOKEN
                } else {
                    e
                }
            })?;
        Ok((id, Proof::Local(fingerprint.ok_or(AuthError::TOKEN)?)))
    }
}
