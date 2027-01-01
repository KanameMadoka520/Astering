use super::*;
use rustix::fs::{CWD, RenameFlags, renameat_with};
use std::fs::{self, OpenOptions};
use std::os::unix::fs::{OpenOptionsExt, PermissionsExt};
use zip::ZipArchive;

const LIMIT: u64 = 1024 * 1024 * 1024 * 1024;
type Archive = ZipArchive<File>;

pub(super) fn safe(name: &str) -> bool {
    name.len() <= 4096
        && !name.contains(['\0', '\\', ':'])
        && name.split('/').count() <= 64
        && name.split('/').all(|part| !matches!(part, "" | "." | ".."))
}

pub(super) fn inspect(zip: &mut Archive) -> Outcome<Option<Manifest>> {
    if zip.len() > 1_000_000 {
        return Err(INVALID);
    }
    let mut names = BTreeSet::new();
    let mut remaining = LIMIT;
    for index in 0..zip.len() {
        let item = zip.by_index(index)?;
        let name = std::str::from_utf8(item.name_raw()).map_err(|_| INVALID)?;
        if item.name() != name
            || !safe(name)
            || item.is_symlink()
            || item.is_dir()
            || item.encrypted()
            || !names.insert(name.to_owned())
        {
            return Err(INVALID);
        }
        remaining = remaining.checked_sub(item.size()).ok_or(INVALID)?;
    }
    if zip.by_name("VERSION")?.size() > 96 {
        return Err(INVALID);
    }
    let mut version = String::new();
    zip.by_name("VERSION")?
        .take(128)
        .read_to_string(&mut version)?;
    names.remove("VERSION");
    if names.remove("MANIFEST.json") {
        if zip.by_name("MANIFEST.json")?.size() > 64 * 1024 * 1024 - 1 {
            return Err(INVALID);
        }
        let manifest: Manifest =
            serde_json::from_reader(zip.by_name("MANIFEST.json")?.take(64 * 1024 * 1024))?;
        // The last pre-Drive meal archive contains inline photos. Restore
        // that exact layout first, then let migrate up publish the originals.
        if version != env!("CARGO_PKG_VERSION") && !(version == "3.6.0" && manifest.revision == 18)
        {
            return Err(INVALID);
        }
        if manifest.format != FORMAT || names != manifest.entries.keys().cloned().collect() {
            return Err(INVALID);
        }
        for table in tables(manifest.revision)? {
            if !names.remove(&format!("records/{table}.copy")) {
                return Err(INVALID);
            }
        }
        if !names.iter().all(|n| n.starts_with("files/")) {
            return Err(INVALID);
        }
        Ok(Some(manifest))
    } else {
        if version.trim().trim_start_matches('v') != "2.7.1-aster.81" {
            return Err(Failure(
                "Expected an Astering .81 ZIP or a matching native archive",
            ));
        }
        for name in catalog().keys() {
            if !names.remove(&format!("database/{name}.json")) {
                return Err(INVALID);
            }
        }
        for name in names {
            if !matches!(
                name.as_str(),
                ".env" | "config.yaml" | "config.yml" | "config.json" | "config.toml"
            ) && !name.strip_prefix("files/").is_some_and(|s| {
                s.parse::<i64>()
                    .is_ok_and(|id| id > 0 && id.to_string() == s)
            }) {
                return Err(INVALID);
            }
        }
        Ok(None)
    }
}

async fn read_table(
    db: &mut PgConnection,
    zip: &mut Archive,
    manifest: &Manifest,
    name: &str,
) -> Outcome<()> {
    let path = format!("records/{name}.copy");
    let expected = manifest.entries.get(&path).ok_or(INVALID)?;
    let mut input = zip.by_name(&path)?;
    if input.size() != expected.bytes {
        return Err(INVALID);
    }
    let relation = relation(db, name).await?;
    let mut sink = db
        .copy_in_raw(&format!(
            "COPY {relation} FROM STDIN WITH (FORMAT text, ENCODING 'UTF8')"
        ))
        .await?;
    let mut hash = Hash::default();
    let mut buf = vec![0; 128 * 1024];
    loop {
        let n = input.read(&mut buf)?;
        if n == 0 {
            break;
        }
        hash.add(&buf[..n]);
        if hash.bytes > expected.bytes {
            let _ = sink.abort("bad record size").await;
            return Err(INVALID);
        }
        sink.send(&buf[..n]).await?;
    }
    if &hash.done() != expected {
        let _ = sink.abort("bad record checksum").await;
        return Err(INVALID);
    }
    sink.finish().await?;
    Ok(())
}

