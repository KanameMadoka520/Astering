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
    let items = sqlx::query_scalar(const_str::concat!(
        SUMMARY,
        " ORDER BY sequence DESC LIMIT $2 OFFSET $3"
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
    sqlx::query_scalar(const_str::concat!(SUMMARY, " AND id=$2"))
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
    Ok(sqlx::query_scalar(const_str::concat!(
        SUMMARY,
        " AND created_by_id=$2 AND kind=$3 AND request_id=$4"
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
    let mut added = 0i64;
    let mut batch = Vec::new();
    let mut staged = 0;
    for entry in s.entries.values() {
        let n = entry.raw.len();
        if flush_before(batch.len(), staged, n) {
            added += append(db, p, version, &batch).await?;
            batch.clear();
            staged = 0;
        }
        staged += n;
        batch.push(entry);
    }
    if !batch.is_empty() {
        added += append(db, p, version, &batch).await?;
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

// A wide board contains many small layout records. Amortize SQL statements
// over these, without putting thousands of large descriptions into one query.
fn flush_before(rows: usize, bytes: usize, next: usize) -> bool {
    rows > 0 && (rows >= 4096 || bytes.saturating_add(next) > 2 * 1024 * 1024)
}

struct Objects {
    known: BTreeMap<String, i64>,
    hashes: Vec<String>,
    sizes: Vec<i64>,
    payloads: Vec<Vec<u8>>,
}

impl Objects {
    fn prepare(
        mut incoming: BTreeMap<String, Vec<u8>>,
        existing: Vec<(i64, String, i64, Vec<u8>)>,
    ) -> Result<Self> {
        let mut known = BTreeMap::new();
        for (id, hash, size, payload) in existing {
            let original = incoming.remove(&hash).ok_or(CORRUPT)?;
            if id <= 0
                || size != original.len() as i64
                || snapshot::expand(&payload, size)? != original
            {
                return Err(CORRUPT);
            }
            known.insert(hash, id);
        }
        let count = incoming.len();
        let mut objects = Self {
            known,
            hashes: Vec::with_capacity(count),
            sizes: Vec::with_capacity(count),
            payloads: Vec::with_capacity(count),
        };
        for (hash, raw) in incoming {
            objects.hashes.push(hash);
            objects.sizes.push(raw.len() as i64);
            objects.payloads.push(snapshot::compress(&raw)?);
        }
        Ok(objects)
    }

    async fn persist(&mut self, db: &mut PgConnection, project: i64) -> Result<i64> {
        if self.hashes.is_empty() {
            return Ok(0);
        }
        let rows: Vec<(i64,String,i32)> = sqlx::query_as(
            "INSERT INTO project_version_objects(project_id,hash,encoding,content_bytes,payload)
            SELECT $1,x.hash,'gzip',x.size,x.payload FROM unnest($2::text[],$3::bigint[],$4::bytea[]) AS x(hash,size,payload)
            RETURNING id,hash,octet_length(payload)")
            .bind(project).bind(&self.hashes).bind(&self.sizes).bind(&self.payloads)
            .fetch_all(db).await?;
        if rows.len() != self.hashes.len() {
            return Err(CORRUPT);
        }
        let mut bytes = 0;
        for (id, hash, n) in rows {
            if id <= 0 || n <= 0 || self.known.insert(hash, id).is_some() {
                return Err(CORRUPT);
            }
            bytes += i64::from(n);
        }
        Ok(bytes)
    }
}

async fn append(db: &mut PgConnection, p: i64, v: i64, batch: &[&Entry]) -> Result<i64> {
    let hashes: Vec<_> = batch.iter().map(|e| e.hash.as_str()).collect();
    let existing = sqlx::query_as(
        "SELECT id,hash,content_bytes,payload FROM project_version_objects WHERE project_id=$1 AND hash=ANY($2) AND encoding='gzip'")
        .bind(p).bind(&hashes).fetch_all(&mut *db).await?;
    let raw = batch
        .iter()
        .map(|e| (e.hash.clone(), e.raw.clone()))
        .collect();
    let mut objects = tokio::task::spawn_blocking(move || Objects::prepare(raw, existing))
        .await
        .map_err(|_| CORRUPT)??;
    let bytes = objects.persist(db, p).await?;
    // Only IDs verified against this project's bytes in this transaction
    // are eligible. Resolve by hash, never by the order of RETURNING rows.
    let ids = hashes
        .iter()
        .map(|h| objects.known.get(*h).copied().ok_or(CORRUPT))
        .collect::<Result<Vec<_>>>()?;
    let inserted = sqlx::query(
        "INSERT INTO project_version_entities(version_id,kind,entity_id,object_id,hash,title)
        SELECT $1,x.kind,x.entity_id,x.object_id,x.hash,x.title FROM
        unnest($2::bigint[],$3::text[],$4::text[],$5::text[],$6::text[]) AS x(object_id,hash,kind,entity_id,title)",
    )
    .bind(v)
    .bind(&ids)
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

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn large_object_gets_a_dedicated_batch() {
        assert!(!flush_before(0, 0, usize::MAX));
        assert!(flush_before(1, 1, 2 * 1024 * 1024));
        assert!(flush_before(1, usize::MAX, 1));
        assert!(flush_before(4096, 4096, 1));
        assert!(!flush_before(4095, 4095, 1));
    }

    #[test]
    fn reuse_requires_matching_content_and_project_object_id() {
        let entries =
            BTreeMap::from([("a".into(), b"one".to_vec()), ("b".into(), b"two".to_vec())]);
        let existing = (8, "b".to_string(), 3, snapshot::compress(b"two").unwrap());
        let known = Objects::prepare(entries.clone(), vec![existing.clone()]).unwrap();
        assert_eq!(known.known["b"], 8);
        assert_eq!(known.hashes, ["a"]);
        assert_eq!(known.sizes, [3]);
        assert_eq!(snapshot::expand(&known.payloads[0], 3).unwrap(), b"one");
        assert!(Objects::prepare(entries.clone(), vec![existing.clone(), existing]).is_err());
        for (id, data) in [(0, b"two"), (1, b"one")] {
            assert!(
                Objects::prepare(
                    entries.clone(),
                    vec![(id, "b".into(), 3, snapshot::compress(data).unwrap())]
                )
                .is_err()
            );
        }
    }
}
