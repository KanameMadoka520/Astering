use super::*;
use flate2::{Compression, read::MultiGzDecoder, write::GzEncoder};
use futures_util::TryStreamExt;
use sha2::{Digest, Sha256};
use std::io::{Read, Write};

pub(super) fn digest(raw: &[u8]) -> String {
    format!("{:x}", Sha256::digest(raw))
}
fn object_hash(kind: &str, raw: &[u8]) -> String {
    format!(
        "{:x}",
        Sha256::new()
            .chain_update(kind)
            .chain_update([0])
            .chain_update(raw)
            .finalize()
    )
}

pub(super) struct Entry {
    pub kind: String,
    pub id: String,
    pub title: String,
    pub hash: String,
    pub raw: Vec<u8>,
}
impl Entry {
    pub fn number(&self) -> Result<i64> {
        positive(&self.id).ok_or(CORRUPT)
    }
    pub fn value(&self) -> Result<Value> {
        serde_json::from_slice(&self.raw).map_err(|_| CORRUPT)
    }
    pub fn key(&self) -> String {
        format!("{}/{}", self.kind, self.id)
    }
    fn validate(&self, p: i64) -> Result<()> {
        // The entity's primary and project IDs must agree with the manifest,
        // even for old rows copied from a damaged installation.
        let v = self.value()?;
        let key = match self.kind.as_str() {
            "project" => p.to_string(),
            "announcement" => v["project_id"].to_string(),
            "routine" => v["task_id"].to_string(),
            "reminder" => self.number()?.to_string(),
            "position" => format!("{}:{}", v["task_id"], v["view_id"]),
            "label" | "assignee" => format!("{}:{}", v["task_id"], v["other_id"]),
            "relation" => format!(
                "{}:{}:{}",
                v["task_id"],
                v["other_id"],
                v["relation_kind"].as_str().ok_or(CORRUPT)?
            ),
            _ => v["id"].to_string(),
        };
        if key != self.id || v.get("project_id").is_some_and(|id| id != p) {
            return Err(CORRUPT);
        }
        Ok(())
    }
}

pub(super) fn positive(s: &str) -> Option<i64> {
    s.parse().ok().filter(|x| *x > 0)
}

#[derive(Default)]
pub(super) struct Snapshot {
    pub project: i64,
    pub entries: BTreeMap<String, Entry>,
    pub hash: String,
    pub files: BTreeSet<i64>,
    pub tasks: BTreeSet<i64>,
    pub bytes: i64,
}
impl Snapshot {
    pub fn kinds<'a>(&'a self, kind: &str) -> impl Iterator<Item = &'a Entry> {
        self.entries
            .range(format!("{kind}/")..format!("{kind}0"))
            .map(|(_, e)| e)
    }
    pub fn ids(&self, kind: &str) -> Result<Vec<i64>> {
        self.kinds(kind).map(Entry::number).collect()
    }
    pub fn project_data(&self) -> Result<Value> {
        self.entries
            .get(&format!("project/{}", self.project))
            .ok_or(CORRUPT)?
            .value()
    }
    fn add(&mut self, entry: Entry) -> Result<()> {
        match entry.kind.as_str() {
            "project" => {
                let file = entry.value()?["background_file_id"]
                    .as_i64()
                    .ok_or(CORRUPT)?;
                if file > 0 {
                    self.files.insert(file);
                }
            }
            "task" => {
                self.tasks.insert(entry.number()?);
            }
            "attachment" => {
                self.files.insert(
                    entry.value()?["file_id"]
                        .as_i64()
                        .filter(|x| *x > 0)
                        .ok_or(CORRUPT)?,
                );
            }
            _ => {}
        }
        let key = entry.key();
        if let Some(previous) = self.entries.get(&key) {
            // Older clients could insert the same label or assignee twice.
            if previous.hash == entry.hash {
                return Ok(());
            }
            return Err(CORRUPT);
        }
        self.bytes = self
            .bytes
            .checked_add(entry.raw.len() as i64)
            .ok_or(CORRUPT)?;
        if self.bytes > MAX_BYTES || self.entries.len() >= MAX_ENTITIES {
            return Err(TOO_LARGE);
        }
        self.entries.insert(key, entry);
        Ok(())
    }
    fn seal(&mut self) -> Result<()> {
        if !self
            .entries
            .contains_key(&format!("project/{}", self.project))
        {
            return Err(CORRUPT);
        }
        let mut hash = Sha256::new();
        hash.update(b"astering-project-version:1\n");
        for (key, e) in &self.entries {
            hash.update(key);
            hash.update([0]);
            hash.update(&e.hash);
            hash.update(b"\n");
        }
        self.hash = format!("{:x}", hash.finalize());
        Ok(())
    }
}

