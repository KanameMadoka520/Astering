use super::*;
use crate::object::NamedJson;
use astering_conversations::TextModel;
use axum::{extract::FromRequestParts, http::request::Parts};
use serde::de::{DeserializeOwned, IgnoredAny};
use sqlx::{PgConnection, Postgres, Transaction};
use std::{
    collections::BTreeMap,
    sync::{Mutex, MutexGuard, OnceLock},
    time::{Duration, Instant},
};
use tokio_util::sync::CancellationToken;

const BUSY: Problem = Problem::Request(StatusCode::CONFLICT, 0, "note_organization_busy");
const ABSENT: Problem = Problem::Request(StatusCode::NOT_FOUND, 0, "note_organization_not_found");
const ACTION: Problem = Problem::Request(
    StatusCode::UNPROCESSABLE_ENTITY,
    0,
    "note_organization_action_invalid",
);
const MODEL: Problem = Problem::Request(
    StatusCode::BAD_REQUEST,
    0,
    "note_organization_connection_unavailable",
);
type Response = (StatusCode, Json<Value>);
type Tx = Transaction<'static, Postgres>;

fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}
#[derive(Default)]
pub(super) struct Flight {
    cancel: CancellationToken,
    generation: OnceLock<(i64, i64)>,
    pub(super) step: Mutex<Option<(Instant, Value)>>,
}
type Key = (i64, i64);
type Registry = BTreeMap<Key, Arc<Flight>>;
#[derive(Default, Clone)]
pub(super) struct Jobs(Arc<Mutex<Registry>>);
pub(super) struct Lease {
    registry: Jobs,
    key: Key,
    pub(super) flight: Arc<Flight>,
}
impl Drop for Lease {
    fn drop(&mut self) {
        let mut jobs = lock(&self.registry.0);
        if jobs
            .get(&self.key)
            .is_some_and(|job| Arc::ptr_eq(job, &self.flight))
        {
            jobs.remove(&self.key);
        }
    }
}
impl Jobs {
    fn reserve(&self, key: Key) -> Result<Lease> {
        let mut jobs = lock(&self.0);
        if jobs.contains_key(&key) {
            return Err(BUSY);
        }
        if jobs.len() >= 32 {
            return Err(Problem::Request(
                StatusCode::TOO_MANY_REQUESTS,
                0,
                "note_organization_capacity_instance",
            ));
        }
        if jobs.keys().filter(|(uid, _)| *uid == key.0).count() >= 2 {
            return Err(Problem::Request(
                StatusCode::TOO_MANY_REQUESTS,
                0,
                "note_organization_capacity_account",
            ));
        }
        let flight = Arc::<Flight>::default();
        jobs.insert(key, flight.clone());
        Ok(Lease {
            key,
            flight,
            registry: self.clone(),
        })
    }
}

#[derive(sqlx::FromRow)]
pub(super) struct Job {
    pub id: i64,
    pub note_id: i64,
    pub owner_id: i64,
    pub source: String,
    pub connection_id: String,
    pub model: String,
    pub source_revision: i64,
    pub source_end_id: i64,
    pub source_article: String,
    pub source_bytes: i64,
    pub processed_bytes: i64,
    pub storage_bytes: i64,
    pub status: String,
    pub phase: String,
    pub completed_steps: i64,
    pub level: i64,
    pub attempt: i64,
    pub input_tokens: i64,
    pub output_tokens: i64,
    pub usage_partial: bool,
    pub result: String,
    pub error: String,
    pub work: String,
    pub created: NaiveDateTime,
    pub updated: NaiveDateTime,
}

impl Job {
    fn running(&self) -> bool {
        matches!(self.status.as_str(), "queued" | "running")
    }
    fn view(&self) -> Value {
        let mut data = json!({"id":self.id,"note_id":self.note_id,"source":self.source,"connection_id":self.connection_id,"model":self.model,
            "source_revision":self.source_revision,"source_end_id":self.source_end_id,"source_bytes":self.source_bytes,"storage_bytes":self.storage_bytes,
            "processed_bytes":self.processed_bytes,"status":self.status,"phase":self.phase,"completed_steps":self.completed_steps,"level":self.level,
            "attempt":self.attempt,"input_tokens":self.input_tokens,"output_tokens":self.output_tokens,"usage_partial":self.usage_partial,
            "created":stamp(Some(self.created)),"updated":stamp(Some(self.updated))});
        if !self.result.is_empty() {
            data["result"] = self.result.clone().into()
        }
        if !self.error.is_empty() {
            data["error"] = self.error.clone().into()
        }
        json!({"job":data})
    }
}

