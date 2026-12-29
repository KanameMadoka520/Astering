use super::*;
use rustix::fs::{Mode, OFlags, open};
use zip::{ZipWriter, write::SimpleFileOptions};

fn filename(opts: &[String]) -> Outcome<PathBuf> {
    let mut name = None;
    let mut folder = None;
    let mut iter = opts.iter();
    while let Some(flag) = iter.next() {
        let value = iter.next().ok_or(Failure(USAGE))?;
        match flag.as_str() {
            "-p" | "--path" if folder.is_none() => folder = Some(PathBuf::from(value)),
            "-f" | "--filename"
                if name.is_none()
                    && !value.is_empty()
                    && value != "."
                    && value != ".."
                    && !value.contains(['/', '\\']) =>
            {
                name = Some(value.clone())
            }
            _ => return Err(Failure(USAGE)),
        }
    }
    let mut name = name.unwrap_or_else(|| {
        chrono::Utc::now()
            .format("astering-dump_%Y-%m-%d_%H-%M-%S")
            .to_string()
    });
    if !name.ends_with(".zip") {
        name.push_str(".zip")
    }
    Ok(folder
        .unwrap_or_else(|| PathBuf::from(crate::config::setting("SERVICE_ROOTPATH", ".")))
        .canonicalize()?
        .join(name))
}

type Writer<'a> = ZipWriter<&'a mut File>;
fn begin(zip: &mut Writer<'_>, name: &str) -> Outcome<()> {
    zip.start_file(
        name,
        SimpleFileOptions::default()
            .unix_permissions(0o600)
            .large_file(true),
    )?;
    Ok(())
}

struct ObjectWriter<'a, 'b> {
    zip: &'a mut Writer<'b>,
    hash: Hash,
}

impl Write for ObjectWriter<'_, '_> {
    fn write(&mut self, data: &[u8]) -> io::Result<usize> {
        let n = self.zip.write(data)?;
        self.hash.add(&data[..n]);
        Ok(n)
    }
    fn flush(&mut self) -> io::Result<()> {
        self.zip.flush()
    }
}

fn append_files(
    zip: &mut Writer<'_>,
    manifest: &mut Manifest,
    root: &Path,
    path: &Path,
    depth: u16,
) -> Outcome<()> {
    if depth > 64 {
        return Err(INVALID);
    }
    for entry in path.read_dir()? {
        let entry = entry?;
        let source = entry.path();
        if entry.file_type()?.is_dir() {
            append_files(zip, manifest, root, &source, depth + 1)?;
            continue;
        }
        if !entry.file_type()?.is_file() {
            return Err(Failure("Special file in backup source"));
        }
        let relative = source
            .strip_prefix(root)
            .map_err(|_| INVALID)?
            .to_str()
            .ok_or(INVALID)?;
        let name = format!("files/{relative}");
        if !restore::safe(&name) {
            return Err(INVALID);
        }
        let mut file = File::from(
            open(
                &source,
                OFlags::RDONLY | OFlags::CLOEXEC | OFlags::NOFOLLOW | OFlags::NONBLOCK,
                Mode::empty(),
            )
            .map_err(|_| INVALID)?,
        );
        let before = file.metadata()?;
        if !before.is_file() {
            return Err(INVALID);
        }
        begin(zip, &name)?;
        let mut digest = Hash::default();
        let mut buf = vec![0; 128 * 1024];
        loop {
            let n = file.read(&mut buf)?;
            if n == 0 {
                break;
            }
            digest.add(&buf[..n]);
            zip.write_all(&buf[..n])?;
        }
        if digest.bytes != before.len() || before.modified()? != file.metadata()?.modified()? {
            return Err(Failure(
                "Source files changed. Stop writers and repeat the backup",
            ));
        }
        manifest.entries.insert(name, digest.done());
    }
    Ok(())
}