fn unpack(zip: &mut Archive, manifest: Option<&Manifest>, root: &Path) -> Outcome<()> {
    let mut remaining = LIMIT;
    for i in 0..zip.len() {
        let mut item = zip.by_index(i)?;
        let Some(rel) = item.name().strip_prefix("files/") else {
            continue;
        };
        if !safe(rel) {
            return Err(INVALID);
        }
        let dest = root.join(rel);
        let parent = dest.parent().ok_or(INVALID)?;
        fs::create_dir_all(parent)?;
        let mut file = OpenOptions::new()
            .write(true)
            .create_new(true)
            .mode(0o600)
            .open(dest.as_path())?;
        let mut hash = Hash::default();
        let mut buf = vec![0u8; 128 * 1024];
        loop {
            let n = item.read(&mut buf)?;
            if n == 0 {
                break;
            }
            remaining = remaining.checked_sub(n as u64).ok_or(INVALID)?;
            hash.add(&buf[..n]);
            if hash.bytes > item.size() {
                return Err(INVALID);
            }
            file.write_all(&buf[..n])?;
        }
        if hash.bytes != item.size()
            || manifest.is_some_and(|m| m.entries.get(item.name()) != Some(&hash.done()))
        {
            return Err(INVALID);
        }
        file.sync_all()?;
        File::open(parent)?.sync_all()?;
    }
    Ok(())
}

async fn install(
    db: &mut PgConnection,
    zip: &mut Archive,
    manifest: Option<&Manifest>,
) -> Outcome<()> {
    let ready: bool = sqlx::query_scalar(
        "SELECT pg_try_advisory_xact_lock(18311991,301) AND
       NOT EXISTS(SELECT FROM pg_class WHERE relnamespace='public'::regnamespace) AND
       NOT EXISTS(SELECT FROM pg_proc WHERE pronamespace='public'::regnamespace)",
    )
    .fetch_one(&mut *db)
    .await?;
    if !ready {
        return Err(Failure("Restore requires a separate empty public schema"));
    }
    schema::initialize(db).await.map_err(Failure)?;
    // The local DDL bootstrap inserts the reference identifiers. Only
    // replace that fresh seed, and validate every ID before committing.
    sqlx::query("DELETE FROM migration")
        .execute(&mut *db)
        .await?;
    // Load native COPY streams with added columns only after that revision
    // exists. Earlier backups must load their old layout before migrating.
    let revision = manifest.map_or(0, |m| m.revision);
    let extended: Vec<_> = [
        ("aster_notes", 16),
        ("aster_note_segments", 16),
        ("compass_revisions", 16),
        ("drive_files", 18),
    ]
    .into_iter()
    .filter_map(|(name, since)| (revision >= since).then_some(name))
    .collect();
    for (name, fields) in catalog() {
        if let Some(m) = manifest {
            if extended.contains(&name) {
                continue;
            }
            read_table(db, zip, m, name).await?;
        } else {
            let item = zip.by_name(&format!("database/{name}.json"))?;
            let limit = item.size() + 1;
            let mut input = item.take(limit);
            legacy::ingest(db, name, &fields, &mut input).await?;
            if input.limit() != 1 {
                return Err(INVALID);
            }
        }
    }
    schema::verify(db).await.map_err(Failure)?;
    if let Some(m) = manifest {
        if m.revision > 0 {
            schema::restore_revision(db, m.revision)
                .await
                .map_err(Failure)?;
            // Replace only the bootstrap cursors in this newly created DB.
            sqlx::raw_sql("DELETE FROM astering_reminder_state; DELETE FROM astering_overdue_state; DELETE FROM aster_totp_replay;").execute(&mut *db).await?;
            for table in extended {
                read_table(db, zip, m, table).await?;
            }
            for table in schema::data_tables(m.revision) {
                read_table(db, zip, m, table).await?;
            }
        }
        let sequences = inventory(db, m.revision).await?;
        if sequences.len() != m.sequences.len() {
            return Err(INVALID);
        }
        for seq in sequences {
            let (last, called) = m.sequences.get(&seq).ok_or(INVALID)?;
            sqlx::query("SELECT setval($1::regclass,$2,$3)")
                .bind(format!("public.{seq}"))
                .bind(*last)
                .bind(*called)
                .execute(&mut *db)
                .await?;
        }
    } else {
        for (name, fields) in catalog() {
            if fields.iter().any(|f| f.serial) {
                sqlx::QueryBuilder::<sqlx::Postgres>::new(
                    "SELECT setval($1::regclass,greatest(coalesce(max(id),0),1),coalesce(max(id),0)>0) FROM public.\""
                ).push(name).push('"').build()
                  .bind(format!("public.{name}_id_seq"))
                  .execute(&mut *db).await?;
            }
        }
    }
    if schema::inspect(db).await.map_err(Failure)? != manifest.map_or(0, |m| m.revision) {
        return Err(INVALID);
    }
    // COPY does not restore column distributions. Analyze the newly
    // installed application tables before publishing either the DB or files.
    // Names come from the compiled catalogue, never from the archive.
    for table in tables(manifest.map_or(0, |m| m.revision))? {
        if !ident(table) {
            return Err(INVALID);
        }
        sqlx::QueryBuilder::<sqlx::Postgres>::new("ANALYZE public.\"")
            .push(table)
            .push('"')
            .build()
            .execute(&mut *db)
            .await?;
    }
    Ok(())
}