async fn owner(app: &Application, actor: &Actor, id: i64, write: bool) -> Result<Tx> {
    if id <= 0 {
        return Err(Problem::invalid());
    }
    let mut tx = app.0.auth.begin_authorized(&actor.0).await?;
    const SELECT: &str = "SELECT id FROM aster_notes WHERE id=$1 AND owner_id=$2 ";
    sqlx::query_scalar::<_, i64>(if write {
        const_str::concat!(SELECT, "FOR UPDATE")
    } else {
        const_str::concat!(SELECT, "FOR SHARE")
    })
    .bind(id)
    .bind(actor.id())
    .fetch_optional(&mut *tx)
    .await?
    .ok_or(notes::ABSENT)?;
    Ok(tx)
}
const JOB_FIELDS:&str="id,note_id,owner_id,source,connection_id,model,source_revision,source_end_id,
    source_bytes,processed_bytes,storage_bytes,status,phase,completed_steps,level,attempt,input_tokens,
    output_tokens,usage_partial,result,error,created,updated";
async fn fetch(
    tx: &mut PgConnection,
    uid: i64,
    id: i64,
    key: i64,
    full: bool,
) -> Result<Option<Job>> {
    const SELECT: &str = const_str::concat!("SELECT ", JOB_FIELDS, ",");
    const FILTER: &str = " FROM aster_note_organizations
        WHERE owner_id=$1 AND note_id=$2 AND ($3::bigint=0 OR id=$3) ORDER BY id DESC LIMIT 1";
    Ok(sqlx::query_as::<_, Job>(if full {
        const_str::concat!(SELECT, "source_article,work", FILTER)
    } else {
        const_str::concat!(SELECT, "''::text source_article,''::text work", FILTER)
    })
    .bind(uid)
    .bind(id)
    .bind(key)
    .fetch_optional(tx)
    .await?)
}

pub(super) struct Route<T>(T);

impl<S: Send + Sync, T: DeserializeOwned + Send> FromRequestParts<S> for Route<T> {
    type Rejection = Problem;

    async fn from_request_parts(parts: &mut Parts, state: &S) -> Result<Self> {
        let Path(value) = Path::<T>::from_request_parts(parts, state)
            .await
            .map_err(|_| Problem::invalid())?;
        Ok(Self(value))
    }
}

