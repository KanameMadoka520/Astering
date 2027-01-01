//! Count-only observations for operators draining a deployment. This is not a
//! readiness check. In-memory work can outlive its request without a database row.
use super::{CHANGES, Check, PgConnection};
use serde_json::{Value, json};
use sqlx::{Column, Row};
use std::collections::BTreeMap;

const UNAVAILABLE: &str =
    "Cannot inspect activity. Check read permissions, concurrent DDL and database load";

// Every query is a fixed projection of non-null bigint aggregates. Never print
// row content, session IDs, SQL text, provider names or destinations.
async fn counts(db: &mut PgConnection, sql: &'static str) -> Check<BTreeMap<String, i64>> {
    let row = sqlx::query(sql)
        .fetch_one(db)
        .await
        .map_err(|_| UNAVAILABLE)?;
    row.columns()
        .iter()
        .map(|column| {
            let count = row.try_get(column.ordinal()).map_err(|_| UNAVAILABLE)?;
            Ok((column.name().to_owned(), count))
        })
        .collect()
}

const WORK: &str = "
    SELECT (SELECT count(*) FROM migration_status WHERE active_user_id>0) AS import_claims,
           (SELECT count(*) FROM migration_status WHERE upload_file_id>0) AS import_upload_refs,
           (SELECT count(*) FROM drive_files WHERE purging) AS file_purges,
           count(*) FILTER (WHERE status='queued') AS notes_queued,
           count(*) FILTER (WHERE status='running') AS notes_running
      FROM aster_note_organizations WHERE status IN ('queued','running')";

const SCHEDULES: &str = "
    SELECT (SELECT count(*) FROM sessions
            WHERE last_active >= now() - interval '5 minutes') AS sessions_touched_5m,
           count(*) AS project_version_schedules,
           count(*) FILTER (WHERE next_run_at<=now()) AS project_versions_due
      FROM project_version_schedules";

// Statistics are sampled independently of regular MVCC tables. Restrict to
// this database, including idle clients and activity hidden by role permissions.
const CONNECTIONS: &str = "
    SELECT count(*) AS other_backends,
           count(*) FILTER (WHERE state='active') AS active,
           count(*) FILTER (WHERE state LIKE 'idle in transaction%') AS idle_in_transaction,
           count(*) FILTER (WHERE state IS NULL OR state='disabled') AS unknown_state,
           (SELECT count(*) FROM pg_catalog.pg_prepared_xacts
             WHERE database=current_database()) AS prepared_transactions,
           (SELECT count(*) FROM pg_catalog.pg_locks
             WHERE database=(SELECT oid FROM pg_catalog.pg_database WHERE datname=current_database())
               AND pid IS DISTINCT FROM pg_backend_pid() AND locktype='advisory'
               AND granted) AS other_advisory_locks
      FROM pg_catalog.pg_stat_activity
     WHERE datname=current_database() AND pid<>pg_backend_pid()";

// Each guard follows the corresponding down migration. Completed receipts
// protect against replays. They are distinct from pending deliveries.
const REMINDERS: &str = "SELECT count(*) AS reminders FROM astering_reminder_receipts";
const CLEANUP: &str = "SELECT count(*) AS account_cleanups FROM astering_account_cleanup";
const HOOKS: &str = "
    SELECT count(*) FILTER (WHERE lease IS NULL) AS webhooks_waiting,
           count(*) FILTER (WHERE lease IS NOT NULL AND available_at>now()) AS webhooks_leased,
           count(*) FILTER (WHERE lease IS NOT NULL AND available_at<=now()) AS webhooks_expired
      FROM astering_webhook_outbox";
const MAIL: &str = "
    SELECT count(*) FILTER (WHERE sending_at IS NULL) AS mail_waiting,
           count(*) FILTER (WHERE sending_at IS NOT NULL) AS mail_in_flight_or_unknown
      FROM astering_notification_outbox";
const OVERDUE: &str = "
    SELECT count(*) FILTER (WHERE NOT processed) AS overdue_pending,
           count(*) FILTER (WHERE processed) AS overdue_processed
      FROM astering_overdue_receipts";
const WARNINGS: &str = "
    SELECT count(*) FILTER (WHERE finished_at IS NULL AND sending_at IS NULL) AS warnings_waiting,
           count(*) FILTER (WHERE finished_at IS NULL AND sending_at IS NOT NULL) AS warnings_in_flight_or_unknown,
           count(*) FILTER (WHERE finished_at IS NOT NULL) AS warnings_finished
      FROM astering_account_warnings";
