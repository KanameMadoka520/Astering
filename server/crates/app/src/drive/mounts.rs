//! Compass images. Callers authorize membership in the same transaction before
//! querying a mount. Only a new mount may consult the uploader's private Drive.
use super::*;
use std::collections::{BTreeMap, BTreeSet};

const UNAVAILABLE: Problem = Problem::Request(
    StatusCode::CONFLICT,
    20104,
    "The image is unavailable. Choose an active image from your own drive.",
);
const INVALID: Problem = Problem::Request(
    StatusCode::BAD_REQUEST,
    20106,
    "Image format or dimensions are unsupported.",
);

fn supported(mime: &str) -> bool {
    blob::camera_image(mime)
        || matches!(
            mime,
            "image/png" | "image/jpeg" | "image/gif" | "image/webp"
        )
}

pub(crate) struct Prepared(BTreeMap<i64, (i64, i32, i32)>);

async fn reusable(
    db: &mut PgConnection,
    sid: i64,
    target: Option<i64>,
    ids: &[i64],
) -> Result<BTreeSet<i64>> {
    if sid == 0 || ids.is_empty() {
        return Ok(BTreeSet::new());
    }
    // A reference in another restricted entry must not grant the power to
    // publish somebody else's image to a broader audience.
    let rows: Vec<i64> = sqlx::query_scalar(
        "SELECT m.file_id FROM compass_media m JOIN compass_spaces s ON s.id=m.space_id
        WHERE m.space_id=$1 AND m.file_id=ANY($2) AND (s.background_file_id=m.file_id OR EXISTS(
           SELECT FROM compass_entry_media e
           LEFT JOIN astering_compass_audiences a ON a.entry_id=e.entry_id
           WHERE e.space_id=m.space_id AND e.file_id=m.file_id AND (e.entry_id=$3 OR a.entry_id IS NULL)))",
    )
    .bind(sid).bind(ids).bind(target).fetch_all(db).await?;
    Ok(rows.into_iter().collect())
}

impl Prepared {
    /// Decode before opening a write transaction. Membership and original
    /// revisions are checked again when the new links are inserted.
    pub(crate) async fn load(
        app: &Application,
        actor: &AccountActor,
        sid: i64,
        target: Option<i64>,
        ids: &[i64],
    ) -> Result<Self> {
        let mut files = BTreeMap::new();
        if ids.is_empty() {
            return Ok(Self(files));
        }
        let mut db = app.0.pool.acquire().await?;
        let known = reusable(&mut db, sid, target, ids).await?;
        let missing: Vec<i64> = ids
            .iter()
            .copied()
            .filter(|id| !known.contains(id))
            .collect();
        if missing.is_empty() {
            return Ok(Self(files));
        }
        // A Compass key can reuse media already available to this space.
        // Mounting a new personal original additionally discloses its bytes
        // to the current and future readers of the space.
        if let AccountActor::Key(key) = actor
            && !key.allows("drive", "files_download")
        {
            return Err(Problem::denied());
        }
        let items: Vec<Personal> =
            sqlx::query_as(const_str::concat!(FILES, " AND d.file_id=ANY($2)"))
                .bind(actor.id())
                .bind(&missing)
                .fetch_all(&mut *db)
                .await?;
        drop(db);
        if items.len() != missing.len() {
            return Err(UNAVAILABLE);
        }
        for item in items {
            item.available().map_err(|_| UNAVAILABLE)?;
            if !supported(&item.file.mime) || item.file.check(app).is_err() {
                return Err(INVALID);
            }
            let (width, height) =
                images::dimensions(&app.0.drive, &item.file)
                    .await
                    .map_err(|e| match e {
                        Problem::Request(StatusCode::SERVICE_UNAVAILABLE, ..) => e,
                        Problem::Request(StatusCode::NOT_FOUND, ..) => UNAVAILABLE,
                        _ => INVALID,
                    })?;
            files.insert(item.file.id, (item.revision, width, height));
        }
        Ok(Self(files))
    }
    /// Requires ordered, deduplicated IDs. The caller holds the space row.
    pub(crate) async fn ensure(
        &self,
        db: &mut PgConnection,
        actor: &AccountActor,
        sid: i64,
        target: Option<i64>,
        ids: &[i64],
    ) -> Result<()> {
        if ids.is_empty() {
            return Ok(());
        }
        let known = reusable(db, sid, target, ids).await?;
        for &id in ids {
            if known.contains(&id) {
                continue;
            }
            let &(revision, width, height) = self.0.get(&id).ok_or(UNAVAILABLE)?;
            let item = bump(db, actor.id(), id, revision)
                .await
                .map_err(|e| match e {
                    Problem::Request(StatusCode::NOT_FOUND | StatusCode::CONFLICT, ..) => {
                        UNAVAILABLE
                    }
                    _ => e,
                })?;
            item.available().map_err(|_| UNAVAILABLE)?;
            sqlx::query(
                "INSERT INTO compass_media(space_id,file_id,added_by_id,width,height,created)
                VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT(space_id,file_id) DO NOTHING",
            )
            .bind(sid)
            .bind(id)
            .bind(actor.id())
            .bind(width)
            .bind(height)
            .bind(Utc::now().naive_utc())
            .execute(&mut *db)
            .await?;
        }
        Ok(())
    }
}

pub(crate) struct Mounted(File);

impl Mounted {
    pub(crate) async fn read(
        db: &mut PgConnection,
        actor: &Actor,
        sid: i64,
        id: i64,
    ) -> Result<Option<Self>> {
        let visible: bool = sqlx::query_scalar(
            "SELECT EXISTS(SELECT FROM compass_media m JOIN compass_spaces s ON s.id=m.space_id
            WHERE m.space_id=$1 AND m.file_id=$2 AND (s.background_file_id=m.file_id OR EXISTS (
                SELECT FROM compass_entry_media m2 JOIN compass_entries e ON e.id=m2.entry_id AND e.space_id=m2.space_id
                WHERE m2.space_id=m.space_id AND m2.file_id=m.file_id
                    AND astering_compass_entry_visible(e.id,e.created_by_id,$3))))",
        )
        .bind(sid).bind(id).bind(actor.id()).fetch_one(&mut *db).await?;
        let file: Option<File> = if visible {
            sqlx::query_as("SELECT f.id,''::text AS name,COALESCE(f.mime,'') mime,f.size,f.created
                FROM files f LEFT JOIN drive_files d ON d.file_id=f.id WHERE f.id=$1 AND NOT COALESCE(d.purging,false)")
                .bind(id).fetch_optional(db).await?
        } else {
            // A writer may preview an unmounted draft from their own active Drive.
            sqlx::query_as::<_, Personal>(const_str::concat!(FILES, " AND d.file_id=$2"))
                .bind(actor.id())
                .bind(id)
                .fetch_optional(db)
                .await?
                .filter(|item| item.available().is_ok())
                .map(|item| item.file)
        };
        Ok(file.filter(|f| supported(&f.mime)).map(Self))
    }

    pub(crate) async fn send(mut self, app: &Application, headers: HeaderMap) -> Result<Response> {
        // Space access does not imply access to private file metadata.
        self.0.name = "compass-image".into();
        blob::display(&app.0.drive, self.0, headers).await
    }
}
