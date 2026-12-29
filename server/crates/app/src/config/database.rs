//! Keep PostgreSQL transport and retention settings in one place. A direct
//! connection (backup, LISTEN or diagnostics) uses the same TLS options.
use super::{read, setting};
use crate::{Application, Shared};
use sqlx::postgres::{PgConnectOptions, PgPoolOptions, PgSslMode};
use std::{env, net::Ipv6Addr, sync::Weak, time::Duration};
use tokio::sync::mpsc;

type Check<T> = Result<T, &'static str>;

/// PostgreSQL startup options use either `-cname=value`, `-c name=value`
/// or `--name=value`. SQLx `options[search_path]` uses the second form.
fn namespaces(connection: &PgConnectOptions) -> impl Iterator<Item = &str> {
    connection
        .get_options()
        .unwrap_or_default()
        .split_ascii_whitespace()
        .filter_map(|arg| {
            let setting = arg
                .strip_prefix("-c")
                .or_else(|| arg.strip_prefix("--"))
                .unwrap_or(arg);
            let (key, value) = setting.split_once('=')?;
            (key.eq_ignore_ascii_case("search_path") || key.eq_ignore_ascii_case("search-path"))
                .then_some(value)
        })
}

/// Do not redirect a startup-selected data set to another tenant.
pub(crate) fn explicit_namespace(connection: &PgConnectOptions) -> bool {
    namespaces(connection).next().is_some()
}

/// The migration manifest, trigger bodies and backup formats name public
/// directly. Never silently inspect or edit public for a different namespace.
pub(crate) fn require_public(connection: &PgConnectOptions) -> Check<()> {
    if namespaces(connection).any(|value| {
        !value.eq_ignore_ascii_case("public") && !value.eq_ignore_ascii_case("public,pg_temp")
    }) {
        return Err(
            "This command requires the public schema. Check the PostgreSQL search_path and target database.",
        );
    }
    Ok(())
}

fn endpoint(raw: &str) -> Check<(&str, u16)> {
    const INVALID: &str = "Expected a PostgreSQL host, [IPv6]:port or absolute socket directory";
    if raw.is_empty() || raw.trim() != raw {
        return Err(INVALID);
    }
    if raw.parse::<Ipv6Addr>().is_ok() {
        return Ok((raw, 5432));
    }
    let (host, tail) = match raw.strip_prefix('[') {
        Some(addr) => {
            let (host, tail) = addr.split_once(']').ok_or(INVALID)?;
            host.parse::<Ipv6Addr>().map_err(|_| INVALID)?;
            (host, tail)
        }
        None => {
            let split = raw.find(':').unwrap_or(raw.len());
            let (host, tail) = raw.split_at(split);
            if host.is_empty()
                || (!host.starts_with('/')
                    && (host.contains(['[', ']', '/', '@', '?', '#'])
                        || host.contains(char::is_whitespace)))
            {
                return Err(INVALID);
            }
            (host, tail)
        }
    };
    let port = if tail.is_empty() {
        5432
    } else {
        tail.strip_prefix(':')
            .and_then(|n| n.parse::<u16>().ok())
            .filter(|n| *n > 0)
            .ok_or(INVALID)?
    };
    Ok((host, port))
}

pub(super) fn connect_options() -> Check<PgConnectOptions> {
    if setting("DATABASE_TYPE", "postgres") != "postgres" {
        return Err("Expected PostgreSQL");
    }
    if setting("DATABASE_SCHEMA", "public") != "public" {
        return Err("Only the public schema is supported");
    }
    let cert = setting("DATABASE_SSLCERT", "");
    let key = setting("DATABASE_SSLKEY", "");
    let root = setting("DATABASE_SSLROOTCERT", "");
    let connection = if let Ok(url) = env::var("DATABASE_URL") {
        // Explicit URL is authoritative. Do not silently drop a configured
        // CA or client certificate on a URL accepting plaintext fallback.
        let opts = url
            .parse::<PgConnectOptions>()
            .map_err(|_| "Invalid PostgreSQL connection string")?;
        if let Some(mode) = read("DATABASE_SSLMODE") {
            let mode = mode
                .parse::<PgSslMode>()
                .map_err(|_| "Invalid database sslmode")?;
            if std::mem::discriminant(&mode) != std::mem::discriminant(&opts.get_ssl_mode()) {
                return Err("DATABASE_URL and database.sslmode must agree");
            }
        }
        opts
    } else {
        let raw = read("DATABASE_HOST").ok_or("Missing database host")?;
        let (host, port) = endpoint(&raw)?;
        let mut opts = PgConnectOptions::new()
            .port(port)
            .username(&read("DATABASE_USER").ok_or("Missing database username")?)
            .password(&setting("DATABASE_PASSWORD", ""))
            .database(&read("DATABASE_DATABASE").ok_or("Missing database name")?)
            .ssl_mode(
                setting("DATABASE_SSLMODE", "disable")
                    .parse()
                    .map_err(|_| "Invalid database sslmode")?,
            );
        opts = if host.starts_with('/') {
            opts.socket(host)
        } else {
            opts.host(host)
        };
        opts
    };
    configure_tls(connection, &cert, &key, &root)
}
fn configure_tls(
    mut opts: PgConnectOptions,
    cert: &str,
    key: &str,
    root: &str,
) -> Check<PgConnectOptions> {
    if cert.is_empty() != key.is_empty() {
        return Err("PostgreSQL requires both database.sslcert and database.sslkey");
    }
    if cert.is_empty() && root.is_empty() {
        return Ok(opts);
    }
    if opts.get_socket().is_some()
        || !matches!(
            opts.get_ssl_mode(),
            PgSslMode::VerifyFull | PgSslMode::VerifyCa | PgSslMode::Require
        )
    {
        return Err("Use sslmode verify-full, verify-ca or require with PostgreSQL TLS files");
    }
    if !root.is_empty() {
        // pgx compatibility. Require + an explicit CA means verify the chain.
        if matches!(opts.get_ssl_mode(), PgSslMode::Require) {
            opts = opts.ssl_mode(PgSslMode::VerifyCa);
        }
        opts = opts.ssl_root_cert(root);
    }
    if !cert.is_empty() {
        opts = opts.ssl_client_cert(cert).ssl_client_key(key);
    }
    Ok(opts)
}

