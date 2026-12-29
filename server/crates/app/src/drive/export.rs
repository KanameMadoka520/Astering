//! .81 private ZIP export. Unpublished numeric blobs have no public entry.
//! Never accept the file ID, project scope, or owner from the caller.
use crate::object::NamedJson;
mod archive;
mod content;
use super::*;
use crate::access::Access;
use axum::http::{HeaderValue, header};
use sqlx::{Connection, Postgres, pool::PoolConnection};
use std::time::Duration;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Confirmation {
    password: Option<String>,
    #[serde(rename = "$schema")]
    _schema: Option<serde::de::IgnoredAny>,
}

pub(super) fn routes() -> Router<Application> {
    Router::new()
        .route("/user/export", get(status))
        .route("/user/export/request", post(request))
        .route("/user/export/download", post(download))
        .layer(DefaultBodyLimit::max(16 * 1024))
}

async fn current(db: &mut PgConnection, uid: i64) -> Result<Option<File>> {
    Ok(sqlx::query_as(
        "SELECT f.id,f.name,f.mime,f.size,f.created
        FROM files f JOIN users u ON u.export_file_id=f.id
        WHERE u.id=$1 AND f.created_by_id=$1 AND f.mime='application/zip'
          AND f.created>now()-interval '7 days'",
    )
    .bind(uid)
    .fetch_optional(db)
    .await?)
}

async fn status(State(app): State<Application>, actor: Actor) -> Result<Json<Value>> {
    let mut db = app.0.pool.acquire().await?;
    let Some(file) = current(&mut db, actor.id()).await? else {
        return Ok(Json(Value::Null));
    };
    Ok(app.envelope("UserExportStatus",json!({
        "id":file.id,"size":file.size,"created":stamp(file.created),
        "expires":stamp(file.created.and_then(|d|d.checked_add_signed(chrono::Duration::days(7))))
    })))
}
async fn download(
    State(app): State<Application>,
    headers: HeaderMap,
    NamedJson(input): NamedJson<Confirmation>,
) -> Result<Response> {
    let (mut tx, uid) = app
        .0
        .auth
        .verify_export(&headers, input.password.unwrap_or_default())
        .await?;
    let mut file = current(&mut tx, uid).await?.ok_or(MISSING)?;
    tx.commit().await?;
    file.name = format!("Astering-{}.zip", file.id);
    // The URL always means the most recent export. Never produce a
    // cache hit for a password-confirmed POST. Keep the range and its
    // validator together so a stale resume can fall back to a full ZIP.
    file.mime = "application/zip".into();
    let mut resume = HeaderMap::new();
    for key in [header::RANGE, header::IF_RANGE] {
        if let Some(value) = headers.get(&key) {
            resume.insert(key, value.clone());
        }
    }
    let mut reply = blob::download(&app.0.drive, file, resume).await?;
    reply.headers_mut().insert(
        header::CACHE_CONTROL,
        HeaderValue::from_static("private, no-store"),
    );
    Ok(reply)
}

async fn request(
    State(app): State<Application>,
    actor: Actor,
    headers: HeaderMap,
    NamedJson(input): NamedJson<Confirmation>,
) -> Result<Json<Value>> {
    let (tx, uid) = app
        .0
        .auth
        .verify_export(&headers, input.password.unwrap_or_default())
        .await?;
    if uid != actor.id() {
        return Err(Problem::denied());
    }
    let permit = app
        .0
        .drive
        .export_slots
        .clone()
        .try_acquire_owned()
        .map_err(|_| {
            Problem::Request(
                StatusCode::TOO_MANY_REQUESTS,
                0,
                "Export workers are busy. Please retry later.",
            )
        })?;
    tx.commit().await?;
    // The same lease covers the consistent read, object upload and final
    // publication. Never return a session holding this lock to the pool,
    // including on cancellation, SQL failure, or a lost COMMIT response.
    let mut db = app.0.pool.acquire().await?;
    db.close_on_drop();
    let file_id = sqlx::query_scalar::<_, Option<i64>>(
        "SELECT CASE WHEN pg_try_advisory_lock(0,hashtext('export:'||$1::text))
            THEN nextval(pg_get_serial_sequence('files','id')) END",
    )
    .bind(uid.to_string())
    .fetch_one(&mut *db)
    .await?
    .ok_or_else(Problem::conflict)?;
    sqlx::query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY")
        .execute(&mut *db)
        .await?;
    let scope = Access::load(&mut db, &actor).await?;
    let prior =
        sqlx::query_scalar::<_, i64>("SELECT coalesce(export_file_id,0) FROM users WHERE id=$1")
            .bind(uid)
            .fetch_one(&mut *db)
            .await?;
    // Only accepted export requests count. A worker slot and the account
    // snapshot are both reserved now. Archive publication is a later action.
    app.0.auth.record_export_requested(&actor.0);
    let task = app.clone();
    app.0.in_flight.spawn(async move {
        let _permit = permit;
        if let Err(problem) = generate(&task, &actor, db, scope, prior, file_id).await {
            let _ = problem;
            tracing::warn!("Private export not published; previous archive retained");
        }
    });
    Ok(Json(
        json!({"message":"Export requested. Check the export status for the download."}),
    ))
}

