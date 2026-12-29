//! Account-scoped imports. Untrusted file IDs never become local IDs. Claim
//! completion is committed in the same transaction as the resulting projects.
use crate::object::NamedJson;
mod backup;
mod cloud;
mod csv_source;
mod limits;
pub(super) use cloud::Registry;
mod extras;
use extras::Extras;
pub(crate) mod sources;
mod store;

use crate::{
    Actor, Application, Problem, Result,
    access::{AccountActor, Subject},
};
use axum::{
    Json, Router,
    extract::{DefaultBodyLimit, Multipart, State},
    http::StatusCode,
    routing::{get, post},
};
use chrono_tz::Tz;
use serde_json::{Value, json};
use sources::{Planka, Project};
use sqlx::PgConnection;
use tokio::sync::{Semaphore, SemaphorePermit};

pub(super) const NAMES: &[&str] = &["vikunja-file", "ticktick", "wekan", "csv", "planka"];
const MIB: usize = 1024 * 1024;
static SLOTS: Semaphore = Semaphore::const_new(2);
const MISSING: Problem = Problem::Request(StatusCode::NOT_FOUND, 0, "Unknown import source.");
const LARGE: Problem = Problem::Request(StatusCode::PAYLOAD_TOO_LARGE, 0, "Import file too large.");
const FAILED: Problem = Problem::Request(
    StatusCode::INTERNAL_SERVER_ERROR,
    0,
    "Could not process import.",
);
const BUSY: Problem = Problem::Request(
    StatusCode::PRECONDITION_FAILED,
    14005,
    "Migration already running.",
);
const ZERO: &str = "0001-01-01T00:00:00Z";
type Reply = Result<Json<Value>>;
fn permit() -> Result<SemaphorePermit<'static>> {
    SLOTS.try_acquire().map_err(|_| {
        Problem::Request(
            StatusCode::TOO_MANY_REQUESTS,
            0,
            "Please retry after the current imports finish.",
        )
    })
}
impl Registry {
    pub(super) fn available(&self) -> Vec<&'static str> {
        NAMES.iter().copied().chain(self.names()).collect()
    }
}
pub(super) fn routes(limit: usize, registry: &Registry) -> Router<Application> {
    let mut routes = Router::new();
    for provider in registry.names() {
        routes = routes
            .route(
                &format!("/migration/{provider}/auth"),
                get(
                    move |State(app): State<Application>, actor: Actor| async move {
                        let url = app.0.migrations.issue(provider, actor.id())?;
                        Ok::<_, Problem>(app.envelope("AuthURL", json!({"url":url})))
                    },
                ),
            )
            .route(
                &format!("/migration/{provider}/migrate"),
                post(
                    move |State(app): State<Application>,
                          actor: Actor,
                          NamedJson(receipt): NamedJson<Receipt>| async move {
                        let slot = permit()?;
                        let actor = AccountActor::Human(actor);
                        let client = app
                            .0
                            .migrations
                            .exchange(provider, &app, &actor, &receipt.state, receipt.code)
                            .await?;
                        start(app, actor, provider, Work::Cloud(client), slot).await
                    },
                )
                .layer(DefaultBodyLimit::max(16 * 1024)),
            );
    }
    // Match literal provider routes. Tokens must always bind to exactly one
    // configured integration, including before multipart parsing begins.
    for provider in registry.available() {
        routes = routes.route(
            &format!("/migration/{provider}/status"),
            get(status).layer(axum::Extension(provider)),
        );
    }
    for &provider in NAMES {
        if provider != "planka" {
            routes = routes.route(
                &format!("/migration/{provider}/migrate"),
                post(upload)
                    .layer::<_, std::convert::Infallible>(axum::Extension(provider))
                    .layer(DefaultBodyLimit::max(limit.min(64 * MIB) + MIB)),
            );
        }
    }
    routes
        .route(
            "/migration/csv/detect",
            post(detect).layer(DefaultBodyLimit::max(limit.min(32 * MIB) + MIB)),
        )
        .route(
            "/migration/csv/preview",
            post(preview).layer(DefaultBodyLimit::max(limit.min(32 * MIB) + MIB)),
        )
        .route(
            "/migration/planka/migrate",
            post(planka).layer(DefaultBodyLimit::max(32 * 1024)),
        )
}
async fn status(
    State(app): State<Application>,
    actor: AccountActor,
    axum::Extension(provider): axum::Extension<&'static str>,
) -> Reply {
    if !app.0.migrations.available().contains(&provider) {
        return Err(MISSING);
    }
    // Reading a status can also release a stale claim. Authorize both
    // operations together even when another worker holds the row lock.
    let mut db = actor.begin(&app).await?;
    app.0.migrations.limits.release(&mut db, actor.id()).await?;
    let value:Option<Value>=sqlx::query_scalar("SELECT jsonb_build_object('id',id,'migrator_name',migrator_name,
 'started_at',started_at AT TIME ZONE 'UTC','finished_at',coalesce(to_jsonb(finished_at AT TIME ZONE 'UTC'),to_jsonb($3::text)),
 'error_kind',coalesce(error_kind,''),'error_message',coalesce(error_message,''))
 FROM migration_status WHERE user_id=$1 AND migrator_name=$2 ORDER BY id DESC LIMIT 1")
 .bind(actor.id()).bind(provider).bind(ZERO).fetch_optional(&mut *db).await?;
    actor.revalidate(&mut db).await?;
    db.commit().await?;
    Ok(app.envelope("Status",value.unwrap_or_else(||json!({"id":0,"migrator_name":"","started_at":ZERO,"finished_at":ZERO,"error_kind":"","error_message":""}))))
}