pub(super) async fn read(
    State(app): State<Application>,
    actor: Actor,
    Extension(jobs): Extension<Jobs>,
    Route(id): Route<i64>,
) -> Result<Json<Value>> {
    let mut tx = owner(&app, &actor, id, false).await?;
    let mut activity = json!({});
    if let Some(mut job) = fetch(&mut tx, actor.id(), id, 0, false).await? {
        let flight = lock(&jobs.0)
            .get(&(actor.id(), id))
            .filter(|flight| flight.generation.get() == Some(&(job.id, job.attempt)))
            .cloned();
        if job.running() && flight.is_none() {
            // A different process may own this attempt. Compare and change
            // status in one statement, using the same clock as checkpoints
            // and slow-request heartbeats. A read never restarts model work.
            let n=sqlx::query("UPDATE aster_note_organizations SET status='interrupted',
                error=$1,storage_bytes=storage_bytes-octet_length(error)+octet_length($1::text),
                updated=date_trunc('second',clock_timestamp() AT TIME ZONE 'UTC')
                WHERE id=$2 AND owner_id=$3 AND note_id=$4 AND attempt=$5 AND status IN ('queued','running')
                AND updated < (clock_timestamp() AT TIME ZONE 'UTC')-interval '90 seconds'")
                .bind("note_organization_interrupted").bind(job.id).bind(actor.id()).bind(id).bind(job.attempt)
                .execute(&mut *tx).await?.rows_affected();
            if n == 1 {
                job = fetch(&mut tx, actor.id(), id, job.id, false)
                    .await?
                    .ok_or(ABSENT)?
            }
        }
        activity = job.view();
        if job.running()
            && let Some(flight) = flight
            && let Some((started, mut step)) = lock(&flight.step).clone()
        {
            step["duration_ms"] = (started.elapsed().as_millis() as u64).into();
            activity["step"] = step;
        }
    }
    tx.commit().await?;
    Ok(app.envelope("NoteOrganizationActivity", activity))
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Start {
    #[serde(default)]
    source: Option<String>,
    connection_id: Option<String>,
    #[serde(rename = "$schema")]
    _schema: Option<IgnoredAny>,
}

async fn model(app: &Application, actor: &Actor, id: &str) -> Result<TextModel> {
    app.0
        .conversations
        .model_session(app.0.auth.clone(), actor.0.clone())
        .text(id)
        .await
        .map_err(|_| MODEL)
}

pub(super) async fn start(
    State(app): State<Application>,
    actor: Actor,
    Extension(jobs): Extension<Jobs>,
    Route(id): Route<i64>,
    NamedJson(input): NamedJson<Start>,
) -> Result<Response> {
    let source = input.source.as_deref().unwrap_or("transcript");
    let connection = input.connection_id.as_deref().unwrap_or_default();
    if id <= 0 || !matches!(source, "article" | "transcript") || connection.chars().count() > 80 {
        return Err(Problem::invalid());
    }
    let request = model(&app, &actor, connection).await?;
    let lease = jobs.reserve((actor.id(), id))?;
    let mut tx = owner(&app, &actor, id, true).await?;
    let active = sqlx::query_scalar::<_, bool>(
        "SELECT EXISTS(SELECT 1 FROM aster_note_organizations
        WHERE note_id=$1 AND owner_id=$2 AND status IN ('queued','running'))",
    )
    .bind(id)
    .bind(actor.id())
    .fetch_one(&mut *tx)
    .await?;
    if active {
        return Err(BUSY);
    }
    sqlx::query("DELETE FROM aster_note_organizations WHERE owner_id=$1 AND note_id=$2")
        .bind(actor.id())
        .bind(id)
        .execute(&mut *tx)
        .await?;
    let job=sqlx::query_as::<_,Job>("INSERT INTO aster_note_organizations
      (owner_id,note_id,session_id,connection_id,model,source,source_revision,source_end_id,source_article,source_bytes,
       storage_bytes,processed_bytes,status,phase,completed_steps,level,attempt,input_tokens,output_tokens,usage_partial,
       result,error,work,created,updated)
      SELECT owner_id,id,$3,$4,$5,$6,revision,
        CASE WHEN $6='article' THEN 0 ELSE COALESCE((SELECT MAX(id) FROM aster_note_segments WHERE note_id=$2),0) END,
        CASE WHEN $6='article' THEN content ELSE '' END,CASE WHEN $6='article' THEN content_bytes ELSE transcript_bytes END,
        CASE WHEN $6='article' THEN content_bytes ELSE 0 END,0,'queued','map',0,0,1,0,0,false,'','','',
        date_trunc('second',statement_timestamp() AT TIME ZONE 'UTC'),
        date_trunc('second',statement_timestamp() AT TIME ZONE 'UTC')
      FROM aster_notes WHERE owner_id=$1 AND id=$2 RETURNING *")
        .bind(actor.id()).bind(id).bind(actor.0.session_id()).bind(request.id()).bind(request.model())
        .bind(source).fetch_one(&mut *tx).await?;
    if job.source_bytes <= 0 {
        return Err(Problem::Request(
            StatusCode::UNPROCESSABLE_ENTITY,
            0,
            "note_organization_source_empty",
        ));
    }
    let _ = lease.flight.generation.set((job.id, job.attempt));
    let result = app.envelope("NoteOrganizationActivity", job.view());
    tx.commit().await?;
    launch(app, actor, job, request, lease);
    Ok((StatusCode::CREATED, result))
}

fn launch(app: Application, actor: Actor, job: Job, request: TextModel, lease: Lease) {
    app.0.in_flight.clone().spawn(async move {
        let uid = actor.id();
        let key = job.id;
        let note = job.note_id;
        let attempt = job.attempt;
        let end = tokio::select! {
            biased;
            _=lease.flight.cancel.cancelled()=>return,
            done=process::run(&app,&actor,job,request,&lease)=>done
        };
        if let Err(message) = end {
            // Access loss may only finalize metadata of this exact attempt.
            // No source, generated text or checkpoints are written here.
            let _=tokio::time::timeout(Duration::from_secs(3),
                sqlx::query("UPDATE aster_note_organizations SET status='failed',storage_bytes=storage_bytes-octet_length(error)+octet_length($1::text),
                error=$1,updated=date_trunc('second',clock_timestamp() AT TIME ZONE 'UTC')
                WHERE owner_id=$2 AND id=$3 AND attempt=$4 AND note_id=$5 AND session_id=$6
                AND status IN ('queued','running')")
                .bind(message).bind(uid).bind(key).bind(attempt).bind(note).bind(actor.0.session_id())
                .execute(&app.0.pool)).await;
        }
    });
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Control {
    action: String,
    #[serde(rename = "$schema")]
    _schema: Option<IgnoredAny>,
}
pub(super) async fn control(
    State(app): State<Application>,
    actor: Actor,
    Extension(jobs): Extension<Jobs>,
    Route((id, key)): Route<(i64, i64)>,
    NamedJson(input): NamedJson<Control>,
) -> Result<Response> {
    if key <= 0 || !matches!(input.action.as_str(), "cancel" | "discard" | "retry") {
        return Err(Problem::invalid());
    }
    // Resolve the connection outside a transaction. The attempt and note
    // are checked again under the write lock before a retry is committed.
    let retry = if input.action == "retry" {
        let mut tx = owner(&app, &actor, id, false).await?;
        let job = fetch(&mut tx, actor.id(), id, key, false)
            .await?
            .ok_or(ABSENT)?;
        tx.commit().await?;
        Some((
            model(&app, &actor, &job.connection_id).await?,
            jobs.reserve((actor.id(), id))?,
            job.attempt,
        ))
    } else {
        None
    };
    let mut tx = owner(&app, &actor, id, true).await?;
    let mut job = fetch(&mut tx, actor.id(), id, key, retry.is_some())
        .await?
        .ok_or(ABSENT)?;
    match input.action.as_str() {
        "discard" => {
            if job.running() {
                return Err(BUSY);
            }
            sqlx::query(
                "DELETE FROM aster_note_organizations WHERE owner_id=$1 AND note_id=$2 AND id=$3",
            )
            .bind(actor.id())
            .bind(id)
            .bind(key)
            .execute(&mut *tx)
            .await?;
            tx.commit().await?;
            return Ok((
                StatusCode::CREATED,
                app.envelope("NoteOrganizationActivity", json!({})),
            ));
        }
        "cancel" if !job.running() => {
            return Ok((
                StatusCode::CREATED,
                app.envelope("NoteOrganizationActivity", job.view()),
            ));
        }
        "cancel" => job.status = "cancelled".into(),
        "retry" => {
            if !matches!(job.status.as_str(), "failed" | "cancelled" | "interrupted")
                || !retry.as_ref().is_some_and(|(m, _, attempt)| {
                    *attempt == job.attempt && m.id() == job.connection_id
                })
            {
                return Err(BUSY);
            }
            job.status = "queued".into();
            job.attempt += 1;
            job.storage_bytes -= job.error.len() as i64;
            job.error.clear();
        }
        _ => return Err(ACTION),
    }
    job.updated = sqlx::query_scalar(
        "UPDATE aster_note_organizations SET status=$1,error=$2,attempt=$3,storage_bytes=$4,
         session_id=CASE WHEN $1='queued' THEN $5 ELSE session_id END,
         updated=date_trunc('second',clock_timestamp() AT TIME ZONE 'UTC')
         WHERE owner_id=$6 AND note_id=$7 AND id=$8 RETURNING updated",
    )
    .bind(&job.status)
    .bind(&job.error)
    .bind(job.attempt)
    .bind(job.storage_bytes)
    .bind(actor.0.session_id())
    .bind(actor.id())
    .bind(id)
    .bind(key)
    .fetch_one(&mut *tx)
    .await?;
    let result = app.envelope("NoteOrganizationActivity", job.view());
    if let Some((_, lease, _)) = &retry {
        let _ = lease.flight.generation.set((job.id, job.attempt));
    }
    tx.commit().await?;
    if let Some((request, lease, _)) = retry {
        launch(app, actor, job, request, lease)
    } else {
        // A previous attempt can exit and a retry can start between COMMIT
        // and cancellation. Never tear down a later holder of the same slot.
        let mut active = lock(&jobs.0);
        let slot = (actor.id(), id);
        if let Some(flight) = active.get(&slot)
            && flight.generation.get() == Some(&(job.id, job.attempt))
        {
            flight.cancel.cancel();
            active.remove(&slot);
        }
    }
    Ok((StatusCode::CREATED, result))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Apply {
    expected_revision: i64,
    mode: String,
    #[serde(rename = "$schema")]
    _schema: Option<IgnoredAny>,
}
pub(super) async fn apply(
    State(app): State<Application>,
    actor: Actor,
    Route((id, key)): Route<(i64, i64)>,
    NamedJson(input): NamedJson<Apply>,
) -> Result<Response> {
    if key <= 0
        || input.expected_revision <= 0
        || !matches!(input.mode.as_str(), "append" | "replace")
    {
        return Err(Problem::invalid());
    }
    let mut tx = owner(&app, &actor, id, true).await?;
    let job = fetch(&mut tx, actor.id(), id, key, false)
        .await?
        .filter(|j| j.status == "completed")
        .ok_or(Problem::Request(
            StatusCode::CONFLICT,
            0,
            "note_organization_not_completed",
        ))?;
    let (title, mut content, pinned) = sqlx::query_as::<_, (String, String, bool)>(
        "SELECT title,content,pinned FROM aster_notes WHERE owner_id=$1 AND id=$2",
    )
    .bind(actor.id())
    .bind(id)
    .fetch_one(&mut *tx)
    .await?;
    match input.mode.as_str() {
        "replace" => content = job.result,
        "append" => {
            if !content.is_empty() {
                content.push_str("\n\n")
            }
            content.push_str(&job.result)
        }
        _ => return Err(ACTION),
    }
    let edit = notes::Edit {
        title,
        content,
        pinned,
        expected_revision: Some(input.expected_revision),
    };
    let updated = notes::write_article(&mut tx, actor.id(), id, edit).await?;
    tx.commit().await?;
    Ok((StatusCode::CREATED, app.envelope("AsterNote", updated)))
}