async fn generate(
    app: &Application,
    actor: &Actor,
    mut db: PoolConnection<Postgres>,
    scope: Access,
    prior: i64,
    id: i64,
) -> Result<()> {
    let uid = actor.id();
    let archive = archive::Archive::new(&app.0.drive);
    content::projects(&archive, app, &mut db, &scope, actor).await?;
    content::notes(&archive, &mut db, uid).await?;
    archive.entry("VERSION").await?;
    archive.bytes(env!("CARGO_PKG_VERSION").as_bytes()).await?;
    let draft = archive.finish().await?;
    sqlx::query("COMMIT").execute(&mut *db).await?;
    let (mut pending, size) = draft.finish(&app.0.drive, id).await?;
    pending.publish(&app.0.drive).await?;
    let mut tx = db.begin().await?;
    // A broken legacy pointer must not authorize deletion of someone
    // else's archive or an unrelated file after a successful replacement.
    let (previous, owned): (i64, bool) = sqlx::query_as(
        "SELECT coalesce(export_file_id,0),
            EXISTS(SELECT 1 FROM files f WHERE f.id=u.export_file_id AND f.created_by_id=u.id
                AND f.mime='application/zip') FROM users u WHERE u.id=$1 FOR UPDATE",
    )
    .bind(uid)
    .fetch_one(&mut *tx)
    .await?;
    actor.0.revalidate(&mut tx).await?;
    if previous != prior || Access::for_user(&mut tx, uid).await?.ids() != scope.ids() {
        return Err(Problem::conflict());
    }
    sqlx::query(
        "INSERT INTO files(id,name,mime,size,created,created_by_id)
        VALUES($1,$2,'application/zip',$3,now(),$4)",
    )
    .bind(id)
    .bind(format!("Astering-{id}.zip"))
    .bind(size)
    .bind(uid)
    .execute(&mut *tx)
    .await?;
    sqlx::query("UPDATE users SET export_file_id=$1 WHERE id=$2")
        .bind(id)
        .bind(uid)
        .execute(&mut *tx)
        .await?;
    blob::commit_files(tx, || pending.commit()).await?;
    drop(db);
    // A mail outage must not invalidate an archive already available to its owner.
    if app.0.auth.notify_export_ready(uid, id).await.is_err() {
        tracing::warn!("Private export published, but mail could not be queued");
    }
    if prior > 0 && owned {
        reap_attachments(app, &[prior]).await
    }
    Ok(())
}

impl Application {
    pub async fn start_export_expiry(
        &self,
    ) -> std::result::Result<Option<tokio::task::JoinHandle<()>>, &'static str> {
        match crate::config::setting("JOBS_EXPORT_EXPIRY", "0")
            .to_ascii_lowercase()
            .as_str()
        {
            "0" | "false" => return Ok(None),
            "1" | "true" => {}
            _ => return Err("Expected JOBS_EXPORT_EXPIRY=0 or 1"),
        }
        let app = self.clone();
        Ok(Some(tokio::spawn(async move {
            while !app.0.stopping.is_cancelled() {
                let expired=sqlx::query_scalar::<_,i64>("UPDATE users u SET export_file_id=0 FROM files f
                    WHERE f.id=u.export_file_id AND f.created_by_id=u.id AND f.mime='application/zip'
                    AND f.created<=now()-interval '7 days' RETURNING f.id").fetch_all(&app.0.pool).await;
                match expired {
                    Ok(ids) => reap_attachments(&app, &ids).await,
                    Err(_) => tracing::warn!("Export expiration postponed"),
                }
                tokio::select! {
                    _=tokio::time::sleep(Duration::from_secs(3600))=>{},
                    _=app.0.stopping.cancelled()=>break,
                    _=app.0.pool.close_event()=>break,
                }
            }
        })))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn confirmation_never_selects_an_export_or_its_owner() {
        for body in [json!({"id":4}), json!({"user_id":5}), json!({"password":7})] {
            assert!(serde_json::from_value::<Confirmation>(body).is_err());
        }
        for body in [json!({}), json!({"password":null}), json!({"$schema":0})] {
            assert!(
                serde_json::from_value::<Confirmation>(body)
                    .unwrap()
                    .password
                    .is_none()
            );
        }
    }
}