pub(crate) struct Limits {
    idle: usize,
    lifetime: Option<Duration>,
}
impl Limits {
    pub(crate) fn load() -> Check<Self> {
        let idle = setting("DATABASE_MAXIDLECONNECTIONS", "50")
            .parse::<usize>()
            .map_err(|_| "Expected nonnegative database.maxidleconnections")?;
        let millis = setting("DATABASE_MAXCONNECTIONLIFETIME", "1800000")
            .parse::<u64>()
            .map_err(|_| "Expected database.maxconnectionlifetime in milliseconds")?;
        if millis > i64::MAX as u64 / 1_000_000 {
            return Err("Invalid database.maxconnectionlifetime");
        }
        Ok(Self {
            idle,
            lifetime: (millis != 0).then(|| Duration::from_millis(millis)),
        })
    }

    pub(crate) fn options(self, open: u32) -> (PgPoolOptions, Option<Returns>) {
        let base = PgPoolOptions::new()
            .max_connections(open)
            .max_lifetime(self.lifetime)
            .idle_timeout(None);
        if self.idle >= open as usize {
            return (base, None);
        }
        if self.idle == 0 {
            return (
                base.after_release(|_, _| Box::pin(async { Ok(false) })),
                None,
            );
        }
        // SQLx supports a hard cap on open sessions and lifetimes, but has
        // no idle-count cap. Coalesce returns into a single bounded sweep,
        // never closing borrowed connections or waiting inside a DB callback.
        let (tx, rx) = mpsc::channel(1);
        let options = base.after_release(move |_, _| {
            let _ = tx.try_send(());
            Box::pin(async { Ok(true) })
        });
        (
            options,
            Some(Returns {
                rx,
                limit: self.idle,
            }),
        )
    }
}

pub(crate) struct Returns {
    rx: mpsc::Receiver<()>,
    limit: usize,
}
impl Returns {
    pub(crate) fn start(self, app: &Application) {
        tokio::spawn(self.drain(std::sync::Arc::downgrade(&app.0)));
    }
    async fn drain(mut self, app: Weak<Shared>) {
        let mut busy = false;
        loop {
            // SQLx pings after invoking after_release. A slow ping can run past
            // the first sweep. Recheck only while there are excess slots.
            tokio::select! {
                signal=self.rx.recv()=>{
                    if signal.is_none(){break}
                    tokio::time::sleep(Duration::from_millis(100)).await;
                }
                _=tokio::time::sleep(Duration::from_secs(2)),if busy=>{}
            }
            let Some(app) = app.upgrade() else { break };
            let count = app.pool.num_idle().saturating_sub(self.limit);
            for _ in 0..count {
                if app.pool.num_idle() <= self.limit {
                    break;
                }
                let Some(mut idle) = app.pool.try_acquire() else {
                    break;
                };
                idle.close_on_drop();
            }
            busy = app.pool.size() as usize > self.limit;
        }
    }
}

#[cfg(test)]
mod cancellation;

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn maintenance_never_selects_a_different_schema() {
        for (query, explicit, allowed) in [
            ("options=-cstatement_timeout%3D5000", false, true),
            ("options=-csearch_path%3Dpublic", true, true),
            ("options[search_path]=public,pg_temp", true, true),
            ("options[search_path]=tenant", true, false),
            ("options=-csearch_path%3Dtenant", true, false),
            ("options=--search-path%3Dtenant,public", true, false),
        ] {
            let options = format!("postgres://localhost/sample?{query}")
                .parse()
                .unwrap();
            assert_eq!(explicit_namespace(&options), explicit);
            assert_eq!(require_public(&options).is_ok(), allowed);
        }
    }
    #[test]
    fn hosts_and_ports_preserve_socket_and_v6() {
        for (raw, want) in [
            ("localhost", ("localhost", 5432)),
            ("host:1234", ("host", 1234)),
            ("[::1]:4000", ("::1", 4000)),
            ("::1", ("::1", 5432)),
            ("/var/run/postgresql:5433", ("/var/run/postgresql", 5433)),
        ] {
            assert_eq!(endpoint(raw).unwrap(), want);
        }
        for raw in [
            "host:0",
            "host:65536",
            "",
            ":4321",
            "[invalid]:5432",
            "db@other",
            "[::1]:",
        ] {
            assert!(endpoint(raw).is_err());
        }
    }
    #[test]
    fn partial_identity_and_tls_fallback_are_not_accepted() {
        let opts = || {
            PgConnectOptions::new()
                .host("127.0.0.1")
                .ssl_mode(PgSslMode::Require)
        };
        assert!(configure_tls(opts(), "cert", "", "").is_err());
        assert!(configure_tls(opts().ssl_mode(PgSslMode::Prefer), "cert", "key", "").is_err());
        assert!(matches!(
            configure_tls(opts(), "", "", "root")
                .unwrap()
                .get_ssl_mode(),
            PgSslMode::VerifyCa
        ));
    }
}
