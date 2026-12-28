//! Optional confirmation for an explicit retry of a lost creation response.
//! The database arbitrates competing web workers within the note transaction.
use super::{Edit, META, Note, Problem, Result, StatusCode, insert};
use axum::{
    extract::FromRequestParts,
    http::{HeaderMap, request::Parts},
};
use sqlx::PgConnection;
use uuid::{Uuid, Variant, Version};

const CONFLICT: Problem = Problem::Request(StatusCode::CONFLICT, 0, "note_creation_conflict");
const BAD_KEY: Problem = Problem::Request(StatusCode::BAD_REQUEST, 0, "note_creation_invalid_key");

pub(super) struct RequestKey(pub Option<String>);

fn parse(headers: &HeaderMap) -> Result<Option<String>> {
    let mut keys = headers.get_all("idempotency-key").iter();
    let Some(value) = keys.next() else {
        return Ok(None);
    };
    if keys.next().is_some() || value.len() != 36 {
        return Err(BAD_KEY);
    }
    let id = Uuid::try_parse_ascii(value.as_bytes()).map_err(|_| BAD_KEY)?;
    if id.get_variant() != Variant::RFC4122 || id.get_version() != Some(Version::Random) {
        return Err(BAD_KEY);
    }
    Ok(Some(id.to_string()))
}

impl<S: Send + Sync> FromRequestParts<S> for RequestKey {
    type Rejection = Problem;
    async fn from_request_parts(parts: &mut Parts, _: &S) -> Result<Self> {
        parse(&parts.headers).map(Self)
    }
}

pub(super) async fn once(
    db: &mut PgConnection,
    owner: i64,
    key: &str,
    mut edit: Edit,
) -> Result<Note> {
    edit.normalize()?;
    // Never silently downgrade a keyed request on a database missing 0009.
    let acquired = sqlx::query(
        "INSERT INTO public.astering_note_creations(owner_id,request_id)
         VALUES($1,$2::text::uuid) ON CONFLICT(owner_id,request_id) DO NOTHING",
    )
    .bind(owner)
    .bind(key)
    .execute(&mut *db)
    .await
    .map_err(|error| {
        if error.as_database_error().and_then(|e| e.code()).as_deref() == Some("42P01") {
            Problem::Request(
                StatusCode::SERVICE_UNAVAILABLE,
                0,
                "note_creation_unavailable",
            )
        } else {
            error.into()
        }
    })?;
    if acquired.rows_affected() == 0 {
        // A separate READ COMMITTED statement sees the winning transaction.
        // Never synthesize a lost reply from notes matched by title alone.
        let current = sqlx::query_as::<_, Note>(&format!(
            "SELECT {META},content FROM public.aster_notes
             WHERE owner_id=$1 AND revision=1 AND id=(
               SELECT note_id FROM public.astering_note_creations
               WHERE owner_id=$1 AND request_id=$2::text::uuid AND expires_at>statement_timestamp())"
        ))
        .bind(owner)
        .bind(key)
        .fetch_optional(db)
        .await?
        .ok_or(CONFLICT)?;
        if current.title != edit.title
            || current.pinned != edit.pinned
            || current.content != edit.content
        {
            return Err(CONFLICT);
        }
        return Ok(current);
    }

    let note = insert(db, owner, edit).await?;
    // A bounded sweep avoids both a scheduled job and an unbounded DELETE.
    let attached = sqlx::query(
        "WITH expired AS (
            SELECT owner_id,request_id FROM public.astering_note_creations
            WHERE expires_at<=statement_timestamp() AND (owner_id,request_id)<>($1,$2::text::uuid)
            ORDER BY expires_at LIMIT 32 FOR UPDATE SKIP LOCKED
         ), removed AS (
            DELETE FROM public.astering_note_creations AS r USING expired AS e
            WHERE r.owner_id=e.owner_id AND r.request_id=e.request_id
         )
         UPDATE public.astering_note_creations
         SET note_id=$3,expires_at=statement_timestamp()+interval '15 minutes'
         WHERE owner_id=$1 AND request_id=$2::text::uuid AND note_id IS NULL",
    )
    .bind(owner)
    .bind(key)
    .bind(note.id)
    .execute(db)
    .await?;
    if attached.rows_affected() != 1 {
        return Err(CONFLICT);
    }
    Ok(note)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_a_single_uuid_v4_can_claim_a_retry() {
        let mut headers = HeaderMap::new();
        assert_eq!(parse(&headers).unwrap(), None);
        let id = Uuid::new_v4().to_string();
        for invalid in [
            "short",
            "00000000-0000-0000-0000-000000000000",
            "00000000-0000-4000-0000-000000000000",
            &format!("{id},{id}"),
        ] {
            headers.insert("idempotency-key", invalid.parse().unwrap());
            assert!(parse(&headers).is_err());
        }
        headers.insert("Idempotency-Key", id.to_uppercase().parse().unwrap());
        assert_eq!(parse(&headers).unwrap().as_deref(), Some(id.as_str()));
        headers.append("idempotency-key", id.parse().unwrap());
        assert!(parse(&headers).is_err());
    }
}
