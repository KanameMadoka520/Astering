//! .81 bearer credentials. These are never a browser Principal. The resource
//! extractor separately checks route, method, expansion scopes and object ACL.
use crate::{AuthError, Identity, Principal, audit::Boundary, token};
use axum::http::{HeaderMap, header};
use ring::pbkdf2;
use sqlx::{PgConnection, types::Json};
use std::{collections::BTreeMap, num::NonZeroU32};
use zeroize::Zeroizing;

pub type Permissions = BTreeMap<String, Vec<String>>;

#[derive(sqlx::FromRow)]
pub struct ApiKey {
    id: i64,
    owner_id: i64,
    bot_owner_id: i64,
    title: String,
    digest: String,
    expires_at: chrono::NaiveDateTime,
    permissions: Json<Permissions>,
}

const ACTIVE:&str=" FROM api_tokens t JOIN users u ON u.id=t.owner_id
    WHERE t.token_sha256=$1 AND t.expires_at>(clock_timestamp() AT TIME ZONE 'UTC')
    AND u.status=0 AND (COALESCE(u.bot_owner_id,0)=0 OR EXISTS(
        SELECT FROM users parent WHERE parent.id=u.bot_owner_id AND parent.status=0 AND COALESCE(parent.bot_owner_id,0)=0
    ))";

impl ApiKey {
    pub fn owner(&self) -> i64 {
        self.owner_id
    }

    /// Only for the .81 ownership rule when creating a brand-new project.
    /// This ID never grants access to the owner's other resources.
    pub fn bot_owner_id(&self) -> Option<i64> {
        (self.bot_owner_id > 0).then_some(self.bot_owner_id)
    }

    pub fn expires_at(&self) -> chrono::DateTime<chrono::Utc> {
        self.expires_at.and_utc()
    }

    pub fn allows(&self, group: &str, permission: &str) -> bool {
        self.permissions.iter().any(|(stored, actions)| {
            stored.replace('-', "_") == group && actions.iter().any(|s| s == permission)
        })
    }

    pub fn notification_only(&self) -> bool {
        self.title.starts_with("Astering Android notifications [")
            && self.permissions.len() == 1
            && self
                .permissions
                .get("client")
                .is_some_and(|p| p.as_slice() == ["notifications_snapshot"])
    }

