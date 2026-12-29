use crate::{
    Issue, Result,
    model::{self, Catalog, Kind, Row, Table},
};
use futures_util::{StreamExt, stream::BoxStream};
use sqlx::{
    Connection, Database, MySql, MySqlConnection, QueryBuilder, Row as _, SqlStr, Sqlite,
    SqliteConnection,
    mysql::{MySqlConnectOptions, MySqlSslMode},
    sqlite::SqliteConnectOptions,
};
use std::collections::{BTreeMap, BTreeSet};
use std::env;

pub enum Source {
    File(SqliteConnection),
    Network(MySqlConnection),
}
type SchemaInfo = (Vec<(String, String)>, Vec<String>, Vec<(String, i64)>);
pub type Sequences = BTreeMap<String, i64>;

fn variable(name: &str) -> Result<String> {
    env::var(name).map_err(|_| Issue("missing source configuration"))
}

fn projection<DB: Database>(name: &'static str, fields: &Table, sqlite: bool) -> SqlStr {
    // Only the built-in catalog supplies the table and column identifiers.
    // The source inventory is checked separately and never enters a query.
    let mut query = QueryBuilder::<DB>::new("SELECT ");
    let mut columns = query.separated(",");
    for field in fields {
        let column = field.name;
        match field.kind {
            Kind::Float => columns.push(format_args!("`{column}`")),
            Kind::Bytes => columns.push(format_args!(
                "CASE WHEN `{column}` IS NOT NULL THEN hex(`{column}`) END"
            )),
            _ if sqlite => columns.push(format_args!("CAST(`{column}` AS TEXT)")),
            _ => columns.push(format_args!(
                "CAST(`{column}` AS CHAR CHARACTER SET utf8mb4)"
            )),
        };
    }
    query.push(format_args!(" FROM `{name}`"));
    query.into_sql()
}

impl Source {
    pub async fn open(name: &str) -> Result<Self> {
        match name {
            "sqlite" => {
                let path = variable("TRANSFER_SQLITE_FILE")?;
                let opts = SqliteConnectOptions::new()
                    .filename(path)
                    .read_only(true)
                    .create_if_missing(false);
                let mut db = SqliteConnection::connect_with(&opts).await?;
                for statement in ["PRAGMA trusted_schema=OFF", "PRAGMA query_only=ON", "BEGIN"] {
                    sqlx::raw_sql(statement).execute(&mut db).await?;
                }
                let check: String = sqlx::query_scalar("PRAGMA quick_check")
                    .fetch_one(&mut db)
                    .await?;
                if check != "ok" {
                    return Err(Issue("SQLite integrity check failed"));
                }
                Ok(Self::File(db))
            }
            "mysql" | "mariadb" => {
                let tls = if env::var("TRANSFER_NETWORK").as_deref() == Ok("isolated-lab") {
                    MySqlSslMode::Disabled
                } else {
                    MySqlSslMode::VerifyIdentity
                };
                let mut opts = MySqlConnectOptions::new()
                    .host(&variable("TRANSFER_MYSQL_HOST")?)
                    .port(
                        env::var("TRANSFER_MYSQL_PORT")
                            .unwrap_or_else(|_| "3306".into())
                            .parse()
                            .map_err(|_| Issue("invalid source port"))?,
                    )
                    .database(&variable("TRANSFER_MYSQL_DB")?)
                    .username(&variable("TRANSFER_MYSQL_USER")?)
                    .password(&variable("TRANSFER_MYSQL_PASSWORD")?)
                    .ssl_mode(tls)
                    .charset("utf8mb4")
                    .collation("utf8mb4_unicode_ci");
                if let Some(path) = env::var_os("TRANSFER_MYSQL_CA") {
                    opts = opts.ssl_ca(path)
                }
                let mut db = MySqlConnection::connect_with(&opts).await?;
                if name == "mysql" {
                    sqlx::raw_sql("SET SESSION information_schema_stats_expiry = 0")
                        .execute(&mut db)
                        .await?;
                }
                for statement in [
                    "SET SESSION TIME_ZONE = '+00:00'",
                    "SET TRANSACTION ISOLATION LEVEL REPEATABLE READ",
                    "START TRANSACTION WITH CONSISTENT SNAPSHOT, READ ONLY",
                ] {
                    sqlx::raw_sql(statement).execute(&mut db).await?;
                }
                let unsupported: i64 = sqlx::query_scalar(
                    "SELECT CAST(COUNT(*) AS SIGNED) FROM information_schema.tables
                     WHERE table_schema=DATABASE() AND COALESCE(engine,'')<>'InnoDB'",
                )
                .fetch_one(&mut db)
                .await
                .map_err(|_| Issue("storage engine check failed"))?;
                if unsupported != 0 {
                    return Err(Issue("only InnoDB snapshots are supported"));
                }
                Ok(Self::Network(db))
            }
            _ => Err(Issue("expected source sqlite, mysql or mariadb")),
        }
    }

