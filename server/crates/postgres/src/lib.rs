//! Common target selection for the main server and the offline transfer tool.
//! Parsing never performs DNS lookups, changes the process environment or
//! includes a raw connection string in an error.
#![forbid(unsafe_code)]
use sqlx::{ConnectOptions, postgres::PgConnectOptions};
use std::net::IpAddr;

type Check<T> = Result<T, &'static str>;

fn inherited_address() -> Option<IpAddr> {
    std::env::var("PGHOSTADDR").ok()?.parse().ok()
}

/// Use the PostgreSQL URL's host and any explicit hostaddr as a pair.
pub fn from_url(raw: &str) -> Check<PgConnectOptions> {
    url_options(raw, inherited_address())
}

/// Guard a discrete host/port or Unix socket setting before opening the pool.
pub fn check_explicit_host(options: &PgConnectOptions) -> Check<()> {
    check_hostaddr(options, inherited_address())
}

// SQLx 0.9 retains PGHOSTADDR when setting a host and uses it for the
// TCP connection. An explicit configuration can opt in via URL hostaddr.
fn check_hostaddr(options: &PgConnectOptions, inherited: Option<IpAddr>) -> Check<()> {
    let host = options.get_host();
    if let Some(address) = inherited
        && options.get_socket().is_none()
        && !host.starts_with('/')
        && !host
            .trim_matches(['[', ']'])
            .parse::<IpAddr>()
            .is_ok_and(|host| host.to_canonical() == address.to_canonical())
    {
        return Err(
            "PGHOSTADDR overrides the configured PostgreSQL host. Unset PGHOSTADDR and verify the database target.",
        );
    }
    Ok(())
}

fn url_options(raw: &str, inherited: Option<IpAddr>) -> Check<PgConnectOptions> {
    const INVALID: &str = "Invalid PostgreSQL connection string";
    let url = raw.parse().map_err(|_| INVALID)?;
    let options = PgConnectOptions::from_url(&url).map_err(|_| INVALID)?;
    let explicit_host = url.host_str().is_some() || url.query_pairs().any(|(key, _)| key == "host");
    if explicit_host && !url.query_pairs().any(|(key, _)| key == "hostaddr") {
        check_hostaddr(&options, inherited)?;
    }
    Ok(options)
}

#[cfg(test)]
mod tests {
    use super::*;
    use sqlx::postgres::PgSslMode;

    #[test]
    fn inherited_hostaddr_cannot_replace_the_configured_tcp_host() {
        let inherited = Some("192.0.2.10".parse().unwrap());
        for (host, allowed) in [
            ("db.fixture.invalid", false),
            ("192.0.2.11", false),
            ("192.0.2.10", true),
            ("::ffff:192.0.2.10", true),
        ] {
            let options = PgConnectOptions::new().host(host);
            assert_eq!(check_hostaddr(&options, inherited).is_ok(), allowed);
        }
        let socket = PgConnectOptions::new().socket("/tmp/pg-fixture");
        assert!(check_hostaddr(&socket, inherited).is_ok());
        for (url, allowed) in [
            ("postgres://other.fixture.invalid/fixture", false),
            ("postgres:///fixture?host=other.fixture.invalid", false),
            ("postgres://192.0.2.11/fixture?host=192.0.2.10", true),
            ("postgres:///fixture", true),
            ("postgres:///fixture?host=%2Ftmp%2Fpg-fixture", true),
            (
                "postgres://db.fixture.invalid/fixture?hostaddr=192.0.2.11",
                true,
            ),
            (
                "postgres://db.fixture.invalid/fixture?hostaddr=invalid",
                false,
            ),
        ] {
            assert_eq!(url_options(url, inherited).is_ok(), allowed);
        }
        let tls = url_options(
            "postgres://db.fixture.invalid/fixture?host%61ddr=192.0.2.11&sslmode=verify-full",
            inherited,
        )
        .unwrap();
        assert_eq!(tls.get_host(), "db.fixture.invalid");
        let effective = tls.to_url_lossy();
        assert_eq!(
            effective
                .query_pairs()
                .find(|(key, _)| key == "hostaddr")
                .unwrap()
                .1,
            "192.0.2.11"
        );
        assert!(matches!(tls.get_ssl_mode(), PgSslMode::VerifyFull));
        assert!(
            url_options(
                "postgres://[2001:db8::1]/fixture",
                Some("2001:0db8:0:0:0:0:0:1".parse().unwrap()),
            )
            .is_ok()
        );
        assert!(url_options("postgres://db.fixture.invalid/fixture", None).is_ok());
    }
}