const CURRENT: &str = include_str!("current.sql");
/// The same scoped projection supports point reads and complete captures.
/// SQL fragments and kind names are compile-time constants, never user input.
pub(super) async fn capture(
    db: &mut PgConnection,
    p: i64,
    only: Option<(&str, &str)>,
) -> Result<Snapshot> {
    let mut snapshot = Snapshot {
        project: p,
        ..Default::default()
    };
    let (parent, needle) = match only {
        Some((_, key)) => (
            positive(key.split(':').next().unwrap_or_default()).ok_or(INVALID)?,
            key,
        ),
        None => (0, ""),
    };
    for block in CURRENT.split("-- ").skip(1) {
        let (kind, columns) = block.split_once('\n').ok_or(CORRUPT)?;
        if only.is_some_and(|(k, _)| k != kind) {
            continue;
        }
        // columns is one SELECT from the built-in CURRENT catalogue.
        let mut sql = sqlx::QueryBuilder::<sqlx::Postgres>::new(
            "SELECT r.key::text,(to_jsonb(r)-'key')::text FROM (",
        );
        let mut rows = sql
            .push(columns)
            .push(") r WHERE ($3='' OR r.key::text=$3)")
            .build_query_as::<(String, String)>()
            .bind(p)
            .bind(parent)
            .bind(needle)
            .fetch(&mut *db);
        while let Some((id, json)) = rows.try_next().await? {
            if json.len() > MAX_BYTES as usize {
                return Err(TOO_LARGE);
            }
            let raw = codec::canonical(kind, json.as_bytes()).map_err(|_| {
                if kind == "attachment" {
                    FILE_MISSING
                } else {
                    CORRUPT
                }
            })?;
            let title = if matches!(
                kind,
                "project" | "task" | "view" | "bucket" | "announcement" | "attachment"
            ) {
                let item: Value = serde_json::from_slice(&raw).map_err(|_| CORRUPT)?;
                let key = if kind == "attachment" {
                    "name"
                } else {
                    "title"
                };
                item[key].as_str().unwrap_or_default().into()
            } else {
                String::new()
            };
            snapshot.add(Entry {
                kind: kind.into(),
                id,
                title,
                hash: object_hash(kind, &raw),
                raw,
            })?;
        }
    }
    if only.is_none() {
        snapshot.seal()?;
    }
    Ok(snapshot)
}

#[derive(sqlx::FromRow)]
struct Stored {
    kind: String,
    entity_id: String,
    title: String,
    hash: String,
    payload: Option<Vec<u8>>,
    content_bytes: Option<i64>,
}
/// A stored object can have the right database key but a truncated stream
/// after a failed migration. Validate its exact length and gzip CRC both on
/// restore and before letting another version reuse the object.
pub(super) fn expand(payload: &[u8], size: i64) -> Result<Vec<u8>> {
    if !(1..=MAX_BYTES).contains(&size) {
        return Err(CORRUPT);
    }
    let mut raw = Vec::new();
    MultiGzDecoder::new(payload)
        .take(size as u64 + 1)
        .read_to_end(&mut raw)
        .map_err(|_| CORRUPT)?;
    if raw.len() != size as usize {
        return Err(CORRUPT);
    }
    Ok(raw)
}
impl Stored {
    fn decode(self, p: i64) -> Result<Entry> {
        let raw = expand(
            self.payload.as_deref().ok_or(CORRUPT)?,
            self.content_bytes.ok_or(CORRUPT)?,
        )?;
        if object_hash(&self.kind, &raw) != self.hash || codec::canonical(&self.kind, &raw)? != raw
        {
            return Err(CORRUPT);
        }
        let e = Entry {
            kind: self.kind,
            id: self.entity_id,
            title: self.title,
            hash: self.hash,
            raw,
        };
        e.validate(p)?;
        Ok(e)
    }
}
// A freshly imported project can have tens of thousands of objects before
// ANALYZE sees a single one. Join on the globally unique key only. Filtering
// objects by project first can lead to rescanning the entire project once per
// entity when the estimated project cardinality is one. Validate all bindings
// in the projection so an invalid reference still fails closed, not silently
// disappearing in an inner join. Never return another project's payload.
const OBJECTS: &str = "SELECT e.kind,e.entity_id,coalesce(e.title,'') title,e.hash,
    CASE WHEN o.project_id=$1 AND o.hash=e.hash AND o.encoding='gzip'
        AND o.content_bytes BETWEEN 1 AND 268435456 THEN o.payload END AS payload,
    o.content_bytes
    FROM project_version_entities e LEFT JOIN project_version_objects o ON o.id=e.object_id
    WHERE e.version_id=$2";
