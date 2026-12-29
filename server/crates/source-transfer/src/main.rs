#![forbid(unsafe_code)]
//! Offline bridge for a stopped .81 source and an empty, isolated PostgreSQL
//! target. Nothing is written to the source. Never print data or connection strings.
mod files;
use astering_records as model;
impl From<model::Issue> for Issue {
    fn from(e: model::Issue) -> Self {
        Self(e.0)
    }
}
mod source;
use futures_util::TryStreamExt;
use model::{Checksum, Kind, Table};
use source::Source;
use sqlx::{Connection, PgConnection, Postgres, QueryBuilder, Row as _};
use std::env;

const BASE: &str = include_str!("../../../migrations/base/structure.sql");
#[derive(Debug)]
struct Issue(&'static str);
type Result<T> = std::result::Result<T, Issue>;
impl From<sqlx::Error> for Issue {
    fn from(e: sqlx::Error) -> Self {
        match e {
            sqlx::Error::ColumnDecode { .. } | sqlx::Error::Decode(_) => {
                Issue("unsupported database value")
            }
            sqlx::Error::Database(d) => {
                if let Some(err) = d.try_downcast_ref::<sqlx::mysql::MySqlDatabaseError>() {
                    eprintln!("Source error number {}", err.number())
                }
                Issue("database rejected statement")
            }
            _ => Issue("database connection or protocol error"),
        }
    }
}

async fn copy(
    db: &mut PgConnection,
    source: &mut Source,
    name: &'static str,
    fields: &Table,
) -> Result<Checksum> {
    // COPY requires real identifiers. These are from the built-in .81
    // catalog, which checks every name before it can enter a statement.
    let mut command = QueryBuilder::<Postgres>::new("COPY public.");
    command.push(format_args!("\"{name}\" ("));
    let mut columns = command.separated(",");
    for field in fields {
        columns.push(format_args!("\"{}\"", field.name));
    }
    command.push(") FROM STDIN WITH (FORMAT text, ENCODING 'UTF8')");
    let command = command.into_sql();
    let mut stream = source.stream(name, fields);
    let mut expected = Checksum::default();
    let mut sink = db.copy_in_raw(command.as_ref()).await?;
    let mut buf = Vec::with_capacity(128 * 1024);
    let result: Result<()> = async {
        while let Some(row) = stream.try_next().await? {
            expected.add(&row);
            model::encode(&mut buf, &row);
            if buf.len() >= 128 * 1024 {
                sink.send(&buf[..]).await?;
                buf.clear()
            }
        }
        if !buf.is_empty() {
            sink.send(&buf[..]).await?;
        }
        Ok(())
    }
    .await;
    if let Err(e) = result {
        let _ = sink.abort("source row rejected").await;
        return Err(e);
    }
    if sink.finish().await? != expected.count {
        return Err(Issue("COPY row count mismatch"));
    }
    Ok(expected)
}

async fn verify(
    db: &mut PgConnection,
    name: &'static str,
    fields: &Table,
    expected: &Checksum,
) -> Result<()> {
    let mut query = QueryBuilder::<Postgres>::new("SELECT ");
    let mut columns = query.separated(",");
    for field in fields {
        match field.kind {
            Kind::Bytes => columns.push(format_args!("encode(\"{}\",'hex')", field.name)),
            _ => columns.push(format_args!("\"{}\"::text", field.name)),
        };
    }
    query.push(format_args!(" FROM public.\"{name}\""));
    let mut output = query.build().fetch(db);
    let mut actual = Checksum::default();
    while let Some(row) = output.try_next().await? {
        let values = fields
            .iter()
            .enumerate()
            .map(|(i, f)| -> Result<_> { Ok(model::cell(f, row.try_get(i)?)?) })
            .collect::<Result<_>>()?;
        actual.add(&values)
    }
    if actual != *expected {
        return Err(Issue("destination values differ from source"));
    }
    Ok(())
}

async fn reset_sequence(db: &mut PgConnection, table: &'static str, source: i64) -> Result<()> {
    // All .81 auto-generated keys are bigint id. A deleted high-water key
    // must not be handed to another user or file after a conversion.
    let mut query = QueryBuilder::<Postgres>::new("SELECT coalesce(max(id),0) FROM public.");
    query.push(format_args!("\"{table}\""));
    let max: i64 = query.build_query_scalar().fetch_one(&mut *db).await?;
    let last = max.max(source);
    if last == i64::MAX {
        return Err(Issue("sequence exhausted"));
    }
    sqlx::query("SELECT setval($1::regclass,$2,$3)")
        .bind(format!("public.{table}_id_seq"))
        .bind(last.max(1))
        .bind(last > 0)
        .execute(db)
        .await?;
    Ok(())
}

async fn run() -> Result<()> {
    let args = env::args().skip(1).collect::<Vec<_>>();
    if args.as_slice() == ["stage-files"] || args.as_slice() == ["verify-files"] {
        files::Trees::from_env()?.inspect(args[0] == "stage-files")?;
        return Ok(());
    }
    if args.len() != 2
        || !matches!(
            args[1].as_str(),
            "preflight" | "rehearse" | "copy-into-empty"
        )
    {
        return Err(Issue(
            "usage: astering-source-transfer sqlite|mysql|mariadb preflight|rehearse|copy-into-empty",
        ));
    }
    let schema = model::catalog();
    let mut source = Source::open(&args[0]).await?;
    let seq = source.validate(&schema).await?;
    println!(
        "source .81: {} tables, {} migration IDs",
        schema.len(),
        model::MIGRATIONS.lines().count()
    );
    if args[1] == "preflight" {
        return Ok(());
    }
    let staged = files::Trees::from_env()?.inspect(false)?;
    let url = env::var("TRANSFER_TARGET_URL").map_err(|_| Issue("TRANSFER_TARGET_URL required"))?;
    let target = astering_postgres::from_url(&url).map_err(Issue)?;
    let mut conn = PgConnection::connect_with(&target).await?;
    let mut db = conn.begin().await?;
    sqlx::raw_sql("SET LOCAL search_path=public,pg_temp; SET LOCAL lock_timeout='5s'; SET LOCAL statement_timeout='15min'; SET LOCAL TIME ZONE 'UTC'; SET LOCAL datestyle='ISO, YMD'; SET LOCAL extra_float_digits=3;").execute(&mut *db).await?;
    let safe:bool=sqlx::query_scalar("SELECT pg_try_advisory_xact_lock(18311991,301) AND NOT EXISTS(SELECT FROM pg_class WHERE relnamespace='public'::regnamespace) AND NOT EXISTS(SELECT FROM pg_proc WHERE pronamespace='public'::regnamespace)").fetch_one(&mut *db).await?;
    if !safe {
        return Err(Issue("target public schema must be empty and unlocked"));
    }
    sqlx::raw_sql(BASE).execute(&mut *db).await?;
    let mut total = 0;
    for (name, fields) in &schema {
        eprintln!("checking {name}");
        let expected = copy(&mut db, &mut source, name, fields).await?;
        verify(&mut db, name, fields, &expected).await?;
        if fields.iter().any(|f| f.serial) {
            reset_sequence(&mut db, name, seq.get(*name).copied().unwrap_or_default()).await?;
        }
        total += expected.count;
    }
    files::verify_records(&mut db, &staged).await?;
    if args[1] == "rehearse" {
        db.rollback().await?;
        println!("rehearsal rolled back after verifying {total} rows");
    } else {
        db.commit()
            .await
            .map_err(|_| Issue("commit not acknowledged, inspect target before retrying"))?;
        println!(
            "verified and copied {total} rows into a fresh .81 database. Use the verified staged file root and restore service settings separately."
        );
    }
    Ok(())
}

#[tokio::main]
async fn main() -> std::process::ExitCode {
    match run().await {
        Ok(()) => std::process::ExitCode::SUCCESS,
        Err(e) => {
            eprintln!("Transfer stopped: {}", e.0);
            std::process::ExitCode::FAILURE
        }
    }
}
