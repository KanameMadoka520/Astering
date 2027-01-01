//! Rehearse on an isolated, quiescent copy. Database reads share one snapshot.
//! Files are immutable originals. No DDL, application runtime or job workers.
use super::{CHANGES, COLUMNS, Check, Config, PgConnection};
use crate::drive::maintenance;
use serde::Serialize;
use serde_json::json;
use sha2::{Digest, Sha256};
use std::collections::BTreeMap;
use std::os::unix::fs::MetadataExt;
use std::path::Path;
const READ: &str = "Could not complete read-only inspection. No migration applied";
const FAIL: &str = "Review migration audit findings before continuing. No migration applied";

mod database;

#[derive(Default, Serialize)]
struct Originals {
    checked: u64,
    bytes: u64,
    unreadable: u64,
    manifest_sha256: Option<String>,
}

fn local(root: &Path, id: i64, size: i64) -> Option<Sha256> {
    let (mut file, before) = crate::drive::original(root, id, size).ok()?;
    let mut hash = Sha256::new();
    let n = std::io::copy(
        &mut std::io::Read::take(&mut file, size as u64 + 1),
        &mut hash,
    )
    .ok()?;
    let (_, after) = crate::drive::original(root, id, size).ok()?;
    (n == size as u64
        && before.dev() == after.dev()
        && before.ino() == after.ino()
        && before.ctime() == after.ctime()
        && before.ctime_nsec() == after.ctime_nsec())
    .then_some(hash)
}
async fn originals(
    db: &mut PgConnection,
    root: &Path,
    remote: Option<maintenance::Originals>,
) -> Check<Originals> {
    let mut report = Originals::default();
    let mut digest = Sha256::new();
    let mut cursor = None;
    loop {
        let batch = sqlx::query_as::<_, (i64, i64)>(
            "SELECT id,size FROM files WHERE ($1::bigint IS NULL OR id>$1) ORDER BY id LIMIT 256",
        )
        .bind(cursor)
        .fetch_all(&mut *db)
        .await
        .map_err(|_| READ)?;
        if batch.is_empty() {
            break;
        }
        for (id, size) in batch {
            cursor = Some(id);
            let hash = if id < 1 || size < 0 {
                None
            } else if let Some(remote) = &remote {
                let mut out = Sha256::new();
                remote
                    .copy_to(id, size, false, &mut out)
                    .await
                    .ok()
                    .map(|()| out)
            } else {
                let root = root.to_owned();
                tokio::task::spawn_blocking(move || local(&root, id, size))
                    .await
                    .map_err(|_| READ)?
            };
            if let Some(hash) = hash {
                report.checked += 1;
                report.bytes = report.bytes.checked_add(size as u64).ok_or(READ)?;
                digest.update(id.to_be_bytes());
                digest.update(size.to_be_bytes());
                digest.update(hash.finalize());
            } else {
                report.unreadable += 1
            }
        }
    }
    if report.unreadable == 0 {
        report.manifest_sha256 = Some(format!("{:x}", digest.finalize()));
    }
    Ok(report)
}

pub(super) async fn run(
    cfg: &Config,
    db: &mut PgConnection,
    applied: usize,
    objects: bool,
) -> Check<()> {
    let remote = maintenance::remote(&cfg.files)?;
    if remote.is_some() != objects {
        return Err(
            "Use migrate audit for local files or migrate audit-objects to explicitly read an isolated object store",
        );
    }
    let db_manifest = database::inspect(db).await?;
    let mut checks = sqlx::query_as::<_, (String, i64)>(include_str!("checks.sql"))
        .fetch_all(&mut *db)
        .await
        .map_err(|_| READ)?
        .into_iter()
        .collect::<BTreeMap<_, _>>();
    if applied >= 16 {
        let invalid=sqlx::query_scalar::<_,i64>("SELECT count(*) FROM aster_note_organizations o
            WHERE NOT EXISTS (SELECT FROM aster_notes n WHERE n.id=o.note_id AND
                (n.owner_id=o.owner_id OR EXISTS (SELECT FROM astering_note_members m WHERE m.note_id=n.id AND m.user_id=o.owner_id AND m.role='editor')))")
            .fetch_one(&mut *db).await.map_err(|_| READ)?;
        checks.insert("invalid_note_job_owners".into(), invalid);
    }
    if applied >= 17 {
        let invalid = sqlx::query_scalar::<_, i64>(
            "SELECT count(*) FROM (SELECT p.entry_id FROM astering_wellness_photos p
             JOIN astering_wellness_entries e ON e.id=p.entry_id GROUP BY p.entry_id
             HAVING bool_or(e.kind='water') OR min(position)<>0 OR max(position)<>count(*)-1) broken"
        ).fetch_one(&mut *db).await.map_err(|_| READ)?;
        checks.insert("invalid_wellness_galleries".into(), invalid);
    }
    if applied >= 19 {
        let invalid = sqlx::query_scalar::<_, i64>(
            "SELECT count(*) FROM astering_wellness_photos p
             JOIN astering_wellness_entries e ON e.id=p.entry_id
             LEFT JOIN drive_files d ON d.file_id=p.file_id
             LEFT JOIN files f ON f.id=p.file_id
             WHERE d.owner_id IS DISTINCT FROM e.owner_id OR f.created_by_id IS DISTINCT FROM e.owner_id
                OR d.purging OR d.trashed_at>TIMESTAMP '1971-01-01' OR d.origin_kind<>'wellness'
                OR f.size NOT BETWEEN 1 AND 31457280"
        ).fetch_one(&mut *db).await.map_err(|_| READ)?;
        checks.insert("invalid_wellness_originals".into(), invalid);
    }
    let damaged_versions = crate::versions::audit_versions(db)
        .await
        .map_err(|_| READ)?;
    let originals = originals(db, &cfg.files, remote).await?;
    let owners = sqlx::query_scalar("SELECT id FROM users WHERE id>0")
        .fetch_all(&mut *db)
        .await
        .map_err(|_| READ)?;
    let (base, secret) = (cfg.files.clone(), cfg.secret.clone());
    let archive = tokio::task::spawn_blocking(move || {
        astering_conversations::inspect_archive(&base, &secret, &owners)
    })
    .await
    .map_err(|_| READ)?
    .map_err(|_| "Cannot read private archive directory")?;
    let clean = originals.unreadable == 0
        && archive.clean()
        && damaged_versions == 0
        && checks.values().all(|n| *n == 0);
    println!(
        "{}",
        json!({"format":1,"base":".81","applied":applied,"available":CHANGES.len(),
        "rows":db_manifest.rows,"records_sha256":db_manifest.records_sha256,
        "sequences":db_manifest.sequences,"sequences_sha256":db_manifest.sequences_sha256,"originals":originals,"private":archive,"findings":checks,
        "damaged_versions":damaged_versions,"clean":clean})
    );
    clean.then_some(()).ok_or(FAIL)
}
