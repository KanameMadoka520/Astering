//! Caller has a scoped project history grant and transaction. Neither uploads
//! nor metadata edits are performed while inspecting or restoring originals.
use super::*;
use lol_html::{Settings, element, rewrite_str};
use std::collections::BTreeMap;

const SELECT: &str =
    "SELECT f.id,coalesce(f.name,'') AS name,coalesce(f.mime,'') mime,f.size,f.created
    FROM files f LEFT JOIN drive_files d ON d.file_id=f.id WHERE NOT coalesce(d.purging,false)";

pub(crate) async fn inspect(
    db: &mut PgConnection,
    app: &Application,
    ids: &[i64],
    lock: bool,
) -> Result<BTreeMap<i64, i64>> {
    let mut present = BTreeMap::new();
    if ids.is_empty() {
        return Ok(present);
    }
    // Same order as orphan cleanup. No reference can race past a purge
    // tombstone, and old files without a Drive row still have a row lock.
    if lock {
        for sql in [
            "SELECT file_id FROM drive_files WHERE file_id=ANY($1) ORDER BY file_id FOR SHARE",
            "SELECT id FROM files WHERE id=ANY($1) ORDER BY id FOR SHARE",
        ] {
            sqlx::query(sql).bind(ids).execute(&mut *db).await?;
        }
    }
    let files: Vec<File> = sqlx::query_as(const_str::concat!(SELECT, " AND f.id=ANY($1)"))
        .bind(ids)
        .fetch_all(db)
        .await?;
    for f in files {
        let visible = if let Some(remote) = &app.0.drive.remote {
            remote.stat(f.id).await? == Some(f.size)
        } else {
            blob::open(&app.0.drive, &f).await.is_ok()
        };
        if visible {
            present.insert(f.id, f.size);
        }
    }
    Ok(present)
}

pub(crate) async fn download(
    db: &mut PgConnection,
    app: &Application,
    project: i64,
    version: i64,
    id: i64,
    headers: HeaderMap,
) -> Result<Response> {
    let f: File=sqlx::query_as(const_str::concat!(SELECT, " AND f.id=$1 AND EXISTS(
         SELECT FROM project_version_file_refs r JOIN project_versions v ON v.id=r.version_id AND v.project_id=r.project_id
         WHERE r.project_id=$2 AND r.version_id=$3 AND r.file_id=f.id)"))
        .bind(id).bind(project).bind(version).fetch_optional(db).await?
        .ok_or(Problem::Request(StatusCode::NOT_FOUND,20250,"project_version_missing"))?;
    blob::download(&app.0.drive, f, headers).await
}

/// Rewrite only authenticated local attachment URLs in img elements. An
/// absent mapping leaves the node intact, including external image sources.
pub(crate) fn rewrite(
    store: &Store,
    body: &str,
    mut map: impl FnMut(i64, i64) -> Option<String>,
) -> Result<String> {
    if !body.contains('<') {
        return Ok(body.into());
    }
    rewrite_str(
        body,
        Settings {
            element_content_handlers: vec![element!("img", |el| {
                let src = el
                    .get_attribute("data-src")
                    .filter(|s| !s.is_empty())
                    .or_else(|| el.get_attribute("src"));
                if let Some((task, attachment)) =
                    src.as_deref().and_then(|s| store.roots.attachment(s))
                    && let Some(url) = map(task, attachment)
                {
                    el.remove_attribute("data-src");
                    el.remove_attribute("src");
                    el.set_attribute("src", &url)?;
                }
                Ok(())
            })],
            ..Settings::default()
        },
    )
    .map_err(|_| Problem::invalid())
}