pub(super) async fn load(
    db: &mut PgConnection,
    p: i64,
    v: i64,
    expected: &str,
    only: Option<(&str, &[String])>,
) -> Result<Snapshot> {
    let mut saved = Snapshot {
        project: p,
        ..Default::default()
    };
    let (kind, key) = only.unwrap_or(("", &[]));
    const SAVED: &str = const_str::concat!(
        OBJECTS,
        " AND ($3='' OR (e.kind=$3 AND e.entity_id=ANY($4)))"
    );
    let mut rows = sqlx::query_as::<_, Stored>(SAVED)
        .bind(p)
        .bind(v)
        .bind(kind)
        .bind(key)
        .fetch(&mut *db);
    let mut batch = Vec::new();
    let mut bytes = 0;
    loop {
        let item = rows.try_next().await?;
        let end = item.is_none();
        if let Some(object) = item {
            bytes += object
                .content_bytes
                .filter(|s| (1..=MAX_BYTES).contains(s))
                .ok_or(CORRUPT)?;
            if saved.bytes + bytes > MAX_BYTES {
                return Err(TOO_LARGE);
            }
            batch.push(object);
        }
        if batch.len() >= 512 || bytes > 1024 * 1024 || end {
            let pending = std::mem::take(&mut batch);
            let decoded = tokio::task::spawn_blocking(move || {
                pending
                    .into_iter()
                    .map(|o| o.decode(p))
                    .collect::<Result<Vec<_>>>()
            })
            .await
            .map_err(|_| CORRUPT)??;
            for entry in decoded {
                saved.add(entry)?;
            }
            bytes = 0;
        }
        if end {
            break;
        }
    }
    drop(rows);
    if only.is_none() {
        saved.seal()?;
        if saved.hash != expected {
            return Err(CORRUPT);
        }
        let refs=sqlx::query_scalar::<_,i64>("SELECT file_id FROM project_version_file_refs WHERE project_id=$1 AND version_id=$2 ORDER BY file_id")
            .bind(p).bind(v).fetch_all(&mut *db).await?;
        let tasks=sqlx::query_scalar::<_,i64>("SELECT task_id FROM project_version_task_refs WHERE project_id=$1 AND version_id=$2 ORDER BY task_id")
            .bind(p).bind(v).fetch_all(db).await?;
        if !saved.files.iter().eq(&refs) || !saved.tasks.iter().eq(&tasks) {
            return Err(CORRUPT);
        }
    }
    Ok(saved)
}

pub(super) fn compress(raw: &[u8]) -> Result<Vec<u8>> {
    let mut encoder = GzEncoder::new(Vec::new(), Compression::fast());
    encoder.write_all(raw).map_err(|_| CORRUPT)?;
    encoder.finish().map_err(|_| CORRUPT)
}

/// Replay the same full-graph validation as restore, one version at a time.
/// The caller holds a repeatable, read-only snapshot. A failed SQL statement
/// also invalidates the next query, so no database failure can count as clean.
pub(crate) async fn audit(db: &mut PgConnection) -> std::result::Result<u64, sqlx::Error> {
    let mut invalid = 0;
    let mut cursor = None;
    loop {
        let versions = sqlx::query_as::<_, (i64, i64, i32, String)>(
            "SELECT id,project_id,schema_version,content_hash FROM project_versions
             WHERE ($1::bigint IS NULL OR id>$1) ORDER BY id LIMIT 128",
        )
        .bind(cursor)
        .fetch_all(&mut *db)
        .await?;
        if versions.is_empty() {
            return Ok(invalid);
        }
        for (id, p, schema, hash) in versions {
            cursor = Some(id);
            if id <= 0 || p <= 0 || schema != 1 || load(db, p, id, &hash, None).await.is_err() {
                invalid += 1;
            }
        }
    }
}