pub(super) async fn run(cfg: &Config, opts: &[String]) -> Outcome<()> {
    let mut filename = None;
    let mut dry = false;
    let mut preserve = false;
    for opt in opts {
        match opt.as_str() {
            "--dry-run" if !dry => dry = true,
            "--preserve-config" if !preserve => preserve = true,
            name if !name.starts_with('-') && filename.is_none() => filename = Some(name),
            _ => return Err(Failure(USAGE)),
        }
    }
    if !preserve {
        return Err(Failure(
            "Use --preserve-config. Restore operator secrets separately",
        ));
    }
    let mut zip = ZipArchive::new(File::open(filename.ok_or(Failure(USAGE))?)?)?;
    let manifest = inspect(&mut zip)?;
    // A relative .81 S3 prefix is separate from the absolute staging path.
    let destination = std::path::absolute(&cfg.files)?;
    let root = &destination;
    let remote = crate::drive::maintenance::remote(root).map_err(Failure)?;
    if remote.is_none() && !cfg.files.is_absolute() {
        return Err(INVALID);
    }
    let parent = root.parent().ok_or(INVALID)?;
    if !root.is_absolute()
        || root.file_name().is_none()
        || parent.canonicalize()? != parent
        || root.try_exists()?
    {
        return Err(Failure(
            "Use a new absolute file root under a trusted existing parent",
        ));
    }
    let stage = tempfile::Builder::new()
        .prefix(".astering-restore-")
        .permissions(fs::Permissions::from_mode(0o700))
        .tempdir_in(parent)?;
    unpack(&mut zip, manifest.as_ref(), stage.path())?;
    let mut db = connect(cfg).await?;
    let mut tx = db.begin().await?;
    install(&mut tx, &mut zip, manifest.as_ref()).await?;
    let mut pending = Vec::new();
    let mut rows = sqlx::query_as::<_, (i64, i64)>("SELECT id,size FROM files").fetch(&mut *tx);
    while let Some((id, size)) = rows.try_next().await? {
        if id <= 0 || size < 0 || stage.path().join(id.to_string()).metadata()?.len() != size as u64
        {
            return Err(Failure("Missing or incomplete file"));
        }
        if remote.is_some() {
            pending.push((id, size));
        }
    }
    drop(rows);
    crate::drive::check_files(&mut tx).await?;
    if let Some(ref store) = remote {
        store
            .require_empty()
            .await
            .map_err(|_| Failure("Restore requires a separate empty bucket with listing access"))?;
    }
    if dry {
        tx.rollback().await?;
        println!("Dry run passed. No database or file destination installed.");
        return Ok(());
    }
    let batch = match remote {
        Some(store) => store.stage(&pending, stage.path()).await.map_err(|_| {
            Failure(
                "Cannot verify staged S3 originals. Check the destination bucket before retrying",
            )
        })?,
        None => crate::drive::maintenance::Batch::default(),
    };
    if File::open(stage.path())
        .and_then(|dir| dir.sync_all())
        .is_err()
        || renameat_with(CWD, stage.path(), CWD, root, RenameFlags::NOREPLACE).is_err()
    {
        batch.cancel().await;
        return Err(Failure("Cannot publish file staging directory"));
    }
    batch.keep();
    let _ = stage.keep();
    File::open(parent)?.sync_all()?;
    tx.commit().await.map_err(|_| {
        Failure("File copy retained. Commit uncertain, inspect database before retrying")
    })?;
    println!("Restore complete in the new location. Service configuration unchanged.");
    Ok(())
}

#[cfg(test)]
mod tests {
    #[test]
    fn no_ambiguous_names() {
        for n in [
            "files/../1",
            "/files/1",
            "files/",
            "files//foo",
            "files/./x",
            "files/C:\\x",
            "files/a\0b",
        ] {
            assert!(!super::safe(n))
        }
        assert!(super::safe("files/.records/a.a"))
    }
}
