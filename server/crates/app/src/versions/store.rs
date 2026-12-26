//! Append-only history under the project gate. UNNEST keeps trips proportional
//! to batches rather than tasks. Deletion never removes an original file.
use super::*;

const SUMMARY:&str="SELECT json_build_object(
    'id',id,'project_id',project_id,'name',name,'kind',kind,'sequence',sequence,
    'restored_from_version_id',restored_from_version_id,'content_hash',content_hash,
    'schema_version',schema_version,'created',created::timestamptz,
    'created_by',json_build_object('id',created_by_id,'name',creator_name,'username',creator_username),
    'task_count',task_count,'view_count',view_count,'bucket_count',bucket_count,'attachment_count',attachment_count,
    'file_count',file_count,'referenced_file_bytes',referenced_file_bytes,'content_bytes',content_bytes,
    'new_object_bytes',new_object_bytes) FROM project_versions WHERE project_id=$1";

pub(super) async fn list(db: &mut PgConnection, p: i64, page: &Page) -> Result<(Vec<Value>, i64)> {
    let total = sqlx::query_scalar("SELECT count(*) FROM project_versions WHERE project_id=$1")
        .bind(p)
        .fetch_one(&mut *db)
        .await?;
    let items = sqlx::query_scalar(&format!(
        "{SUMMARY} ORDER BY sequence DESC LIMIT $2 OFFSET $3"
    ))
    .bind(p)
    .bind(page.size)
    .bind(page.offset)
    .fetch_all(db)
    .await?;
    Ok((items, total))
}

pub(super) async fn metadata(db: &mut PgConnection, p: i64, v: i64) -> Result<Value> {
    if v < 1 {
        return Err(INVALID);
    }
    sqlx::query_scalar(&format!("{SUMMARY} AND id=$2"))
        .bind(p)
        .bind(v)
        .fetch_optional(db)
        .await?
        .ok_or(MISSING)
}

pub(super) async fn previous(
    db: &mut PgConnection,
    p: i64,
    uid: i64,
    kind: &str,
    key: &str,
) -> Result<Option<Value>> {
    Ok(sqlx::query_scalar(&format!(
        "{SUMMARY} AND created_by_id=$2 AND kind=$3 AND request_id=$4"
    ))
    .bind(p)
    .bind(uid)
    .bind(kind)
    .bind(key)
    .fetch_optional(db)
    .await?)
}

pub(super) struct Label<'a> {
    pub name: &'a str,
    pub kind: &'a str,
    pub request: &'a str,
    pub source: i64,
    pub user: i64,
}