// Do not contact a provider for an account already importing. Reuse the
// lease recovery rules in a rollback-only transaction, so an invalid login
// cannot change status. Never hold a credential lock across network I/O.
// The final INSERT remains authoritative when two workers race this check.
async fn check_available(app: &Application, actor: &AccountActor) -> Result<()> {
    let mut tx = actor.begin(app).await?;
    app.0.migrations.limits.release(&mut tx, actor.id()).await?;
    let busy: bool =
        sqlx::query_scalar("SELECT EXISTS(SELECT FROM migration_status WHERE active_user_id=$1)")
            .bind(actor.id())
            .fetch_one(&mut *tx)
            .await?;
    actor.revalidate(&mut tx).await?;
    tx.rollback().await?;
    if busy {
        return Err(BUSY);
    }
    Ok(())
}

async fn claim(app: &Application, actor: &AccountActor, name: &str) -> Result<i64> {
    let uid = actor.id();
    let mut tx = actor.begin(app).await?;
    app.0.migrations.limits.release(&mut tx, uid).await?;
    let run=sqlx::query_scalar("INSERT INTO migration_status(user_id,migrator_name,started_at,active_user_id,heartbeat_at)
 VALUES($1,$2,clock_timestamp(),$1,clock_timestamp()) ON CONFLICT (active_user_id) DO NOTHING RETURNING id")
 .bind(uid).bind(name).fetch_optional(&mut *tx).await?;
    // A long upload or a wait on the unique active-user slot may outlive
    // the credential. Never publish a job for an expired grant.
    actor.revalidate(&mut tx).await?;
    let run = run.ok_or(BUSY)?;
    tx.commit().await?;
    Ok(run)
}
async fn complete(db: &mut PgConnection, uid: i64, run: i64) -> Result<()> {
    let n=sqlx::query("UPDATE migration_status SET finished_at=clock_timestamp(),active_user_id=NULL,error_kind='',error_message=''
 WHERE id=$1 AND active_user_id=$2 AND user_id=$2 AND EXISTS(SELECT FROM users WHERE id=$2 AND status=0 AND coalesce(bot_owner_id,0)=0)")
 .bind(run).bind(uid).execute(db).await?.rows_affected();
    if n != 1 {
        return Err(Problem::denied());
    }
    Ok(())
}

#[derive(serde::Deserialize)]
struct Receipt {
    state: String,
    code: String,
}

enum Work {
    Cloud(cloud::Client),
    File(Vec<Project>, Extras),
    Csv(Vec<u8>, csv_source::Config, Tz),
    Remote(Planka),
}
impl Work {
    async fn prepare(self, limits: limits::Limits) -> Result<(Vec<Project>, Extras)> {
        match self {
            Self::File(projects, extra) => Ok((projects, extra)),
            Self::Csv(data, c, tz) => tokio::task::spawn_blocking(move || {
                csv_source::projects(&data, &c, tz, limits.rows)
            })
            .await
            .map_err(|_| FAILED)?
            .map(|p| (p, Extras::default())),
            Self::Cloud(client) => client.load().await.map(|p| (p, Extras::default())),
            Self::Remote(config) => sources::planka(&config)
                .await
                .map(|p| (p, Extras::default())),
        }
    }
}
async fn start(
    app: Application,
    actor: AccountActor,
    provider: &str,
    work: Work,
    permit: SemaphorePermit<'static>,
) -> Reply {
    let uid = actor.id();
    let archive = provider == "vikunja-file";
    let limits = app.0.migrations.limits;
    let run = claim(&app, &actor, provider).await?;
    let response = app.envelope(
        "MigrationStartedBodyBody",
        json!({"message":"Migration was started successfully."}),
    );
    app.0.in_flight.clone().spawn(async move {
        let _permit = permit;
        let result = async {
            let (projects, extra) = work.prepare(limits).await?;
            store::write(&app, &actor, projects, run, extra, archive).await
        };
        // Keep polling the actual work while a heartbeat waits for a slot
        // in a small pool. A lost claim cancels the import and rolls back.
        let err = tokio::select! {
            finished=result=>match finished{Ok(())=>return,Err(e)=>e},
            _=limits.heartbeat(&app.0.pool,uid,run)=>return,
        };
        let (kind, detail) = match err {
            Problem::Request(status, _, message)
                if status == StatusCode::BAD_REQUEST
                    || status == StatusCode::UNPROCESSABLE_ENTITY =>
            {
                ("detail", message)
            }
            Problem::Auth(e)
                if matches!(e.status, StatusCode::FORBIDDEN | StatusCode::UNAUTHORIZED) =>
            {
                ("credentials", "")
            }
            Problem::Request(StatusCode::FORBIDDEN | StatusCode::UNAUTHORIZED, _, _) => {
                ("credentials", "")
            }
            _ => ("reported", ""),
        };
        // Leave a stale, recoverable claim if the database is temporarily offline.
        if sqlx::query("UPDATE migration_status SET finished_at=clock_timestamp(),error_kind=$3,error_message=$4,active_user_id=NULL WHERE id=$1 AND active_user_id=$2 AND user_id=$2")
 .bind(run).bind(uid).bind(kind).bind(detail).execute(&app.0.pool).await.is_err(){tracing::warn!(run,"could not finalize import failure")}
    });
    Ok(response)
}

struct Form {
    data: Vec<u8>,
    config: Option<csv_source::Config>,
    slot: SemaphorePermit<'static>,
}
impl Form {
    async fn read(mut parts: Multipart, limit: usize, options: bool) -> Result<Form> {
        let slot = permit()?;
        let mut data = None;
        let mut config = None;
        while let Some(mut f) = parts.next_field().await.map_err(|e| {
            if e.status() == StatusCode::PAYLOAD_TOO_LARGE {
                LARGE
            } else {
                Problem::invalid()
            }
        })? {
            let file = match f.name() {
                Some("import") if data.is_none() && f.file_name().is_some() => true,
                Some("config") if config.is_none() && options => false,
                _ => return Err(Problem::invalid()),
            };
            let mut buf = Vec::new();
            let cap = if file { limit } else { 128 * 1024 };
            while let Some(chunk) = f.chunk().await.map_err(|e| {
                if e.status() == StatusCode::PAYLOAD_TOO_LARGE {
                    LARGE
                } else {
                    Problem::invalid()
                }
            })? {
                if chunk.len() > cap.saturating_sub(buf.len()) {
                    return Err(LARGE);
                }
                buf.extend_from_slice(&chunk)
            }
            if file {
                data = Some(buf)
            } else {
                config = Some(csv_source::Config::parse(
                    std::str::from_utf8(&buf).map_err(|_| Problem::invalid())?,
                )?)
            }
        }
        let data = data.ok_or_else(Problem::invalid)?;
        if options && config.is_none() {
            return Err(Problem::Request(
                StatusCode::BAD_REQUEST,
                14004,
                "CSV configuration is required.",
            ));
        }
        if data.is_empty() {
            return Err(Problem::Request(
                StatusCode::BAD_REQUEST,
                14012,
                "The import file is empty.",
            ));
        }
        Ok(Form { data, config, slot })
    }
}
async fn detect(State(app): State<Application>, _: AccountActor, parts: Multipart) -> Reply {
    let rows = app.0.migrations.limits.rows;
    let form = Form::read(parts, app.0.drive.upload_bytes().min(32 * MIB), false).await?;
    let result = tokio::task::spawn_blocking(move || {
        let _slot = form.slot;
        csv_source::detect(&form.data, rows)
    })
    .await
    .map_err(|_| FAILED)??;
    Ok(app.envelope("DetectionResult", result))
}
async fn preview(State(app): State<Application>, _: AccountActor, parts: Multipart) -> Reply {
    let rows = app.0.migrations.limits.rows;
    let form = Form::read(parts, app.0.drive.upload_bytes().min(32 * MIB), true).await?;
    let result = tokio::task::spawn_blocking(move || {
        let _slot = form.slot;
        csv_source::preview(&form.data, &form.config.ok_or_else(Problem::invalid)?, rows)
    })
    .await
    .map_err(|_| FAILED)??;
    Ok(app.envelope("PreviewResult", result))
}
async fn upload(
    State(app): State<Application>,
    actor: AccountActor,
    axum::Extension(provider): axum::Extension<&'static str>,
    parts: Multipart,
) -> Reply {
    if !NAMES.contains(&provider) || provider == "planka" {
        return Err(MISSING);
    }
    let csv = provider == "csv";
    let form = Form::read(
        parts,
        app.0
            .drive
            .upload_bytes()
            .min(if csv { 32 * MIB } else { 64 * MIB }),
        csv,
    )
    .await?;
    let (work, slot) = if csv {
        let tz = app.0.timezone.parse().map_err(|_| FAILED)?;
        (
            Work::Csv(form.data, form.config.ok_or_else(Problem::invalid)?, tz),
            form.slot,
        )
    } else {
        let name = provider.to_string();
        let limits = app.0.migrations.limits;
        tokio::task::spawn_blocking(move || {
            let (all, extra) = if name == "vikunja-file" {
                backup::projects(&form.data, limits)?
            } else {
                (sources::file(&name, &form.data)?, Extras::default())
            };
            Ok::<_, Problem>((Work::File(all, extra), form.slot))
        })
        .await
        .map_err(|_| FAILED)??
    };
    if provider == "vikunja-file"
        && let Work::File(projects, _) = &work
    {
        let mut db = app.0.pool.acquire().await?;
        app.0
            .migrations
            .limits
            .check_upload(&mut db, actor.id(), projects)
            .await?;
    }
    start(app, actor, provider, work, slot).await
}
async fn planka(
    State(app): State<Application>,
    actor: AccountActor,
    NamedJson(mut config): NamedJson<Planka>,
) -> Reply {
    let slot = permit()?;
    check_available(&app, &actor).await?;
    if let Some(site) = &app.0.private_planka {
        config.bind(site, actor.id())?;
    }
    sources::check_planka(&config).await?;
    start(app, actor, "planka", Work::Remote(config), slot).await
}