    /// A token's grant snapshot is immutable for a request. Revocation,
    /// expiry, ownership or permission changes always force a fresh request.
    pub async fn revalidate(&self, db: &mut PgConnection, write: bool) -> Result<(), AuthError> {
        if write {
            sqlx::query("SELECT id FROM users WHERE id=$1 OR id=(SELECT bot_owner_id FROM users WHERE id=$1)
                    ORDER BY id FOR SHARE").bind(self.owner_id).execute(&mut *db).await?;
        }
        const CHECK: &str = const_str::concat!(
            "SELECT t.id", ACTIVE, " AND t.id=$2 AND t.owner_id=$3 AND t.title=$4
            AND t.permissions::jsonb=$5::jsonb AND t.expires_at=$6 AND COALESCE(u.bot_owner_id,0)=$7");
        let now = sqlx::query_scalar::<_, i64>(if write {
            const_str::concat!(CHECK, " FOR SHARE OF t")
        } else {
            CHECK
        })
        .bind(&self.digest)
        .bind(self.id)
        .bind(self.owner_id)
        .bind(&self.title)
        .bind(&self.permissions)
        .bind(self.expires_at)
        .bind(self.bot_owner_id)
        .fetch_optional(db)
        .await?;
        if now.is_some() {
            Ok(())
        } else {
            Err(AuthError::TOKEN)
        }
    }
}

fn bearer(headers: &HeaderMap) -> Option<&str> {
    let mut values = headers.get_all(header::AUTHORIZATION).iter();
    let value = values.next()?.to_str().ok()?.strip_prefix("Bearer ")?;
    (values.next().is_none()
        && value.starts_with("tk_")
        && (11..=256).contains(&value.len())
        && value.bytes().all(|c| c.is_ascii_graphic()))
    .then_some(value)
}

#[derive(sqlx::FromRow)]
struct Legacy {
    id: i64,
    salt: String,
    hash: String,
}

impl Identity {
    /// Only call after committing an issuance, including device rotation.
    pub fn record_token_issued(&self, actor: &Principal, token: i64, owner: i64) {
        self.record_boundary(actor.user_id.get(), Boundary::Issued { token, owner });
    }

    /// Only call after a successful, committed deletion of this key.
    pub fn record_token_revoked(&self, actor: &Principal, token: i64) {
        self.record_boundary(actor.user_id.get(), Boundary::Revoked(token));
    }

    /// The caller checks the route grant. The .81 event certifies a
    /// request's credential, not success of the requested operation.
    pub fn record_token_use(&self, key: &ApiKey) {
        self.record_boundary(key.owner_id, Boundary::Used(key.id));
    }

    pub fn is_api_key(headers: &HeaderMap) -> bool {
        bearer(headers).is_some()
    }

    /// Optional per-user traffic accounting. Check the active principal
    /// independently of any endpoint authorization. Do not trigger a slow or
    /// mutating legacy-key upgrade on requests which never needed a key.
    pub async fn rate_actor(&self, headers: &HeaderMap) -> Option<i64> {
        if let Some(value) = bearer(headers) {
            return sqlx::query_scalar(const_str::concat!("SELECT t.owner_id", ACTIVE))
                .bind(token::digest(value))
                .fetch_optional(&self.pool)
                .await
                .ok()
                .flatten();
        }
        if let Ok(actor) = self.authenticate(headers).await {
            return Some(actor.user_id.get());
        }
        let link = self.parse_link(headers).ok()?;
        let mut db = self.pool.acquire().await.ok()?;
        link.current(&mut db, false).await.ok()?;
        Some(link.actor_id())
    }

    /// As in .81, return cleartext once to the authenticated creator and
    /// retain only the digest in persistent storage.
    pub fn new_api_key(&self) -> Result<(Zeroizing<String>, String), AuthError> {
        let value = Zeroizing::new(format!("tk_{}", token::random::<20>()?));
        let digest = token::digest(&value);
        Ok((value, digest))
    }

    pub async fn api_key(&self, headers: &HeaderMap) -> Result<ApiKey, AuthError> {
        let value = bearer(headers).ok_or(AuthError::TOKEN)?;
        let digest = token::digest(value);
        const LOOKUP: &str = const_str::concat!(
            "SELECT t.id,t.owner_id,COALESCE(u.bot_owner_id,0) AS bot_owner_id,t.title,t.expires_at,t.token_sha256 AS digest,t.permissions",
            ACTIVE
        );
        if let Some(key) = sqlx::query_as::<_, ApiKey>(LOOKUP)
            .bind(&digest)
            .fetch_optional(&self.pool)
            .await?
        {
            crate::activity::verified(key.owner_id);
            return Ok(key);
        }
        self.upgrade_legacy_key(value, &digest).await?;
        let key: ApiKey = sqlx::query_as(LOOKUP)
            .bind(&digest)
            .fetch_optional(&self.pool)
            .await?
            .ok_or(AuthError::TOKEN)?;
        crate::activity::verified(key.owner_id);
        Ok(key)
    }

    async fn upgrade_legacy_key(&self, value: &str, digest: &str) -> Result<(), AuthError> {
        let candidates=sqlx::query_as::<_,Legacy>("SELECT id,token_salt AS salt,token_hash AS hash
            FROM api_tokens WHERE token_last_eight=$1 AND token_sha256 IS NULL AND token_salt IS NOT NULL
            AND token_hash IS NOT NULL AND expires_at>(clock_timestamp() AT TIME ZONE 'UTC') LIMIT 33")
            .bind(&value[value.len()-8..]).fetch_all(&self.pool).await?;
        if candidates.is_empty() || candidates.len() > 32 {
            return Err(AuthError::TOKEN);
        }
        let permit = self
            .bcrypt_slots
            .clone()
            .try_acquire_owned()
            .map_err(|_| AuthError::RATE)?;
        let clear = Zeroizing::new(value.to_owned());
        let matched = tokio::task::spawn_blocking(move || {
            let _slot = permit;
            candidates.into_iter().find(|row| {
                let Ok(expected) = hex::decode(&row.hash) else {
                    return false;
                };
                expected.len() == 50
                    && pbkdf2::verify(
                        pbkdf2::PBKDF2_HMAC_SHA256,
                        NonZeroU32::new(10_000).unwrap(),
                        row.salt.as_bytes(),
                        clear.as_bytes(),
                        &expected,
                    )
                    .is_ok()
            })
        })
        .await
        .map_err(|_| AuthError::INTERNAL)?
        .ok_or(AuthError::TOKEN)?;
        // Compare-and-set before re-reading the active credential. Never
        // resurrect a record concurrently deleted or reissued by its owner.
        sqlx::query(
            "UPDATE api_tokens SET token_sha256=$2 WHERE id=$1 AND token_sha256 IS NULL
            AND token_salt=$3 AND token_hash=$4",
        )
        .bind(matched.id)
        .bind(digest)
        .bind(matched.salt)
        .bind(matched.hash)
        .execute(&self.pool)
        .await?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn ambiguous_and_invalid_headers_are_rejected() {
        let mut h = HeaderMap::new();
        for token in ["Bearer tk_", "Bearer tk_123456 78", "tk_12345678"] {
            h.insert(header::AUTHORIZATION, token.parse().unwrap());
            assert!(bearer(&h).is_none());
        }
        h.insert(header::AUTHORIZATION, "Bearer tk_12345678".parse().unwrap());
        assert!(bearer(&h).is_some());
        h.append(header::AUTHORIZATION, "Bearer tk_12345678".parse().unwrap());
        assert!(bearer(&h).is_none());
    }
}
