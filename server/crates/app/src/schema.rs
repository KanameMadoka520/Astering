//! Explicit and transactional PostgreSQL schema management. The normal HTTP
//! entrypoint never runs DDL. Only an empty public schema can be initialized.
mod activity;
mod audit;
mod compat;
use crate::{Config, drive::meals};
use compat::Dialect;
use sha2::{Digest, Sha256};
use sqlx::{Connection, PgConnection};
use std::collections::BTreeSet;

const BASE: &str = include_str!("../../../migrations/base/structure.sql");
const IDS: &str = include_str!("../../../migrations/base/ids.txt");
const COLUMNS: &str = include_str!("../../../migrations/base/columns.txt");
const SIGNATURES: &str = include_str!("../../../migrations/base/columns.sql");

struct Change {
    key: &'static str,
    table: &'static str,
    companions: &'static [&'static str],
    up: &'static str,
    down: &'static str,
}
macro_rules! change {
    ($key:literal,$table:literal $(,$companion:literal)* $(,)?) => {
        Change {
            key: $key,
            table: $table,
            companions: &[$($companion),*],
            up: include_str!(concat!("../../../migrations/", $key, ".up.sql")),
            down: include_str!(concat!("../../../migrations/", $key, ".down.sql")),
        }
    };
}
const CHANGES: &[Change] = &[
    change!(
        "0001_reminders",
        "astering_reminder_state",
        "astering_reminder_receipts"
    ),
    change!("0002_account_cleanup", "astering_account_cleanup"),
    change!("0003_webhooks", "astering_webhook_outbox"),
    change!("0004_realtime", "astering_realtime_signal()"),
    change!(
        "0005_notification_mail",
        "astering_notification_outbox",
        "astering_overdue_state",
        "astering_overdue_receipts"
    ),
    change!("0006_account_warnings", "astering_account_warnings"),
    change!("0007_totp_replay", "aster_totp_replay"),
    change!("0008_cleanup_receipts", "astering_cleanup_receipts"),
    change!("0009_note_creations", "astering_note_creations"),
    change!("0010_compass_creations", "astering_compass_creations"),
    change!("0011_project_access", "astering_project_access_signal()"),
    change!("0012_task_creations", "astering_task_creations"),
    change!("0013_compass_audience", "astering_compass_audiences"),
    change!(
        "0014_wellness",
        "astering_wellness_entries",
        "astering_wellness_photos",
        "astering_wellness_settings",
        "astering_wellness_shares",
        "astering_wellness_comments",
    ),
    change!(
        "0015_wellness_rest",
        "astering_wellness_sleep",
        "astering_wellness_reviews",
        "astering_wellness_operations",
    ),
    change!(
        "0016_shared_writing",
        "astering_note_members",
        "astering_note_activity"
    ),
    change!("0017_wellness_gallery", "astering_wellness_uploads"),
    change!("0018_drive_library", "astering_drive_kind(text,text)"),
    change!("0019_wellness_drive", "astering_check_wellness_file()"),
];

pub(super) const LATEST: usize = CHANGES.len();
pub(super) const PROJECT_ACCESS: &str = include_str!("schema/access.sql");

/// Return only persistent application tables, in the order they were introduced.
/// The schema ledger is rebuilt by the migrator, never copied from a ZIP.
pub(super) fn data_tables(revision: usize) -> impl Iterator<Item = &'static str> {
    CHANGES.iter().take(revision).flat_map(|change| {
        std::iter::once(change.table)
            // A migration can be represented by a SQL function with
            // arguments. Neither kind of function is a COPY relation.
            .filter(|table| !table.contains('('))
            .chain(change.companions.iter().copied())
    })
}

type Check<T> = Result<T, &'static str>;
const READ: &str = "Cannot verify the current database schema";
const WRITE: &str = "Migration failed. Check ownership, PostgreSQL version and locks";
const DRIFT: &str =
    "Incompatible schema. No changes applied. Compare with the .81 schema and migration ledger";
const PENDING: &str =
    "Rollback refused: preserve pending jobs and delivery receipts before removing their tables";
const LOCK: &str = "Another migration is active. No changes applied";

