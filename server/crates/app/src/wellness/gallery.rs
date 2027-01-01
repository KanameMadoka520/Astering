//! Upload independently so that a large meal never has to fit in one HTTP
//! body. Only the transaction committing the entry can make photos visible.
use super::*;
pub(super) use crate::drive::meals::Batch;
use axum::extract::Multipart;
use std::collections::HashSet;
use tokio::time::{Duration, MissedTickBehavior};

const UNAVAILABLE: Problem =
    Problem::Request(StatusCode::NOT_FOUND, 0, "wellness_photo_unavailable");

pub(super) fn validate(ids: &mut [String]) -> Result<()> {
    for id in ids.iter_mut() {
        *id = client_id(id)?;
    }
    let mut seen = HashSet::new();
    if ids.iter().any(|id| !seen.insert(id)) {
        return Err(Problem::invalid());
    }
    Ok(())
}

pub(super) async fn upload(
    State(app): State<Application>,
    upload: photos::Upload,
    form: Multipart,
) -> Result<(StatusCode, Json<Value>)> {
    let photo = photos::staged(form).await?;
    let mut tx = begin(&app, &upload.actor).await?;
    let id = sqlx::query_scalar::<_, String>(
        "INSERT INTO astering_wellness_uploads(owner_id,content) VALUES ($1,$2) RETURNING id::text",
    )
    .bind(upload.actor.id())
    .bind(photo)
    .fetch_one(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok((StatusCode::CREATED, Json(json!({"id":id}))))
}

pub(super) async fn discard(
    State(app): State<Application>,
    actor: Actor,
    Path(id): Path<String>,
) -> Result<StatusCode> {
    let mut tx = begin(&app, &actor).await?;
    let removed = sqlx::query(
        "DELETE FROM astering_wellness_uploads WHERE id=$1::text::uuid AND owner_id=$2",
    )
    .bind(client_id(&id)?)
    .bind(actor.id())
    .execute(&mut *tx)
    .await?;
    if removed.rows_affected() != 1 {
        return Err(MISSING);
    }
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

impl Application {
    pub fn start_meal_upload_expiry(&self) -> tokio::task::JoinHandle<()> {
        let app = self.clone();
        tokio::spawn(async move {
            let mut tick = tokio::time::interval(Duration::from_secs(300));
            tick.set_missed_tick_behavior(MissedTickBehavior::Skip);
            // Do not touch the database at boot. An upload also expires at
            // consumption time, even while the cleaner is stopped.
            tick.tick().await;
            loop {
                tokio::select! {
                    _ = app.0.stopping.cancelled() => break,
                    _ = tick.tick() => {}
                }
                // SKIP LOCKED allows multiple servers and avoids blocking a
                // meal commit. Keep the transaction and its WAL burst small.
                if sqlx::query(
                    "DELETE FROM astering_wellness_uploads WHERE id IN
                        (SELECT id FROM astering_wellness_uploads
                         WHERE created_at<=now()-interval '24 hours'
                         ORDER BY created_at LIMIT 128 FOR UPDATE SKIP LOCKED)",
                )
                .execute(&app.0.pool)
                .await
                .is_err()
                {
                    tracing::warn!("Meal upload cleanup deferred");
                }
            }
        })
    }
}

/// Prepare originals without holding a journal or account lock over file I/O.
/// Only immutable, unexpired staging handles owned by this account are read.
/// A gallery reorder never needs to open any of the existing files.
pub(super) async fn prepare(
    app: &Application,
    actor: &Actor,
    ids: Option<&[String]>,
    photos: Vec<Vec<u8>>,
) -> Result<Batch> {
    let mut batch = Batch::default();
    let store = &app.0.drive;
    if let Some(ids) = ids {
        if ids.is_empty() {
            return Ok(batch);
        }
        let mut tx = begin(app, actor).await?;
        let staged = sqlx::query_as::<_, (String, i32)>(
            "SELECT u.id::text, (s.n-1)::integer FROM astering_wellness_uploads u
             JOIN unnest($2::text[]::uuid[]) WITH ORDINALITY AS s(k,n) ON s.k=u.id
             WHERE u.owner_id=$1 AND u.created_at>now()-interval '24 hours' ORDER BY s.n",
        )
        .bind(actor.id())
        .bind(ids)
        .fetch_all(&mut *tx)
        .await?;
        tx.commit().await?;
        for (uuid, position) in staged {
            // Read only one photo at a time. If another save took the handle,
            // the commit path still recognizes an exact replay of that save.
            let row = sqlx::query_as::<_, (i64, Vec<u8>)>(
                "SELECT nextval(pg_get_serial_sequence('files','id')),content
                 FROM astering_wellness_uploads WHERE id=$1::text::uuid AND owner_id=$2
                   AND created_at>now()-interval '24 hours'",
            )
            .bind(&uuid)
            .bind(actor.id())
            .fetch_optional(&app.0.pool)
            .await?;
            if let Some((file_id, bytes)) = row {
                batch.push(store, file_id, uuid, position, bytes).await?;
            }
        }
    } else {
        for (index, bytes) in photos.into_iter().enumerate() {
            let file_id =
                sqlx::query_scalar("SELECT nextval(pg_get_serial_sequence('files','id'))")
                    .fetch_one(&app.0.pool)
                    .await?;
            batch
                .push(
                    store,
                    file_id,
                    uuid::Uuid::new_v4().to_string(),
                    index as i32,
                    bytes,
                )
                .await?;
        }
    }
    Ok(batch)
}

/// The caller holds the entry write lock. Existing IDs must belong to this
/// entry, new IDs to an unexpired upload owned by this user. Consume them
/// under the same transaction as the journal reference and Drive metadata.
pub(super) async fn arrange(
    db: &mut PgConnection,
    owner: i64,
    id: i64,
    day: NaiveDate,
    ids: &[String],
    batch: &mut Batch,
) -> Result<()> {
    sqlx::query(
        "DELETE FROM astering_wellness_photos WHERE entry_id=$1
                 AND NOT (photo_id=ANY($2::text[]::uuid[]))",
    )
    .bind(id)
    .bind(ids)
    .execute(&mut *db)
    .await?;
    sqlx::query(
        "UPDATE astering_wellness_photos p SET position=seq.n-1
         FROM unnest($2::text[]::uuid[]) WITH ORDINALITY AS seq(k,n)
         WHERE p.entry_id=$1 AND p.photo_id=seq.k AND p.position<>seq.n-1",
    )
    .bind(id)
    .bind(ids)
    .execute(&mut *db)
    .await?;
    if batch.len() != 0 {
        let deleted = sqlx::query(
            "WITH candidates AS (
               SELECT id FROM astering_wellness_uploads WHERE owner_id=$1
               AND id=ANY($2::text[]::uuid[]) AND created_at>now()-interval '24 hours'
               ORDER BY id FOR UPDATE
             )
             DELETE FROM astering_wellness_uploads u USING candidates c
             WHERE u.id=c.id AND u.owner_id=$1",
        )
        .bind(owner)
        .bind(batch.ids())
        .execute(&mut *db)
        .await?;
        if deleted.rows_affected() != batch.len() as u64 {
            return Err(UNAVAILABLE);
        }
        batch.attach(db, owner, id, day).await?;
    }
    let exact = sqlx::query_scalar::<_, bool>(
        "SELECT ARRAY(SELECT photo_id FROM astering_wellness_photos WHERE entry_id=$1
                      ORDER BY position)=$2::text[]::uuid[]",
    )
    .bind(id)
    .bind(ids)
    .fetch_one(&mut *db)
    .await?;
    if !exact {
        // The entire edit rolls back, including every consumed staged photo.
        return Err(UNAVAILABLE);
    }
    Ok(())
}

/// Old clients and the chat write tool provide normalized bytes. Replacing
/// the leading photographs must not erase the rest of an existing gallery.
pub(super) async fn replace_front(
    db: &mut PgConnection,
    owner: i64,
    id: i64,
    day: NaiveDate,
    photos: &mut Batch,
) -> Result<()> {
    if photos.len() == 0 {
        return Ok(());
    }
    sqlx::query("DELETE FROM astering_wellness_photos WHERE entry_id=$1 AND position<$2")
        .bind(id)
        .bind(photos.len() as i32)
        .execute(&mut *db)
        .await?;
    photos.attach(db, owner, id, day).await
}
