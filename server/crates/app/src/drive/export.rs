//! .81 private ZIP export. Unpublished numeric blobs have no public entry.
//! Never accept the file ID, project scope, or owner from the caller.
use crate::object::NamedJson;
mod archive;
mod content;
use super::*;
use crate::access::Access;
use axum::http::{HeaderValue, header};
use std::time::Duration;

#[derive(Default, Deserialize)]
struct Confirmation {
    #[serde(default)]
    password: String,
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
    let (mut tx, uid) = app.0.auth.verify_export(&headers, input.password).await?;
    let mut file = current(&mut tx, uid).await?.ok_or(MISSING)?;
    tx.commit().await?;
    file.name = format!("Astering-{}.zip", file.id);
    let mut reply = blob::download(&app.0.drive, file, headers).await?;
    let h = reply.headers_mut();
    h.insert(
        header::CACHE_CONTROL,
        HeaderValue::from_static("private, no-store"),
    );
    h.insert(
        header::CONTENT_TYPE,
        HeaderValue::from_static("application/zip"),
    );
    Ok(reply)
}

async fn request(
    State(app): State<Application>,
    actor: Actor,
    headers: HeaderMap,
    NamedJson(input): NamedJson<Confirmation>,
) -> Result<Json<Value>> {
    let (mut tx, uid) = app.0.auth.verify_export(&headers, input.password).await?;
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
    let file_id: i64 = sqlx::query_scalar("SELECT nextval(pg_get_serial_sequence('files','id'))")
        .fetch_one(&mut *tx)
        .await?;
    tx.commit().await?;
    let (mut snapshot, scope) = app.snapshot(&actor).await?;
    if !sqlx::query_scalar::<_, bool>(
        "SELECT pg_try_advisory_xact_lock(0,hashtext('export:'||$1::text))",
    )
    .bind(uid.to_string())
    .fetch_one(&mut *snapshot)
    .await?
    {
        return Err(Problem::conflict());
    }
    let prior =
        sqlx::query_scalar::<_, i64>("SELECT coalesce(export_file_id,0) FROM users WHERE id=$1")
            .bind(uid)
            .fetch_one(&mut *snapshot)
            .await?;
    // Only accepted export requests count. A worker slot and the account
    // snapshot are both reserved now. Archive publication is a later action.
    app.0.auth.record_export_requested(&actor.0);
    let task = app.clone();
    tokio::spawn(async move {
        let _permit = permit;
        if let Err(problem) = generate(&task, &actor, snapshot, scope, prior, file_id).await {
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
    mut tx: crate::access::Tx,
    scope: Access,
    prior: i64,
    id: i64,
) -> Result<()> {
    let uid = actor.id();
    let mut pending = blob::Pending::create(&app.0.drive, id).await?;
    let archive = archive::Archive::new(&pending).await?;
    content::projects(&archive, app, &mut tx, &scope, actor).await?;
    content::notes(&archive, &mut tx, uid).await?;
    archive.entry("VERSION").await?;
    archive.bytes(env!("CARGO_PKG_VERSION").as_bytes()).await?;
    let size = archive.finish().await?;
    pending.sync().await?;
    tx.commit().await?;
    pending.publish(&app.0.drive).await?;
    let mut tx = app.0.pool.begin().await?;
    let previous: i64 =
        sqlx::query_scalar("SELECT coalesce(export_file_id,0) FROM users WHERE id=$1 FOR UPDATE")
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
    // A mail outage must not invalidate an archive already available to its owner.
    if app.0.auth.notify_export_ready(uid, id).await.is_err() {
        tracing::warn!("Private export published, but mail could not be queued");
    }
    if prior > 0 {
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
            loop {
                let expired=sqlx::query_scalar::<_,i64>("UPDATE users u SET export_file_id=0 FROM files f
                    WHERE f.id=u.export_file_id AND f.created_by_id=u.id AND f.mime='application/zip'
                    AND f.created<=now()-interval '7 days' RETURNING f.id").fetch_all(&app.0.pool).await;
                match expired {
                    Ok(ids) => reap_attachments(&app, &ids).await,
                    Err(_) => tracing::warn!("Export expiration postponed"),
                }
                tokio::select! {
                    _=tokio::time::sleep(Duration::from_secs(3600))=>{},
                    _=app.0.pool.close_event()=>break,
                }
            }
        })))
    }
}