fn hash(up: &str, down: &str) -> String {
    let mut digest = Sha256::new();
    digest.update(up.as_bytes());
    digest.update([0]);
    digest.update(down.as_bytes());
    format!("{:x}", digest.finalize())
}
async fn execute(db: &mut PgConnection, s: impl sqlx::SqlSafeStr) -> Check<()> {
    sqlx::raw_sql(s).execute(db).await.map_err(|e| {
        if let Some(err) = e.as_database_error() {
            tracing::error!(sqlstate=?err.code(),"Schema statement rejected");
            if err.code().as_deref() == Some("AW016") {
                return "Rollback refused: preserve shared writing and attribution data";
            }
            if matches!(
                err.code().as_deref(),
                Some("AW014" | "AW015" | "AW017" | "AW019")
            ) {
                return "Rollback refused: Wellness user data still exists";
            }
        }
        WRITE
    })?;
    Ok(())
}
pub(super) async fn initialize(db: &mut PgConnection) -> Check<()> {
    execute(db, BASE).await?;
    let ids = IDS.lines().collect::<Vec<_>>();
    sqlx::query(
        "INSERT INTO public.migration(id,description) SELECT v,'' FROM unnest($1::text[]) AS v",
    )
    .bind(ids)
    .execute(&mut *db)
    .await
    .map_err(|_| WRITE)?;
    Ok(())
}
async fn exists(db: &mut PgConnection, name: &str) -> Check<bool> {
    sqlx::query_scalar("SELECT EXISTS(SELECT FROM pg_catalog.pg_class WHERE relnamespace='public'::regnamespace AND relname=$1 AND relkind='r')")
 .bind(name).fetch_one(db).await.map_err(|_|READ)
}
pub(super) async fn verify(db: &mut PgConnection) -> Check<()> {
    if !exists(db, "migration").await? {
        return Err(DRIFT);
    }
    let ids: Vec<String> = sqlx::query_scalar("SELECT id::text FROM public.migration")
        .fetch_all(&mut *db)
        .await
        .map_err(|_| READ)?;
    if ids.iter().map(String::as_str).collect::<BTreeSet<_>>() != IDS.lines().collect() {
        return Err(DRIFT);
    }
    let columns: Vec<String> = sqlx::query_scalar(SIGNATURES)
        .fetch_all(&mut *db)
        .await
        .map_err(|_| READ)?;
    let found = columns.iter().map(String::as_str).collect::<BTreeSet<_>>();
    if !COLUMNS.lines().all(|c| found.contains(c)) {
        return Err(DRIFT);
    }
    Ok(())
}

