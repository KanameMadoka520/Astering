//! Logical fingerprints of the original .81 projection. Compare copies made
//! while all writers are stopped, including sequence users outside this app.
//! No plaintext, row hashes or per-table digests leave the process.
use super::{BTreeMap, COLUMNS, Check, Digest, PgConnection, READ, Sha256};
use crate::schema::BASE;
use futures_util::TryStreamExt;
use serde::Serialize;

#[derive(Serialize)]
pub(super) struct Inventory {
    pub rows: BTreeMap<&'static str, u64>,
    pub records_sha256: String,
    pub sequences: usize,
    pub sequences_sha256: String,
}

fn order(table: &str) -> &'static str {
    match table {
        "migration" | "sessions" | "aster_account_devices" | "ai_connection_shares" => {
            r#"id COLLATE "C""#
        }
        "drive_files" => "file_id",
        "favorites" => "entity_id,user_id,kind",
        "project_ancestors" => "ancestor_id,project_id",
        "project_announcements"
        | "project_task_counters"
        | "project_version_counters"
        | "project_version_schedules" => "project_id",
        "task_routines" => "task_id",
        "task_buckets" | "task_positions" => "task_id,project_view_id",
        "task_index_aliases" => r#"project_id,"index""#,
        "task_unread_statuses" => "task_id,user_id",
        _ => "id",
    }
}

pub(super) async fn inspect(db: &mut PgConnection) -> Check<Inventory> {
    sqlx::raw_sql("SET LOCAL datestyle='ISO, YMD'; SET LOCAL extra_float_digits=3; SET LOCAL bytea_output='hex'; SET LOCAL row_security=off;")
        .execute(&mut *db).await.map_err(|_|READ)?;
    let mut tables = BTreeMap::<_, Vec<_>>::new();
    for line in COLUMNS.lines() {
        let mut parts = line.split('|');
        let table = parts.next().ok_or(READ)?;
        let field = parts.next().ok_or(READ)?;
        tables
            .entry(table)
            .or_default()
            .push(format!("\"{field}\""));
    }
    let mut rows = BTreeMap::new();
    let mut records = Sha256::new();
    for (table, fields) in tables {
        let sql = format!(
            "COPY (SELECT {} FROM public.\"{table}\" ORDER BY {}) TO STDOUT WITH (FORMAT text, ENCODING 'UTF8')",
            fields.join(","),
            order(table)
        );
        let mut stream = db.copy_out_raw(&sql).await.map_err(|_| READ)?;
        let mut content = Sha256::new();
        let mut count = 0u64;
        while let Some(chunk) = stream.try_next().await.map_err(|_| READ)? {
            // COPY text escapes field newlines, even in bytea, JSON or notes.
            count += chunk.iter().filter(|b| **b == b'\n').count() as u64;
            content.update(chunk);
        }
        records.update(table);
        records.update([0]);
        records.update(content.finalize());
        rows.insert(table, count);
    }
    let mut sequences = 0;
    let mut seq = Sha256::new();
    for name in BASE
        .lines()
        .filter_map(|s| s.strip_prefix("CREATE SEQUENCE public."))
    {
        let (last, called) =
            sqlx::QueryBuilder::<sqlx::Postgres>::new("SELECT last_value,is_called FROM public.\"")
                .push(name)
                .push('"')
                .build_query_as::<(i64, bool)>()
                .fetch_one(&mut *db)
                .await
                .map_err(|_| READ)?;
        sequences += 1;
        seq.update(name);
        seq.update([0]);
        seq.update(last.to_be_bytes());
        seq.update([u8::from(called)]);
    }
    if rows.len() != 68 || sequences != 52 {
        return Err(READ);
    }
    Ok(Inventory {
        rows,
        records_sha256: format!("{:x}", records.finalize()),
        sequences,
        sequences_sha256: format!("{:x}", seq.finalize()),
    })
}