const TOTP: &str = "
    SELECT count(*) AS sign_in_replay_windows FROM aster_totp_replay
     WHERE last_step>floor(extract(epoch FROM now())/30)::bigint
        OR floor(extract(epoch FROM now())/30)::bigint-1<=ANY(used_steps)";
const RECEIPTS: &str = "
    SELECT count(*) AS cleanup_confirmations FROM astering_cleanup_receipts
     WHERE expires_at>floor(extract(epoch FROM now()))::bigint";
const NOTES: &str = "
    SELECT count(*) AS note_creations FROM astering_note_creations WHERE expires_at>now()";
const COMPASS: &str = "
    SELECT count(*) AS compass_creations FROM astering_compass_creations WHERE expires_at>now()";
const COMPASS_AUDIENCES: &str =
    "SELECT count(*) AS compass_audiences FROM astering_compass_audiences";
const TASKS: &str = "
    SELECT count(*) AS task_creations FROM astering_task_creations WHERE expires_at>now()";
const WELLNESS: &str = "
    SELECT (SELECT count(*) FROM astering_wellness_entries) AS wellness_entries,
           (SELECT count(*) FROM astering_wellness_photos) AS wellness_photos,
           (SELECT count(*) FROM astering_wellness_settings) AS wellness_settings,
           (SELECT count(*) FROM astering_wellness_shares) AS wellness_shares,
           (SELECT count(*) FROM astering_wellness_comments) AS wellness_comments";
const REST: &str = "
    SELECT (SELECT count(*) FROM astering_wellness_sleep) AS wellness_sleep,
           (SELECT count(*) FROM astering_wellness_reviews) AS wellness_reviews,
           (SELECT count(*) FROM astering_wellness_operations) AS wellness_operations";

pub(super) async fn read(db: &mut PgConnection, applied: usize) -> Check<Value> {
    let work = counts(db, WORK).await?;
    let observations = counts(db, SCHEDULES).await?;
    let mut holds = BTreeMap::new();
    for change in CHANGES.iter().take(applied) {
        let checks: &[&str] = match change.key {
            "0001_reminders" => &[REMINDERS],
            "0002_account_cleanup" => &[CLEANUP],
            "0003_webhooks" => &[HOOKS],
            "0004_realtime" | "0011_project_access" => &[],
            "0005_notification_mail" => &[MAIL, OVERDUE],
            "0006_account_warnings" => &[WARNINGS],
            "0007_totp_replay" => &[TOTP],
            "0008_cleanup_receipts" => &[RECEIPTS],
            "0009_note_creations" => &[NOTES],
            "0010_compass_creations" => &[COMPASS],
            "0012_task_creations" => &[TASKS],
            "0013_compass_audience" => &[COMPASS_AUDIENCES],
            "0014_wellness" => &[WELLNESS],
            "0015_wellness_rest" => &[REST],
            "0016_shared_writing" => &["SELECT (SELECT count(*) FROM astering_note_members) AS note_members,
                (SELECT count(*) FROM astering_note_activity WHERE kind<>'created') AS writing_events,
                (SELECT count(*) FROM compass_revisions WHERE actions IS NOT NULL) AS attributed_revisions"],
            "0017_wellness_gallery" => &["SELECT (SELECT count(*) FROM astering_wellness_uploads) AS staged_wellness_photos,
                (SELECT count(*) FROM astering_wellness_photos WHERE position<>0) AS additional_wellness_photos"],
            "0018_drive_library" => &["SELECT count(*) FILTER (WHERE origin_kind <> 'unknown') AS drive_origins,
                count(*) FILTER (WHERE temporary) AS drive_temporary FROM drive_files"],
            "0019_wellness_drive" => &["SELECT count(*) AS meal_originals FROM drive_files WHERE origin_kind='wellness'"],
            _ => return Err(UNAVAILABLE),
        };
        for sql in checks {
            holds.extend(counts(db, sql).await?);
        }
    }
    let connections = counts(db, CONNECTIONS).await?;
    let (observed, standby): (i64, bool) =
        sqlx::query_as("SELECT floor(extract(epoch FROM now()))::bigint,pg_is_in_recovery()")
            .fetch_one(db)
            .await
            .map_err(|_| UNAVAILABLE)?;
    Ok(json!({
        "format": 1,
        "observation_only": true,
        "snapshot_unix": observed,
        "standby": standby,
        "schema_revision": applied,
        "work": work,
        "recent_and_scheduled": observations,
        "rollback_holds": holds,
        "connections": connections,
        "not_observed": ["http_and_uploads", "recordings_and_streams", "agent_archive_and_automations",
                         "legacy_exports_and_process_queues", "external_delivery_results", "other_writers_outside_postgres"]
    }))
}
