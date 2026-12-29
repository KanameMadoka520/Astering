//! Bind one browser intent to the ordered IDs it inserted. No title, body,
//! model input, share token or serialized task is kept in the ledger.
//! Call only after Application::write has revalidated the principal & project.
use super::*;
use crate::{access::Access, query::Page};
use axum::http::HeaderMap;
use sha2::{Digest, Sha256};
use std::collections::BTreeMap;

fn conflict() -> Problem {
    Problem::Request(StatusCode::CONFLICT, 0, "task_creation_conflict")
}

pub(super) struct Ticket {
    actor: i64,
    request: String,
    project: ProjectId,
}
pub(super) enum Admission {
    Create(Option<Ticket>),
    Replay(Vec<Value>),
}

fn digest(value: &impl serde::Serialize) -> Result<Vec<u8>> {
    let mut hash = Sha256::new();
    serde_json::to_writer(&mut hash, value).map_err(|_| Problem::invalid())?;
    Ok(hash.finalize().to_vec())
}

pub(super) async fn admit(
    db: &mut PgConnection,
    actor: &dyn Subject,
    project: ProjectId,
    headers: &HeaderMap,
    payload: &[Value],
    bulk: bool,
) -> Result<Admission> {
    let Some(key) = astering_identity::creation_key(headers)
        .map_err(|_| Problem::Request(StatusCode::BAD_REQUEST, 0, "task_creation_invalid_key"))?
    else {
        return Ok(Admission::Create(None));
    };
    let ticket = Ticket {
        actor: actor.id(),
        request: key.to_string(),
        project,
    };
    let submission = digest(&(bulk, payload))?;
    let inserted = sqlx::query(
        "INSERT INTO public.astering_task_creations(actor_id,request_id,project_id,submission)
         VALUES($1,$2::text::uuid,$3,$4) ON CONFLICT(actor_id,request_id) DO NOTHING",
    )
    .bind(ticket.actor)
    .bind(&ticket.request)
    .bind(project)
    .bind(&submission)
    .execute(&mut *db)
    .await
    .map_err(|e| {
        if e.as_database_error().and_then(|e| e.code()).as_deref() == Some("42P01") {
            Problem::Request(
                StatusCode::SERVICE_UNAVAILABLE,
                0,
                "task_creation_unavailable",
            )
        } else {
            e.into()
        }
    })?;
    if inserted.rows_affected() == 1 {
        return Ok(Admission::Create(Some(ticket)));
    }

    // A competing POST must commit before the unique constraint lets us
    // proceed. Read again under READ COMMITTED, never re-run creation effects.
    let (ids, snapshot) = sqlx::query_as::<_, (Vec<i64>, Vec<u8>)>(
        "SELECT task_ids, snapshot FROM public.astering_task_creations
         WHERE actor_id=$1 AND request_id=$2::text::uuid AND project_id=$3 AND submission=$4
           AND expires_at>statement_timestamp() AND task_ids IS NOT NULL FOR SHARE",
    )
    .bind(ticket.actor)
    .bind(&ticket.request)
    .bind(project)
    .bind(submission)
    .fetch_optional(&mut *db)
    .await?
    .ok_or_else(conflict)?;
    if ids.len() != payload.len() || ticket.snapshot(db, &ids).await? != snapshot {
        return Err(conflict());
    }
    let tasks = replay(db, actor, project, &ids, payload, bulk).await?;
    Ok(Admission::Replay(tasks))
}

impl Ticket {
    async fn snapshot(&self, db: &mut PgConnection, ids: &[i64]) -> Result<Vec<u8>> {
        // Readers may lose access to a task even if the original record still
        // exists. Don't expand any row outside the original writable project.
        let rows = sqlx::query_as::<_,(i64,String,String,String,Vec<i64>)>(
            "SELECT t.id,COALESCE(t.uid,''),COALESCE(t.updated::text,''),t.title,
                ARRAY(SELECT b.bucket_id FROM task_buckets b WHERE b.task_id=t.id ORDER BY b.project_view_id)
             FROM tasks t WHERE t.id=ANY($1) AND t.project_id=$2 AND t.created_by_id=$3
                AND t.deleted_at IS NULL ORDER BY t.id FOR SHARE OF t",
        )
        .bind(ids)
        .bind(self.project)
        .bind(self.actor)
        .fetch_all(db)
        .await?;
        if rows.len() != ids.len() {
            return Err(conflict());
        }
        digest(&rows)
    }

    pub(super) async fn confirm(self, db: &mut PgConnection, rows: &[Value]) -> Result<()> {
        let ids = rows
            .iter()
            .map(|row| row["id"].as_i64().ok_or_else(conflict))
            .collect::<Result<Vec<_>>>()?;
        let snapshot = self.snapshot(db, &ids).await?;
        let recorded = sqlx::query(
            "WITH expired AS (
                SELECT actor_id,request_id FROM public.astering_task_creations
                WHERE expires_at<=statement_timestamp() ORDER BY expires_at LIMIT 32 FOR UPDATE SKIP LOCKED
             ), purge AS (
                DELETE FROM public.astering_task_creations r USING expired e
                WHERE r.actor_id=e.actor_id AND r.request_id=e.request_id
             )
             UPDATE public.astering_task_creations SET task_ids=$3,snapshot=$4,
                    expires_at=statement_timestamp()+interval '15 minutes'
             WHERE actor_id=$1 AND request_id=$2::text::uuid AND task_ids IS NULL",
        )
        .bind(self.actor)
        .bind(&self.request)
        .bind(ids)
        .bind(snapshot)
        .execute(db)
        .await?;
        if recorded.rows_affected() != 1 {
            return Err(conflict());
        }
        Ok(())
    }
}

async fn replay(
    db: &mut PgConnection,
    actor: &dyn Subject,
    project: ProjectId,
    ids: &[i64],
    payload: &[Value],
    bulk: bool,
) -> Result<Vec<Value>> {
    let access = Access::load(db, actor).await?;
    let page = Page::parse(Some("expand=buckets"), 100)?;
    let mut current = tasks::hydrate(db, &access, actor, ids, None, &page).await?;
    let mut positions = BTreeMap::<i64, Vec<Value>>::new();
    for (task, view, position) in sqlx::query_as::<_, (i64, i64, f64)>(
        "SELECT p.task_id,p.project_view_id,p.position FROM task_positions p
         JOIN project_views v ON v.id=p.project_view_id
         WHERE p.task_id=ANY($1) AND v.project_id=$2 ORDER BY p.project_view_id",
    )
    .bind(ids)
    .bind(project)
    .fetch_all(&mut *db)
    .await?
    {
        positions
            .entry(task)
            .or_default()
            .push(json!({"task_id":task,"project_view_id":view,"position":position}));
    }
    ids.iter()
        .zip(payload)
        .map(|(id, original)| {
            let row = current.remove(id).ok_or_else(conflict)?;
            let bucket = original
                .get("bucket_id")
                .and_then(Value::as_i64)
                .unwrap_or_default();
            insertion::response(row, bucket, positions.remove(id).unwrap_or_default(), bulk)
        })
        .collect()
}
