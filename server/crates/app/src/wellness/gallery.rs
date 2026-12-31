//! Upload independently so that a large meal never has to fit in one HTTP
//! body. Only the transaction committing the entry can make photos visible.
use super::*;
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

/// The caller holds the entry write lock. Existing IDs must belong to this
/// entry, new IDs to an unexpired upload owned by this user. No bytea crosses
/// the application boundary during a reorder or a move from staging.
pub(super) async fn arrange(
    db: &mut PgConnection,
    owner: i64,
    id: i64,
    ids: &[String],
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
    sqlx::query(
        "WITH candidates AS (
           SELECT id FROM astering_wellness_uploads WHERE owner_id=$1
           AND id=ANY($3::text[]::uuid[]) AND created_at>now()-interval '24 hours'
           ORDER BY id FOR UPDATE
         ), moved AS (
           DELETE FROM astering_wellness_uploads u USING candidates c
           WHERE u.id=c.id AND u.owner_id=$1 RETURNING u.id,u.content
         )
         INSERT INTO astering_wellness_photos(entry_id,photo_id,position,content)
         SELECT $2,m.id,s.n-1,m.content FROM moved m
         JOIN unnest($3::text[]::uuid[]) WITH ORDINALITY s(k,n) ON s.k=m.id",
    )
    .bind(owner)
    .bind(id)
    .bind(ids)
    .execute(&mut *db)
    .await?;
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
    id: i64,
    photos: Vec<Vec<u8>>,
) -> Result<()> {
    if photos.is_empty() {
        return Ok(());
    }
    sqlx::query("DELETE FROM astering_wellness_photos WHERE entry_id=$1 AND position<$2")
        .bind(id)
        .bind(photos.len() as i32)
        .execute(&mut *db)
        .await?;
    for (index, bytes) in photos.into_iter().enumerate() {
        sqlx::query(
            "INSERT INTO astering_wellness_photos(entry_id,position,content) VALUES ($1,$2,$3)",
        )
        .bind(id)
        .bind(index as i32)
        .bind(bytes)
        .execute(&mut *db)
        .await?;
    }
    Ok(())
}
