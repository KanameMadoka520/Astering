//! Explicit, offline repairs. Preview uses a read-only transaction. Writes
//! acquire table locks before inspecting the graph, never start job runners
//! and either finish together or roll back together.
mod imports;
mod positions;
mod previews;
use crate::{Config, drive, schema};
use sqlx::{Connection as _, PgConnection as Connection, Postgres, Transaction};
use std::io::Read;

#[derive(Debug)]
struct Failure(&'static str);
type Result<T> = std::result::Result<T, Failure>;
impl From<sqlx::Error> for Failure {
    fn from(_: sqlx::Error) -> Self {
        Self("Database operation failed. Check database access, locks and the target schema")
    }
}
const HELP: &str = "repair (projects|orphan-positions|task-positions|file-mime-types|attachment-previews) [--dry-run]\nrepair import-uploads --dry-run\nrepair import-uploads STATUS_ID (--dry-run | --confirm TOKEN)";
const ORPHANS: &str = "NOT EXISTS (SELECT FROM tasks t WHERE t.id=p.task_id) OR NOT EXISTS (SELECT FROM project_views v WHERE v.id=p.project_view_id)";

async fn orphans(db: &mut Connection, dry: bool) -> Result<String> {
    let n = if dry {
        sqlx::query_scalar::<_, i64>(const_str::concat!(
            "SELECT count(*) FROM task_positions p WHERE ",
            ORPHANS
        ))
        .fetch_one(db)
        .await? as u64
    } else {
        sqlx::query(const_str::concat!(
            "DELETE FROM task_positions p WHERE ",
            ORPHANS
        ))
        .execute(db)
        .await?
        .rows_affected()
    };
    Ok(format!("orphan_positions={n}"))
}

async fn projects(db: &mut Connection, dry: bool) -> Result<String> {
    // Every project with a single parent must be reachable from exactly
    // one root. Stop on cycles instead of inventing new inherited grants.
    let (count,cycles):(i64,bool)=sqlx::query_as(
        "WITH RECURSIVE tree(id) AS (
            SELECT p.id FROM projects p LEFT JOIN projects a ON a.id=p.parent_project_id
              WHERE coalesce(p.parent_project_id,0)<=0 OR a.id IS NULL
            UNION ALL SELECT p.id FROM projects p JOIN tree t ON t.id=p.parent_project_id WHERE p.parent_project_id>0
         )
         SELECT count(*) FILTER(WHERE parent_project_id>0 AND NOT EXISTS(SELECT FROM projects a WHERE a.id=p.parent_project_id)),
            count(*)<>(SELECT count(*) FROM tree) FROM projects p").fetch_one(&mut *db).await?;
    if cycles {
        return Err(Failure(
            "Parent cycle detected. Resolve the cycle before restoring inherited permissions",
        ));
    }
    if !dry {
        sqlx::query("UPDATE projects p SET parent_project_id=NULL,updated=statement_timestamp() AT TIME ZONE 'UTC' WHERE parent_project_id>0 AND NOT EXISTS(SELECT FROM projects a WHERE a.id=p.parent_project_id)").execute(&mut *db).await?;
    }
    let summary=sqlx::query_as::<_,(i64,i64)>(
        "WITH RECURSIVE chain(project_id,ancestor_id,depth) AS (
             SELECT id,id,0 FROM projects WHERE id>0
             UNION ALL SELECT c.project_id,a.id,c.depth+1 FROM chain c JOIN projects p ON p.id=c.ancestor_id
                JOIN projects a ON a.id=p.parent_project_id WHERE a.id>0
         )
         SELECT count(*) FILTER(WHERE c.project_id IS NOT NULL AND old.project_id IS NULL),
                count(*) FILTER(WHERE old.project_id>0 AND c.project_id IS NULL)
           FROM chain c FULL JOIN project_ancestors old USING(project_id,ancestor_id,depth)").fetch_one(&mut *db).await?;
    if !dry && summary != (0, 0) {
        sqlx::raw_sql("DELETE FROM project_ancestors WHERE project_id>0;
            WITH RECURSIVE chain(project_id,ancestor_id,depth) AS (
              SELECT id,id,0 FROM projects WHERE id>0
              UNION ALL SELECT c.project_id,p.parent_project_id,c.depth+1 FROM chain c JOIN projects p ON p.id=c.ancestor_id WHERE p.parent_project_id>0
            ) INSERT INTO project_ancestors(project_id,ancestor_id,depth) SELECT * FROM chain").execute(&mut *db).await?;
    }
    Ok(format!(
        "orphan_projects={count} missing_ancestors={} stale_ancestors={}",
        summary.0, summary.1
    ))
}

async fn mime(db: &mut Connection, cfg: &Config, dry: bool) -> Result<String> {
    let remote = drive::maintenance::remote(&cfg.files).map_err(Failure)?;
    let (mut last, mut total) = (0i64, 0usize);
    loop {
        let batch: Vec<(i64, i64)> = sqlx::query_as(
            "SELECT id,size FROM files WHERE id>$1 AND coalesce(mime,'')='' ORDER BY id LIMIT 256",
        )
        .bind(last)
        .fetch_all(&mut *db)
        .await?;
        if batch.is_empty() {
            break;
        }
        let mut ids = Vec::new();
        let mut types = Vec::new();
        for (id, size) in batch {
            let mut sample = Vec::new();
            if let Some(ref store) = remote {
                store
                    .copy_to(id, size, true, &mut sample)
                    .await
                    .map_err(|_| Failure("Cannot read S3 original for MIME repair"))?;
            } else {
                let (file, _) = drive::original(&cfg.files, id, size).map_err(|_| {
                    Failure("Missing, linked or incomplete original. Check storage before repair")
                })?;
                file.take(8192)
                    .read_to_end(&mut sample)
                    .map_err(|_| Failure("Cannot read original"))?;
            }
            ids.push(id);
            types.push(drive::detect_mime(&sample));
            last = id;
        }
        if !dry {
            sqlx::query("UPDATE files f SET mime=m.mime FROM unnest($1::bigint[],$2::text[]) m(id,mime) WHERE f.id=m.id AND coalesce(f.mime,'')=''")
               .bind(&ids).bind(types).execute(&mut *db).await?;
        }
        total += ids.len();
    }
    Ok(format!("missing_mime={total}"))
}

async fn begin(db: &mut Connection, dry: bool) -> Result<Transaction<'_, Postgres>> {
    let mut tx = db.begin().await?;
    if dry {
        sqlx::query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY")
            .execute(&mut *tx)
            .await?;
    }
    sqlx::raw_sql("SET LOCAL search_path=public,pg_temp; SET LOCAL lock_timeout='5s'; SET LOCAL statement_timeout='5min';").execute(&mut *tx).await?;
    let available: bool = sqlx::query_scalar("SELECT pg_try_advisory_xact_lock(18311991,301)")
        .fetch_one(&mut *tx)
        .await?;
    if !available {
        return Err(Failure("Another maintenance operation is active"));
    }
    schema::inspect(&mut tx).await.map_err(Failure)?;
    Ok(tx)
}

async fn run(cfg: &Config, cmd: &str, dry: bool) -> Result<String> {
    let lock = match cmd {
        "projects" => "LOCK TABLE projects, project_ancestors IN SHARE ROW EXCLUSIVE MODE",
        "task-positions" => "LOCK TABLE task_positions IN SHARE ROW EXCLUSIVE MODE",
        "orphan-positions" => {
            "LOCK TABLE tasks, project_views, task_positions IN SHARE ROW EXCLUSIVE MODE"
        }
        "file-mime-types" => "LOCK TABLE files IN SHARE ROW EXCLUSIVE MODE",
        _ => return Err(Failure(HELP)),
    };
    let mut db = Connection::connect_with(&cfg.database).await?;
    let mut tx = begin(&mut db, dry).await?;
    if !dry {
        sqlx::query(lock).execute(&mut *tx).await?;
    }
    let summary = match cmd {
        "projects" => projects(&mut tx, dry).await?,
        "task-positions" => positions::run(&mut tx, dry).await?,
        "orphan-positions" => orphans(&mut tx, dry).await?,
        "file-mime-types" => mime(&mut tx, cfg, dry).await?,
        _ => return Err(Failure(HELP)),
    };
    if dry {
        tx.rollback().await?;
    } else {
        tx.commit().await?;
    }
    Ok(summary)
}

impl Config {
    pub async fn repair_command(&self, args: &[String]) -> std::result::Result<(), &'static str> {
        if args.first().is_some_and(|name| name == "import-uploads") {
            crate::config::database::require_public(&self.database)?;
            let report = imports::run(self, &args[1..]).await.map_err(|e| e.0)?;
            println!("import-uploads {report}");
            return Ok(());
        }
        let (name, dry) = match args {
            [name] => (name, false),
            [name, flag] if flag == "--dry-run" => (name, true),
            _ => return Err(HELP),
        };
        if name == "attachment-previews" {
            return previews::run(dry).await;
        }
        crate::config::database::require_public(&self.database)?;
        let report = run(self, name, dry).await.map_err(|e| e.0)?;
        println!("{name} dry_run={dry} {report}");
        Ok(())
    }
}
