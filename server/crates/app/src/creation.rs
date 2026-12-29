//! Optional, short-lived receipts for explicit retries after a lost response.
//! Only the account, request UUID, target row and expiry are stored. The caller
//! must reauthorize and compare the normalized original fields before replay.
use crate::{Problem, Result};
use axum::http::{HeaderMap, StatusCode};
use sqlx::PgConnection;

// Only these two target declarations choose SQL identifiers. Compile the
// three statements once per target, with no interpolation on the request path.
struct Statements {
    reserve: &'static str,
    read: &'static str,
    confirm: &'static str,
}

macro_rules! statements {
    ($table:literal, $column:literal) => {
        Statements {
            reserve: concat!("INSERT INTO ", $table, "(owner_id,request_id)
             VALUES($1,$2::text::uuid) ON CONFLICT(owner_id,request_id) DO NOTHING"),
            read: concat!("SELECT ", $column, " FROM ", $table, "
             WHERE owner_id=$1 AND request_id=$2::text::uuid AND expires_at>statement_timestamp()"),
            confirm: concat!("WITH expired AS (
                SELECT owner_id,request_id FROM ", $table, "
                WHERE expires_at<=statement_timestamp() AND (owner_id,request_id)<>($1,$2::text::uuid)
                ORDER BY expires_at LIMIT 32 FOR UPDATE SKIP LOCKED
             ), removed AS (
                DELETE FROM ", $table, " AS r USING expired AS e
                WHERE r.owner_id=e.owner_id AND r.request_id=e.request_id
             )
             UPDATE ", $table, "
             SET ", $column, "=$3,expires_at=statement_timestamp()+interval '15 minutes'
             WHERE owner_id=$1 AND request_id=$2::text::uuid AND ", $column, " IS NULL"),
        }
    };
}

pub(crate) struct Target {
    sql: Statements,
    invalid: &'static str,
    unavailable: &'static str,
    conflict: &'static str,
}

pub(crate) const NOTE: Target = Target {
    sql: statements!("public.astering_note_creations", "note_id"),
    invalid: "note_creation_invalid_key",
    unavailable: "note_creation_unavailable",
    conflict: "note_creation_conflict",
};
pub(crate) const COMPASS: Target = Target {
    sql: statements!("public.astering_compass_creations", "entry_id"),
    invalid: "compass_creation_invalid_key",
    unavailable: "compass_creation_unavailable",
    conflict: "compass_creation_conflict",
};

pub(crate) struct Receipt {
    target: &'static Target,
    owner: i64,
    key: String,
}

impl Target {
    pub(crate) fn request(
        &'static self,
        owner: i64,
        headers: &HeaderMap,
    ) -> Result<Option<Receipt>> {
        let id = astering_identity::creation_key(headers)
            .map_err(|_| Problem::Request(StatusCode::BAD_REQUEST, 0, self.invalid))?;
        Ok(id.map(|id| Receipt {
            target: self,
            owner,
            key: id.to_string(),
        }))
    }
}

impl Receipt {
    pub(crate) fn conflict(&self) -> Problem {
        Problem::Request(StatusCode::CONFLICT, 0, self.target.conflict)
    }

    /// The caller's transaction owns the slot until it either rolls back or
    /// links the newly inserted record with confirm(). A competing insert
    /// waits in PostgreSQL, including when another process serves the retry.
    pub(crate) async fn claim(&self, db: &mut PgConnection) -> Result<Option<i64>> {
        let acquired = sqlx::query(self.target.sql.reserve)
            .bind(self.owner)
            .bind(&self.key)
            .execute(&mut *db)
            .await
            .map_err(|error| {
                if error.as_database_error().and_then(|e| e.code()).as_deref() == Some("42P01") {
                    Problem::Request(StatusCode::SERVICE_UNAVAILABLE, 0, self.target.unavailable)
                } else {
                    error.into()
                }
            })?;
        if acquired.rows_affected() != 0 {
            return Ok(None);
        }
        // A separate READ COMMITTED statement sees the winning transaction.
        // Deleted rows keep a null reference, blocking a duplicate creation.
        let saved = sqlx::query_scalar::<_, Option<i64>>(self.target.sql.read)
            .bind(self.owner)
            .bind(&self.key)
            .fetch_optional(db)
            .await?
            .flatten()
            .ok_or_else(|| self.conflict())?;
        Ok(Some(saved))
    }

    pub(crate) async fn confirm(&self, db: &mut PgConnection, id: i64) -> Result<()> {
        let attached = sqlx::query(self.target.sql.confirm)
            .bind(self.owner)
            .bind(&self.key)
            .bind(id)
            .execute(db)
            .await?;
        if attached.rows_affected() != 1 {
            return Err(self.conflict());
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use uuid::Uuid;
    #[test]
    fn only_a_single_uuid_v4_can_claim_a_retry() {
        for target in [&NOTE, &COMPASS] {
            let mut headers = HeaderMap::new();
            assert!(target.request(1, &headers).unwrap().is_none());
            let id = Uuid::new_v4().to_string();
            for invalid in [
                "short",
                "00000000-0000-0000-0000-000000000000",
                "00000000-0000-4000-0000-000000000000",
                &format!("{id},{id}"),
            ] {
                headers.insert("idempotency-key", invalid.parse().unwrap());
                assert!(target.request(1, &headers).is_err());
            }
            headers.insert("Idempotency-Key", id.to_uppercase().parse().unwrap());
            assert_eq!(target.request(1, &headers).unwrap().unwrap().key, id);
            headers.append("idempotency-key", id.parse().unwrap());
            assert!(target.request(1, &headers).is_err());
        }
    }
}
