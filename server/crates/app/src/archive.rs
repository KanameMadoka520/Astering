//! Offline, trusted backups. No connections to providers, job runners or
//! secret-bearing configuration restoration on the CLI data path.
mod dump;
mod legacy;
mod restore;

use crate::{Config, schema};
use astering_records::{Table, catalog};
use futures_util::TryStreamExt;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use sqlx::{Connection, PgConnection};
use std::collections::{BTreeMap, BTreeSet};
use std::fs::File;
use std::io::{self, Read, Write};
use std::path::{Path, PathBuf};

type Outcome<T> = Result<T, Failure>;
#[derive(Debug)]
struct Failure(&'static str);
impl From<sqlx::Error> for Failure {
    fn from(_: sqlx::Error) -> Self {
        Self("Database operation failed, check migrations and permissions")
    }
}
impl From<io::Error> for Failure {
    fn from(e: io::Error) -> Self {
        Self(match e.kind() {
            io::ErrorKind::StorageFull => "Archive storage full",
            io::ErrorKind::AlreadyExists => "Refusing to overwrite an existing destination",
            _ => "Archive file access or integrity check failed",
        })
    }
}
impl From<zip::result::ZipError> for Failure {
    fn from(_: zip::result::ZipError) -> Self {
        Self("Invalid ZIP or unsupported compression")
    }
}
impl From<serde_json::Error> for Failure {
    fn from(_: serde_json::Error) -> Self {
        Self("Invalid archive data")
    }
}
const FORMAT: &str = "astering-pg-text-v1";
const INVALID: Failure = Failure("Unrecognized, incomplete or damaged backup");
const USAGE: &str = "dump [-p DIRECTORY] [-f NAME] | restore FILE --preserve-config [--dry-run]";
const ADDITIONS: &[&str] = &[
    "astering_reminder_state",
    "astering_reminder_receipts",
    "astering_account_cleanup",
    "astering_webhook_outbox",
    "astering_notification_outbox",
    "astering_overdue_state",
    "astering_overdue_receipts",
    "astering_account_warnings",
    "aster_totp_replay",
];
const CURRENT: usize = 7;

#[derive(Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Manifest {
    format: String,
    revision: usize,
    entries: BTreeMap<String, Entry>,
    sequences: BTreeMap<String, (i64, bool)>,
}
#[derive(Debug, Serialize, Deserialize, PartialEq, Eq)]
struct Entry {
    bytes: u64,
    sha256: String,
}
#[derive(Default)]
struct Hash {
    bytes: u64,
    hasher: Sha256,
}
impl Hash {
    fn add(&mut self, chunk: &[u8]) {
        self.hasher.update(chunk);
        self.bytes += chunk.len() as u64;
    }
    fn done(self) -> Entry {
        Entry {
            bytes: self.bytes,
            sha256: format!("{:x}", self.hasher.finalize()),
        }
    }
}

fn tables(rev: usize) -> Outcome<Vec<&'static str>> {
    if !matches!(rev, 0 | CURRENT) {
        return Err(Failure(
            "Partial migration. Use a PostgreSQL snapshot or finish a rehearsed migration first",
        ));
    }
    let mut list: Vec<_> = catalog().into_keys().collect();
    if rev == CURRENT {
        list.extend(ADDITIONS);
    }
    Ok(list)
}

fn ident(name: &str) -> bool {
    !name.is_empty()
        && name
            .bytes()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == b'_')
}

// Keep a single deterministic layout across PostgreSQL releases. The
// derived reminder minute is always assigned by the destination.
async fn relation(db: &mut PgConnection, table: &str) -> Outcome<String> {
    let fields: Vec<String> = sqlx::query_scalar(
        "SELECT attname::text FROM pg_attribute WHERE attrelid=$1::regclass
       AND attnum>0 AND NOT attisdropped ORDER BY attname::text COLLATE \"C\"",
    )
    .bind(format!("public.{table}"))
    .fetch_all(db)
    .await?;
    if fields.is_empty() || !ident(table) || fields.iter().any(|f| !ident(f)) {
        return Err(INVALID);
    }
    let columns = fields
        .into_iter()
        .filter(|f| !(table == "astering_reminder_receipts" && f == "trigger_minute"))
        .map(|n| format!("\"{n}\""))
        .collect::<Vec<_>>()
        .join(",");
    Ok(format!("public.\"{table}\"({columns})"))
}
async fn inventory(db: &mut PgConnection, rev: usize) -> Outcome<Vec<String>> {
    let rows: Vec<(String, String)> = sqlx::query_as(
        "SELECT relname::text,relkind::text FROM pg_class WHERE relnamespace='public'::regnamespace
         AND relkind IN ('S','r','p') ORDER BY relname",
    )
    .fetch_all(db)
    .await?;
    let mut required: BTreeSet<_> = tables(rev)?.into_iter().collect();
    if rev == CURRENT {
        required.insert("astering_schema_versions");
    }
    let mut sequences = Vec::new();
    for (name, kind) in rows {
        if !ident(&name) {
            return Err(INVALID);
        }
        if kind == "S" {
            sequences.push(name)
        } else if !required.remove(name.as_str()) {
            return Err(Failure("Unrecognized table, refusing partial backup"));
        }
    }
    if !required.is_empty() {
        return Err(INVALID);
    }
    Ok(sequences)
}

async fn connect(cfg: &Config) -> Outcome<PgConnection> {
    let mut conn = PgConnection::connect_with(&cfg.database).await?;
    sqlx::raw_sql("SET search_path=public,pg_temp; SET lock_timeout='5s'; SET statement_timeout='15min';
         SET TIME ZONE 'UTC'; SET datestyle='ISO, YMD'; SET extra_float_digits=3; SET bytea_output='hex';")
        .execute(&mut conn).await?;
    Ok(conn)
}

impl Config {
    pub async fn archive_command(&self, args: &[String]) -> Result<(), &'static str> {
        if crate::config::setting("FILES_TYPE", "local") != "local" {
            return Err(
                "Use a consistent object-store snapshot alongside the database and private directories",
            );
        }
        let Some((cmd, opts)) = args.split_first() else {
            return Err(USAGE);
        };
        match cmd.as_str() {
            "dump" => dump::run(self, opts).await,
            "restore" => restore::run(self, opts).await,
            _ => return Err(USAGE),
        }
        .map_err(|e| e.0)
    }
}