pub(super) async fn run(cfg: &Config, opts: &[String]) -> Outcome<()> {
    let name = filename(opts)?;
    let parent = name.parent().ok_or(INVALID)?;
    let root = cfg.files.canonicalize()?;
    if root.parent().is_none() || name.starts_with(&root) || name.try_exists()? {
        return Err(Failure("Use an unused output path outside the file root"));
    }
    let mut output = tempfile::NamedTempFile::new_in(parent)?;
    let mut zip = ZipWriter::new(output.as_file_mut());
    let mut db = connect(cfg).await?;
    let mut tx = db.begin().await?;
    sqlx::query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY")
        .execute(&mut *tx)
        .await?;
    let rev = schema::inspect(&mut tx).await.map_err(Failure)?;
    if rev != 0 && rev != schema::LATEST {
        return Err(Failure(
            "Partial migration. Use a PostgreSQL snapshot or finish a rehearsed migration first",
        ));
    }
    let mut manifest = Manifest {
        format: FORMAT.into(),
        revision: rev,
        entries: BTreeMap::new(),
        sequences: BTreeMap::new(),
    };
    for seq in inventory(&mut tx, rev).await? {
        let state =
            sqlx::QueryBuilder::<sqlx::Postgres>::new("SELECT last_value,is_called FROM public.\"")
                .push(&seq)
                .push('"')
                .build_query_as::<(i64, bool)>()
                .fetch_one(&mut *tx)
                .await?;
        manifest.sequences.insert(seq, state);
    }
    begin(&mut zip, "VERSION")?;
    zip.write_all(env!("CARGO_PKG_VERSION").as_bytes())?;
    for table in tables(rev)? {
        let relation = relation(&mut tx, table).await?;
        let path = format!("records/{table}.copy");
        begin(&mut zip, &path)?;
        let mut data = tx
            .copy_out_raw(&format!(
                "COPY {relation} TO STDOUT WITH (FORMAT text, ENCODING 'UTF8')"
            ))
            .await?;
        let mut digest = Hash::default();
        while let Some(chunk) = data.try_next().await? {
            digest.add(&chunk);
            zip.write_all(&chunk)?;
        }
        manifest.entries.insert(path, digest.done());
    }
    append_files(&mut zip, &mut manifest, &root, &root, 0)?;
    let remote = crate::drive::maintenance::remote(&root).map_err(Failure)?;
    let mut rows = sqlx::query_as::<_, (i64, i64)>("SELECT id,size FROM files").fetch(&mut *tx);
    while let Some((id, size)) = rows.try_next().await? {
        if id <= 0 || size < 0 {
            return Err(INVALID);
        }
        let name = format!("files/{id}");
        if let Some(ref store) = remote {
            if manifest.entries.contains_key(&name) {
                return Err(Failure(
                    "Conflicting local and remote original. Verify the file root",
                ));
            }
            begin(&mut zip, &name)?;
            let mut out = ObjectWriter {
                zip: &mut zip,
                hash: Hash::default(),
            };
            store
                .copy_to(id, size, false, &mut out)
                .await
                .map_err(|_| Failure("Cannot archive original. Check storage and disk space"))?;
            manifest.entries.insert(name.clone(), out.hash.done());
        }
        if manifest.entries.get(&name).map(|e| e.bytes) != Some(size as u64) {
            return Err(Failure(
                "An original is missing or changed. No archive published",
            ));
        }
    }
    drop(rows);
    tx.commit().await?;
    begin(&mut zip, "MANIFEST.json")?;
    serde_json::to_writer(&mut zip, &manifest)?;
    zip.finish()?.sync_all()?;
    // Check the completed central directory against the same restore limits.
    drop(manifest);
    restore::inspect(&mut zip::ZipArchive::new(output.reopen()?)?)?;
    output.persist_noclobber(&name).map_err(|e| e.error)?;
    File::open(parent)?.sync_all()?;
    println!(
        "Private backup complete. Store service configuration and encryption keys separately."
    );
    Ok(())
}