/// Fast signal for a load balancer. Do not run full catalog audits, migrations
/// or take the upgrade lock on a public HTTP request. The deployment still
/// runs the strict status command before replacing a process.
pub(super) async fn serving(db: &sqlx::PgPool) -> bool {
    let rows = sqlx::query_as::<_, (String, String)>(concat!(
        "SELECT version,digest FROM public.astering_schema_versions
         WHERE NOT current_setting('transaction_read_only')::boolean
           AND has_table_privilege('public.users', 'SELECT')
           AND has_table_privilege('public.sessions', 'SELECT')
           AND has_table_privilege('public.projects', 'SELECT')
           AND has_table_privilege('public.tasks', 'SELECT')
           AND has_table_privilege('public.files', 'SELECT')
           AND has_column_privilege('public.drive_files', 'origin_kind', 'SELECT')
           AND has_column_privilege('public.drive_files', 'temporary', 'UPDATE')
           AND has_function_privilege('public.astering_drive_kind(text,text)', 'EXECUTE')
           AND has_column_privilege('public.astering_wellness_photos','file_id','SELECT')
           AND has_column_privilege('public.astering_wellness_photos','content_sha256','INSERT')
           AND to_regprocedure('public.astering_check_wellness_file()') IS NOT NULL
           AND has_table_privilege('public.aster_notes', 'SELECT')
           AND has_table_privilege('public.astering_note_creations', 'SELECT')
           AND has_table_privilege('public.astering_note_creations', 'INSERT')
           AND has_table_privilege('public.astering_note_creations', 'UPDATE')
           AND has_table_privilege('public.astering_note_creations', 'DELETE')
           AND has_table_privilege('public.astering_compass_creations', 'SELECT')
           AND has_table_privilege('public.astering_compass_creations', 'INSERT')
           AND has_table_privilege('public.astering_compass_creations', 'UPDATE')
           AND has_table_privilege('public.astering_compass_creations', 'DELETE')
           AND has_table_privilege('public.astering_task_creations', 'SELECT')
           AND has_table_privilege('public.astering_task_creations', 'INSERT')
           AND has_table_privilege('public.astering_task_creations', 'UPDATE')
           AND has_table_privilege('public.astering_task_creations', 'DELETE')
           AND has_table_privilege('public.astering_compass_audiences', 'SELECT')
           AND has_table_privilege('public.astering_compass_audiences', 'INSERT')
           AND has_table_privilege('public.astering_compass_audiences', 'UPDATE')
           AND has_table_privilege('public.astering_compass_audiences', 'DELETE')
           AND to_regprocedure('public.astering_compass_entry_visible(bigint,bigint,bigint)') IS NOT NULL
           AND NOT EXISTS (
               SELECT FROM unnest(ARRAY['entries', 'photos', 'settings', 'shares', 'comments', 'sleep', 'reviews', 'operations']) AS t(name)
               CROSS JOIN unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE']) AS p(privilege)
               WHERE NOT has_table_privilege('public.astering_wellness_' || t.name, p.privilege)
           )
           AND has_sequence_privilege('public.astering_wellness_entries_id_seq', 'USAGE')
           AND has_sequence_privilege('public.astering_wellness_comments_id_seq', 'USAGE')
           AND has_sequence_privilege('public.astering_wellness_sleep_id_seq', 'USAGE')
           AND has_sequence_privilege('public.astering_wellness_reviews_id_seq', 'USAGE')
           AND has_sequence_privilege('public.astering_note_activity_id_seq', 'USAGE')
           AND NOT EXISTS (
               SELECT FROM unnest(ARRAY['members','activity']) AS t(name)
               CROSS JOIN unnest(ARRAY['SELECT','INSERT','UPDATE','DELETE']) AS p(privilege)
               WHERE NOT has_table_privilege('public.astering_note_' || t.name, p.privilege)
           )
           AND to_regprocedure('public.astering_note_role(bigint,bigint,bigint)') IS NOT NULL
           AND (",
        include_str!("schema/access.sql"),
        ")
         ORDER BY version LIMIT $1"
    ))
    .bind((CHANGES.len() + 1) as i64)
    .fetch_all(db)
    .await;
    rows.is_ok_and(|rows| {
        rows.len() == CHANGES.len()
            && CHANGES.iter().zip(rows).all(|(change, (key, digest))| {
                key == change.key && Dialect::installed(change, &digest).is_ok()
            })
    })
}

async fn revision(db: &mut PgConnection) -> Check<usize> {
    let rows = if exists(db, "astering_schema_versions").await? {
        sqlx::query_as::<_, (String, String)>(
            "SELECT version,digest FROM public.astering_schema_versions ORDER BY version",
        )
        .fetch_all(&mut *db)
        .await
        .map_err(|_| READ)?
    } else {
        vec![]
    };
    if rows.len() > CHANGES.len() {
        return Err(DRIFT);
    }
    for (i, c) in CHANGES.iter().enumerate() {
        let present = if c.key == "0018_drive_library" {
            let (function, columns, indexes): (bool, i64, i64) = sqlx::query_as(
                "SELECT to_regprocedure('public.astering_drive_kind(text,text)') IS NOT NULL,
                    (SELECT count(*) FROM pg_attribute WHERE NOT attisdropped AND
                       attrelid='public.drive_files'::regclass AND attname IN ('origin_kind','origin_target','temporary')),
                    (SELECT count(*) FROM pg_class WHERE relnamespace='public'::regnamespace
                       AND relkind='i' AND relname IN ('aster_drive_attachment_files','aster_drive_task_files',
                            'aster_drive_project_covers','aster_drive_avatars','aster_drive_exports',
                            'aster_drive_space_covers','aster_drive_imports'))")
                .fetch_one(&mut *db).await.map_err(|_| READ)?;
            if (columns, indexes) != if function { (3, 7) } else { (0, 0) } {
                return Err(DRIFT);
            }
            function
        } else if c.key == "0013_compass_audience" {
            let (function, relation): (bool, bool) = sqlx::query_as(
                "SELECT to_regprocedure('public.astering_compass_entry_visible(bigint,bigint,bigint)') IS NOT NULL,
                    to_regclass('public.astering_compass_audiences') IS NOT NULL",
            )
            .fetch_one(&mut *db)
            .await
            .map_err(|_| READ)?;
            if function != relation {
                return Err(DRIFT);
            }
            function
        } else if c.table.ends_with("()") {
            sqlx::query_scalar("SELECT EXISTS(SELECT FROM pg_catalog.pg_proc WHERE pronamespace='public'::regnamespace AND proname=$1 AND pronargs=0)")
                .bind(c.table.trim_end_matches("()"))
                .fetch_one(&mut *db)
                .await
                .map_err(|_| READ)?
        } else {
            exists(db, c.table).await?
        };
        for companion in c.companions {
            if exists(db, companion).await? != present {
                return Err(DRIFT);
            }
        }
        if c.key == "0016_shared_writing" {
            let (has_role,columns):(bool,i64)=sqlx::query_as(
                "SELECT to_regprocedure('public.astering_note_role(bigint,bigint,bigint)') IS NOT NULL,
                    (SELECT count(*) FROM pg_attribute WHERE NOT attisdropped AND
                    ((attrelid='public.aster_notes'::regclass AND attname IN ('collab_version','last_editor_id')) OR
                     (attrelid='public.aster_note_segments'::regclass AND attname='author_id') OR
                     (attrelid='public.compass_revisions'::regclass AND attname IN ('actions','source','restored_from_revision'))))")
                .fetch_one(&mut *db).await.map_err(|_| READ)?;
            if has_role != present || columns != if present { 6 } else { 0 } {
                return Err(DRIFT);
            }
        }
        if c.key == "0019_wellness_drive" {
            let (columns, constraints, trigger):(i64, i64, bool) = sqlx::query_as(
                "SELECT (SELECT count(*) FROM pg_attribute WHERE NOT attisdropped AND attnotnull
                 AND attrelid=to_regclass('public.astering_wellness_photos')
                 AND attname IN ('file_id','content_sha256')),
                 (SELECT count(*) FROM pg_constraint WHERE convalidated
                 AND conrelid=to_regclass('public.astering_wellness_photos')
                 AND conname IN ('aster_meal_original','aster_meal_file','aster_meal_digest')),
                 EXISTS(SELECT FROM pg_trigger WHERE tgrelid=to_regclass('public.astering_wellness_photos')
                 AND tgfoid=to_regprocedure('public.astering_check_wellness_file()')
                 AND tgname='aster_meal_owner' AND tgenabled IN ('O','A'))"
            ).fetch_one(&mut *db).await.map_err(|_|READ)?;
            if (columns, constraints, trigger) != if present { (2, 3, true) } else { (0, 0, false) }
            {
                return Err(DRIFT);
            }
        }
        if c.key == "0017_wellness_gallery" {
            let columns: i64 = sqlx::query_scalar(
                "SELECT count(*) FROM pg_attribute WHERE NOT attisdropped
                 AND attrelid=to_regclass('public.astering_wellness_photos')
                 AND attname IN ('photo_id','position')",
            )
            .fetch_one(&mut *db)
            .await
            .map_err(|_| READ)?;
            if columns != if present { 2 } else { 0 } {
                return Err(DRIFT);
            }
        }
        if c.key == "0011_project_access" && present {
            let enabled: bool = sqlx::query_scalar(PROJECT_ACCESS)
                .fetch_one(&mut *db)
                .await
                .map_err(|_| READ)?;
            if !enabled {
                return Err(DRIFT);
            }
        }
        if c.key == "0005_notification_mail" {
            // A partial manual install or a disabled trigger must not pass
            // an independent migration status check.
            let parts = sqlx::query_as::<_, (bool, bool, bool, bool)>(
                "SELECT to_regclass('public.astering_overdue_state') IS NOT NULL,
                    to_regclass('public.astering_overdue_receipts') IS NOT NULL,
                    to_regprocedure('public.astering_notification_mail()') IS NOT NULL,
                    EXISTS(SELECT FROM pg_trigger WHERE tgrelid='public.notifications'::regclass
                        AND tgfoid=to_regprocedure('public.astering_notification_mail()')
                        AND tgname='astering_mail' AND tgenabled IN ('O','A'))",
            )
            .fetch_one(&mut *db)
            .await
            .map_err(|_| READ)?;
            if parts != (present, present, present, present) {
                return Err(DRIFT);
            }
        }
        if let Some((id, digest)) = rows.get(i) {
            if id != c.key || Dialect::installed(c, digest).is_err() || !present {
                return Err(DRIFT);
            }
        } else if present {
            return Err(DRIFT);
        }
    }
    Ok(rows.len())
}

/// Restore the exact schema of a verified archive. Later upgrades remain
/// explicit, just as they are for a PostgreSQL snapshot.
pub(super) async fn restore_revision(db: &mut PgConnection, revision: usize) -> Check<()> {
    if revision == 0 || revision > LATEST {
        return Err(DRIFT);
    }
    // The target is empty. The archive supplies the originals and their
    // references at precisely the stored revision after the DDL is complete.
    apply_range(db, 0, revision, None).await
}

async fn apply_range(
    db: &mut PgConnection,
    from: usize,
    to: usize,
    mut storage: Option<(&Config, &mut meals::Batch)>,
) -> Check<()> {
    let changes = CHANGES.get(from..to).ok_or(DRIFT)?;
    if from == 0 {
        execute(db,"CREATE TABLE public.astering_schema_versions(version text PRIMARY KEY,digest text NOT NULL,installed_at timestamptz NOT NULL DEFAULT clock_timestamp())").await?;
    }
    let dialect = Dialect::detect(db).await?;
    if dialect == Dialect::Pg95 && changes.iter().any(|c| c.key == "0005_notification_mail") {
        let ready:bool=sqlx::query_scalar("SELECT EXISTS(SELECT FROM pg_extension e JOIN pg_namespace n ON e.extnamespace=n.oid WHERE e.extname='pgcrypto' AND n.nspname='astering_crypto')")
            .fetch_one(&mut *db).await.map_err(|_|READ)?;
        if !ready {
            return Err(
                "PostgreSQL <11 requires pgcrypto installed in astering_crypto before enabling mail migrations",
            );
        }
    }
    for c in changes {
        // Only compiled migrations and the fixed PostgreSQL dialect rewrites
        // in compat.rs reach this multi-statement path.
        let up = dialect.up(c);
        if c.key == "0019_wellness_drive"
            && let Some((cfg, batch)) = storage.take()
        {
            let (prepare, seal) = up
                .split_once("-- ASTERING_MOVE_MEAL_ORIGINALS")
                .ok_or(DRIFT)?;
            execute(db, sqlx::AssertSqlSafe(prepare)).await?;
            meals::migrate(cfg,db,batch).await.map_err(|_|
                "Could not publish and verify meal originals. Check file storage, grants and gallery integrity. Migration rolled back.")?;
            execute(db, sqlx::AssertSqlSafe(seal)).await?;
        } else {
            execute(db, sqlx::AssertSqlSafe(up.as_ref())).await?;
        }
        sqlx::query("INSERT INTO public.astering_schema_versions(version,digest) VALUES ($1,$2)")
            .bind(c.key)
            .bind(dialect.digest(c))
            .execute(&mut *db)
            .await
            .map_err(|_| WRITE)?;
    }
    Ok(())
}

async fn revert(db: &mut PgConnection, from: usize) -> Check<()> {
    if from == 0 {
        return Ok(());
    }
    // Do not race a worker which has persisted a delivery but hasn't committed.
    for c in CHANGES[..from].iter().rev() {
        let digest: String = sqlx::query_scalar(
            "SELECT digest FROM public.astering_schema_versions WHERE version=$1",
        )
        .bind(c.key)
        .fetch_one(&mut *db)
        .await
        .map_err(|_| READ)?;
        let dialect = Dialect::installed(c, &digest)?;
        // As in apply_range, the digest selects only a compiled dialect.
        let down = dialect.down(c);
        let down = sqlx::AssertSqlSafe(down.as_ref());
        // These scripts check their own rollback conditions under locks.
        if c.table.ends_with("()")
            || matches!(
                c.key,
                "0007_totp_replay"
                    | "0008_cleanup_receipts"
                    | "0009_note_creations"
                    | "0010_compass_creations"
                    | "0012_task_creations"
                    | "0014_wellness"
                    | "0015_wellness_rest"
                    | "0016_shared_writing"
                    | "0017_wellness_gallery"
                    | "0018_drive_library"
            )
        {
            execute(db, down).await?;
            continue;
        }
        let mut tables = Vec::with_capacity(2);
        match c.key {
            "0001_reminders" => tables.push("astering_reminder_receipts"),
            "0005_notification_mail" => tables.extend([c.table, "astering_overdue_receipts"]),
            _ => tables.push(c.table),
        }
        for table in tables {
            // Only internal table names from CHANGES and the receipt lists above.
            sqlx::QueryBuilder::<sqlx::Postgres>::new("LOCK TABLE public.")
                .push(table)
                .push(" IN ACCESS EXCLUSIVE MODE")
                .build()
                .execute(&mut *db)
                .await
                .map_err(|_| WRITE)?;
            let pending: bool =
                sqlx::QueryBuilder::<sqlx::Postgres>::new("SELECT EXISTS(SELECT FROM public.")
                    .push(table)
                    .push(')')
                    .build_query_scalar()
                    .fetch_one(&mut *db)
                    .await
                    .map_err(|_| READ)?;
            if pending {
                return Err(if c.key == "0013_compass_audience" {
                    "Rollback refused: restricted Compass entries still exist"
                } else {
                    PENDING
                });
            }
        }
        execute(db, down).await?;
    }
    execute(db, "DROP TABLE public.astering_schema_versions").await
}

/// Validate an existing .81 base and any applied extensions, without running DDL.
pub(crate) async fn inspect(db: &mut PgConnection) -> Check<usize> {
    verify(db).await?;
    revision(db).await
}

impl Config {
    pub async fn migrate(&self, action: &str) -> Check<()> {
        if !matches!(
            action,
            "init"
                | "status"
                | "list"
                | "activity"
                | "audit"
                | "audit-objects"
                | "up"
                | "rollback-additions"
        ) {
            return Err(
                "Usage: astering migrate init|status|list|activity|audit|audit-objects|up|rollback-additions",
            );
        }
        crate::config::database::require_public(&self.database)?;
        let mut db = PgConnection::connect_with(&self.database)
            .await
            .map_err(|_| "Cannot connect to PostgreSQL")?;
        let mut tx = db.begin().await.map_err(|_| READ)?;
        let auditing = matches!(action, "audit" | "audit-objects");
        if auditing || action == "activity" {
            execute(
                &mut tx,
                "SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY",
            )
            .await?;
        }
        execute(&mut tx,"SET LOCAL search_path=public,pg_temp; SET LOCAL lock_timeout='5s'; SET LOCAL statement_timeout='5min'; SET LOCAL TIME ZONE 'UTC';").await?;
        if action == "activity" {
            // Refuse a partial, row-filtered view. Bound the impact on a live source.
            execute(&mut tx, "SET LOCAL row_security=off; SET LOCAL statement_timeout='5s'; SET LOCAL lock_timeout='1s';").await?;
        }
        let locked: bool =
            sqlx::query_scalar("SELECT pg_catalog.pg_try_advisory_xact_lock(18311991,301)")
                .fetch_one(&mut *tx)
                .await
                .map_err(|_| READ)?;
        if !locked {
            return Err(LOCK);
        }
        let empty:bool=sqlx::query_scalar("SELECT NOT EXISTS(SELECT FROM pg_catalog.pg_class WHERE relnamespace='public'::regnamespace) AND NOT EXISTS(SELECT FROM pg_catalog.pg_proc WHERE pronamespace='public'::regnamespace)")
 .fetch_one(&mut *tx).await.map_err(|_|READ)?;
        if action == "init" {
            if !empty {
                return Err(
                    "Initialization requires an empty database. Use migrate status to inspect existing data.",
                );
            }
            initialize(&mut tx).await?;
        } else if empty {
            if matches!(action, "status" | "list") {
                println!("empty");
                return Ok(());
            }
            return Err("Empty database. Use migrate init first");
        }
        let was = inspect(&mut tx).await?;
        if action == "activity" {
            let report = activity::read(&mut tx, was).await?;
            tx.rollback().await.map_err(|_| READ)?;
            println!("{report}");
            return Ok(());
        }
        if auditing {
            let result = audit::run(self, &mut tx, was, action == "audit-objects").await;
            tx.rollback().await.map_err(|_| READ)?;
            return result;
        }
        if action == "list" {
            return list_migrations(&mut tx, was).await;
        }
        let mut originals = meals::Batch::default();
        match action {
            "init" | "up" => {
                apply_range(&mut tx, was, LATEST, Some((self, &mut originals))).await?
            }
            "rollback-additions" => revert(&mut tx, was).await?,
            _ => {}
        }
        let now = revision(&mut tx).await?;
        verify(&mut tx).await?;
        if matches!(action, "init" | "up") && was < 19 {
            // Until this point a failed statement removes the new files too.
            // A lost connection after COMMIT begins is not safe to roll back.
            crate::drive::check_files(&mut tx)
                .await
                .map_err(|_| WRITE)?;
            originals.keep();
        }
        tx.commit()
            .await
            .map_err(|_| "Commit outcome uncertain. Check migrate status before retrying")?;
        println!("base=.81 revisions={now}/{} action={action}", CHANGES.len());
        Ok(())
    }
}

// Read only after the same structural and digest checks used by status.
// Escape descriptions originating in existing databases before terminal output.
async fn list_migrations(db: &mut PgConnection, applied: usize) -> Check<()> {
    let rows: Vec<(String, String)> =
        sqlx::query_as("SELECT id,COALESCE(description,'') FROM public.migration ORDER BY id")
            .fetch_all(db)
            .await
            .map_err(|_| READ)?;
    println!("base=.81 revisions={applied}/{} action=list", CHANGES.len());
    println!("ID\tStatus\tDescription");
    for (id, description) in rows {
        println!("{id}\tapplied\t{}", description.escape_debug());
    }
    for (index, change) in CHANGES.iter().enumerate() {
        let state = if index < applied {
            "applied"
        } else {
            "pending"
        };
        println!("{}\t{state}\t{}", change.key, change.table);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn fixed_schema_is_ddl_only() {
        assert_eq!(BASE.matches("CREATE TABLE public.").count(), 68);
        assert_eq!(BASE.matches("CREATE SEQUENCE public.").count(), 52);
        assert_eq!(IDS.lines().count(), 169);
        assert_eq!(COLUMNS.lines().count(), 553);
        assert!(!BASE.contains("INSERT INTO"));
        assert!(!BASE.contains("COPY "));
        assert!(CHANGES.windows(2).all(|p| p[0].key < p[1].key));
    }

    #[test]
    fn archive_tracks_every_migration_table() {
        for (i, change) in CHANGES.iter().enumerate() {
            let created = change
                .up
                .lines()
                .map(str::trim)
                .filter_map(|line| {
                    let table = line
                        .strip_prefix("CREATE TABLE ")?
                        .split_whitespace()
                        .next()?;
                    Some(table.trim_start_matches("public.").trim_end_matches('('))
                })
                .collect::<Vec<_>>();
            let new = data_tables(i + 1)
                .skip(data_tables(i).count())
                .collect::<Vec<_>>();
            assert_eq!(new, created, "{}", change.key);
        }
        let all: BTreeSet<_> = data_tables(LATEST).collect();
        assert_eq!(all.len(), data_tables(LATEST).count());
    }
}