    pub async fn validate(&mut self, catalog: &Catalog) -> Result<Sequences> {
        let (fields, ids, seq): SchemaInfo = match self {
            Self::File(db) => {
                let columns=sqlx::query_as("SELECT m.name,p.name FROM sqlite_master m JOIN pragma_table_info(m.name) p WHERE m.type='table' AND m.name NOT LIKE 'sqlite_%'").fetch_all(&mut *db).await?;
                let ids = sqlx::query_scalar("SELECT id FROM migration")
                    .fetch_all(&mut *db)
                    .await?;
                let seq = sqlx::query_as("SELECT name,seq FROM sqlite_sequence")
                    .fetch_all(db)
                    .await?;
                (columns, ids, seq)
            }
            Self::Network(db) => {
                let columns = sqlx::query_as(
                    "SELECT CAST(table_name AS CHAR CHARACTER SET utf8mb4),
                            CAST(column_name AS CHAR CHARACTER SET utf8mb4)
                     FROM information_schema.columns WHERE table_schema=DATABASE()",
                )
                .fetch_all(&mut *db)
                .await
                .map_err(|_| Issue("source column inventory failed"))?;
                let ids = sqlx::query_scalar(
                    "SELECT CAST(id AS CHAR CHARACTER SET utf8mb4) FROM migration",
                )
                .fetch_all(&mut *db)
                .await
                .map_err(|_| Issue("source migration ledger failed"))?;
                let seq = sqlx::query_as(
                    "SELECT CAST(table_name AS CHAR CHARACTER SET utf8mb4),
                            CAST(auto_increment - 1 AS SIGNED)
                     FROM information_schema.tables WHERE table_schema=DATABASE() AND auto_increment>0"
                ).fetch_all(db).await.map_err(|_|Issue("source auto-increment metadata failed"))?;
                (columns, ids, seq)
            }
        };
        let expected: BTreeSet<_> = catalog
            .iter()
            .flat_map(|(&k, v)| v.iter().map(move |f| (k.to_owned(), f.name.to_owned())))
            .collect();
        if fields.len() != expected.len() || fields.into_iter().collect::<BTreeSet<_>>() != expected
        {
            return Err(Issue("schema does not match the complete .81 baseline"));
        }
        if ids.len() != model::MIGRATIONS.lines().count()
            || ids.iter().map(String::as_str).collect::<BTreeSet<_>>()
                != model::MIGRATIONS.lines().collect()
        {
            return Err(Issue("unrecognized or incomplete migration ledger"));
        }
        Ok(seq.into_iter().collect())
    }

    pub fn stream<'a>(
        &'a mut self,
        name: &'static str,
        fields: &'a Table,
    ) -> BoxStream<'a, Result<Row>> {
        macro_rules! read {
            ($db:expr, $dialect:ty, $sqlite:literal) => {
                sqlx::query(projection::<$dialect>(name, fields, $sqlite))
                    .fetch($db)
                    .map(move |item| {
                        let raw = item?;
                        fields
                            .iter()
                            .enumerate()
                            .map(|(i, f)| {
                                let value = if f.kind == Kind::Float {
                                    raw.try_get::<Option<f64>, _>(i)?.map(|v| v.to_string())
                                } else {
                                    raw.try_get::<Option<String>, _>(i)?
                                };
                                Ok(model::cell(f, value)?)
                            })
                            .collect()
                    })
                    .boxed()
            };
        }
        match self {
            Self::File(db) => read!(db, Sqlite, true),
            Self::Network(db) => read!(db, MySql, false),
        }
    }
}