pub(super) async fn save(
    app: &Application,
    db: &mut PgConnection,
    s: &Snapshot,
    label: Label<'_>,
) -> Result<Value> {
    let p = s.project;
    let files: Vec<i64> = s.files.iter().copied().collect();
    let originals = history::inspect(db, app, &files, true).await?;
    if originals.len() != files.len() {
        return Err(FILE_MISSING);
    }
    let referenced = originals
        .values()
        .try_fold(0i64, |sum, &n| sum.checked_add(n))
        .ok_or(INVALID)?;
    let sequence:i64=sqlx::query_scalar("INSERT INTO project_version_counters(project_id,sequence)
        SELECT $1,1+coalesce(max(sequence),0) FROM project_versions WHERE project_id=$1
        ON CONFLICT(project_id) DO UPDATE SET sequence=project_version_counters.sequence+1 RETURNING sequence")
        .bind(p).fetch_one(&mut *db).await?;
    let version:i64=sqlx::query_scalar("INSERT INTO project_versions(project_id,sequence,name,kind,
        restored_from_version_id,content_hash,schema_version,created,created_by_id,creator_username,
        creator_name,request_id,task_count,view_count,bucket_count,attachment_count,file_count,
        referenced_file_bytes,content_bytes,new_object_bytes)
        SELECT $1,$2,$3,$4,$5,$6,1,clock_timestamp(),$7,coalesce(u.username,''),coalesce(u.name,''),
        $8,$9,$10,$11,$12,$13,$14,$15,0 FROM (SELECT $7::bigint AS uid) who LEFT JOIN users u ON u.id=who.uid
        WHERE who.uid=0 OR u.id IS NOT NULL RETURNING id")
        .bind(p).bind(sequence).bind(label.name).bind(label.kind).bind(label.source).bind(&s.hash)
        .bind(label.user).bind(label.request).bind(s.tasks.len() as i64).bind(s.kinds("view").count() as i64)
        .bind(s.kinds("bucket").count() as i64).bind(s.kinds("attachment").count() as i64).bind(files.len() as i64)
        .bind(referenced).bind(s.bytes).fetch_optional(&mut *db).await?.ok_or_else(Problem::denied)?;
    let refs: Vec<_> = s.entries.values().collect();
    let mut added = 0i64;
    for batch in refs.chunks(512) {
        added += append(db, p, version, batch).await?;
    }
    sqlx::query("UPDATE project_versions SET new_object_bytes=$1 WHERE id=$2")
        .bind(added)
        .bind(version)
        .execute(&mut *db)
        .await?;
    sqlx::query("INSERT INTO project_version_file_refs(project_id,version_id,file_id) SELECT $1,$2,unnest($3::bigint[])")
        .bind(p).bind(version).bind(files).execute(&mut *db).await?;
    sqlx::query("INSERT INTO project_version_task_refs(project_id,version_id,task_id) SELECT $1,$2,unnest($3::bigint[])")
        .bind(p).bind(version).bind(s.tasks.iter().copied().collect::<Vec<_>>()).execute(&mut *db).await?;
    metadata(db, p, version).await
}

async fn append(db: &mut PgConnection, p: i64, v: i64, batch: &[&Entry]) -> Result<i64> {
    let hashes: Vec<_> = batch.iter().map(|e| e.hash.as_str()).collect();
    let existing:Vec<(String,i64,Vec<u8>)>=sqlx::query_as(
        "SELECT hash,content_bytes,payload FROM project_version_objects WHERE project_id=$1 AND hash=ANY($2) AND encoding='gzip'")
        .bind(p).bind(&hashes).fetch_all(&mut *db).await?;
    let mut batch_raw: BTreeMap<_, _> = batch
        .iter()
        .map(|e| (e.hash.clone(), e.raw.clone()))
        .collect();
    let (keys, lengths, payloads) = tokio::task::spawn_blocking(move || {
        for (hash, size, payload) in existing {
            let original = batch_raw.remove(&hash).ok_or(CORRUPT)?;
            if size != original.len() as i64 || snapshot::expand(&payload, size)? != original {
                return Err(CORRUPT);
            }
        }
        let (mut keys, mut lengths, mut payloads) = (Vec::new(), Vec::new(), Vec::new());
        for (hash, raw) in batch_raw {
            keys.push(hash);
            lengths.push(raw.len() as i64);
            payloads.push(snapshot::compress(&raw)?);
        }
        Ok::<_, Problem>((keys, lengths, payloads))
    })
    .await
    .map_err(|_| CORRUPT)??;
    let mut bytes = 0;
    if !keys.is_empty() {
        bytes=sqlx::query_scalar("WITH added AS (
            INSERT INTO project_version_objects(project_id,hash,encoding,content_bytes,payload)
            SELECT $1,x.hash,'gzip',x.size,x.payload FROM unnest($2::text[],$3::bigint[],$4::bytea[]) AS x(hash,size,payload)
            RETURNING octet_length(payload) AS bytes) SELECT coalesce(sum(bytes),0) FROM added")
            .bind(p).bind(keys).bind(lengths).bind(payloads).fetch_one(&mut *db).await?;
    }
    let inserted = sqlx::query(
        "INSERT INTO project_version_entities(version_id,kind,entity_id,object_id,hash,title)
        SELECT $1,x.kind,x.entity_id,o.id,x.hash,x.title FROM
        unnest($3::text[],$4::text[],$5::text[],$6::text[]) AS x(hash,kind,entity_id,title)
        JOIN project_version_objects o ON o.project_id=$2 AND o.hash=x.hash AND o.encoding='gzip'",
    )
    .bind(v)
    .bind(p)
    .bind(&hashes)
    .bind(batch.iter().map(|e| e.kind.as_str()).collect::<Vec<_>>())
    .bind(batch.iter().map(|e| e.id.as_str()).collect::<Vec<_>>())
    .bind(batch.iter().map(|e| e.title.as_str()).collect::<Vec<_>>())
    .execute(db)
    .await?
    .rows_affected();
    if inserted != batch.len() as u64 {
        return Err(CORRUPT);
    }
    Ok(bytes)
}

pub(super) async fn remove(db: &mut PgConnection, p: i64, v: i64) -> Result<Vec<i64>> {
    let removed = sqlx::query("DELETE FROM project_versions WHERE project_id=$1 AND id=$2")
        .bind(p)
        .bind(v)
        .execute(&mut *db)
        .await?;
    if removed.rows_affected() != 1 {
        return Err(MISSING);
    }
    sqlx::query("DELETE FROM project_version_task_refs WHERE project_id=$1 AND version_id=$2")
        .bind(p)
        .bind(v)
        .execute(&mut *db)
        .await?;
    // A snapshot can outlive both an uploader and the live task attachment.
    // Return only formerly managed objects. Never infer ownership from a
    // possibly stale numeric identifier in an imported manifest.
    let released = sqlx::query_scalar("WITH refs AS (
        DELETE FROM project_version_file_refs WHERE project_id=$1 AND version_id=$2 RETURNING file_id)
        SELECT DISTINCT r.file_id FROM refs r LEFT JOIN drive_files d ON d.file_id=r.file_id
        WHERE (d.owner_id>0 AND NOT EXISTS(SELECT FROM users WHERE id=d.owner_id))
           OR (d.file_id IS NULL AND EXISTS(SELECT FROM unsplash_photos WHERE file_id=r.file_id))")
        .bind(p).bind(v).fetch_all(&mut *db).await?;
    let ids: Vec<i64> = sqlx::query_scalar(
        "DELETE FROM project_version_entities WHERE version_id=$1 RETURNING object_id",
    )
    .bind(v)
    .fetch_all(&mut *db)
    .await?;
    sqlx::query(
        "DELETE FROM project_version_objects o WHERE o.project_id=$1 AND o.id=ANY($2)
        AND NOT EXISTS(SELECT FROM project_version_entities e WHERE e.object_id=o.id)",
    )
    .bind(p)
    .bind(ids)
    .execute(db)
    .await?;
    Ok(released)
}
