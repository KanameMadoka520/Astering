//! .81 could load deployment settings that don't map to this runtime. Accept
//! explicitly inactive defaults. Fail before opening a listener if using the
//! candidate would expose data, silently drop a proxy, or change trust policy.
use super::{read, setting};
use std::time::Duration;
use zeroize::Zeroizing;

type Result<T> = std::result::Result<T, &'static str>;

fn disabled(flag: &str, reason: &'static str) -> Result<()> {
    match setting(flag, "false").as_str() {
        "0" | "false" => Ok(()),
        _ => Err(reason),
    }
}
fn empty(key: &str, reason: &'static str) -> Result<()> {
    if Zeroizing::new(setting(key, "")).is_empty() {
        Ok(())
    } else {
        Err(reason)
    }
}
fn check_timeout(raw: &str) -> Result<u64> {
    raw.parse::<u64>()
        .ok()
        .filter(|n| *n <= 3600)
        .ok_or("Set outgoingrequests.timeoutseconds to an integer between 0 and 3600.")
}

const PROXY: &str = "Outgoing HTTP proxies are not supported. Do not start a direct client with outgoingrequests.proxyurl or webhooks.proxyurl configured.";
const PRIVATE: &str = "Private network access cannot be enabled globally. Disable outgoingrequests.allownonroutableips and webhooks.allownonroutableips.";

pub(crate) fn private_mcp() -> Result<Option<astering_agent_runtime::mcp::PrivateRoute>> {
    const INVALID: &str = "Check ASTERING_MCP_PRIVATE_UPSTREAM. Provide one user_id, connection_id, exact HTTPS URL and RFC1918 IPv4 address. Optional ca_pem must be one trusted PEM certificate.";
    match std::env::var("ASTERING_MCP_PRIVATE_UPSTREAM") {
        Err(std::env::VarError::NotPresent) => Ok(None),
        Ok(value) => astering_agent_runtime::mcp::PrivateRoute::parse(&value)
            .map(Some)
            .map_err(|_| INVALID),
        _ => Err(INVALID),
    }
}
pub(crate) fn private_models() -> Result<astering_agent_runtime::trusted_models::ModelRoutes> {
    const INVALID: &str = "Check ASTERING_MODEL_PRIVATE_UPSTREAMS. Supply distinct account and connection ids with an exact HTTPS base, REST protocol and RFC1918 IPv4 address.";
    match std::env::var("ASTERING_MODEL_PRIVATE_UPSTREAMS") {
        Err(std::env::VarError::NotPresent) => Ok(Default::default()),
        Ok(value) => {
            astering_agent_runtime::trusted_models::ModelRoutes::parse(&value).map_err(|_| INVALID)
        }
        _ => Err(INVALID),
    }
}
pub(crate) fn private_planka() -> Result<Option<astering_agent_runtime::trusted_planka::Site>> {
    const INVALID: &str = "Check ASTERING_PLANKA_PRIVATE_UPSTREAM. Supply one account id, an exact HTTPS URL ending in /api, and an RFC1918 IPv4 address.";
    match std::env::var("ASTERING_PLANKA_PRIVATE_UPSTREAM") {
        Err(std::env::VarError::NotPresent) => Ok(None),
        Ok(value) => astering_agent_runtime::trusted_planka::Site::parse(&value)
            .map(Some)
            .map_err(|_| INVALID),
        _ => Err(INVALID),
    }
}
pub(super) fn check() -> Result<()> {
    private_mcp()?;
    private_models()?;
    private_planka()?;
    for (flag, reason) in [
        (
            "SERVICE_ENABLEOPENIDTEAMUSERSEARCH",
            "Invalid service.enableopenidteamusersearch",
        ),
        (
            "SERVICE_ENABLEPUBLICTEAMS",
            "Invalid service.enablepublicteams",
        ),
    ] {
        if read(flag).is_some_and(|value| value.parse::<bool>().is_err()) {
            return Err(reason);
        }
    }
    check_timeout(&setting("OUTGOINGREQUESTS_TIMEOUTSECONDS", "30"))?;
    disabled("OUTGOINGREQUESTS_ALLOWNONROUTABLEIPS", PRIVATE)?;
    disabled("WEBHOOKS_ALLOWNONROUTABLEIPS", PRIVATE)?;
    for key in [
        "OUTGOINGREQUESTS_PROXYURL",
        "WEBHOOKS_PROXYURL",
        "OUTGOINGREQUESTS_PROXYPASSWORD",
        "WEBHOOKS_PROXYPASSWORD",
    ] {
        empty(key, PROXY)?;
    }
    crate::telemetry::reports::check()?;
    disabled(
        "PLUGINS_ENABLED",
        "Go plugins cannot be loaded by this runtime. Migrate required integrations before disabling plugins.enabled.",
    )?;
    if let Some(loader) = read("PLUGINS_LOADER")
        && !matches!(loader.as_str(), "native" | "yaegi")
    {
        return Err(
            "Unknown plugins.loader. Legacy native and yaegi can be retained only with plugins disabled.",
        );
    }
    if !matches!(
        setting("DATABASE_TLS", "false").as_str(),
        "" | "0" | "false"
    ) {
        return Err(
            "database.tls is a MySQL setting. For PostgreSQL use database.sslmode and database.sslrootcert.",
        );
    }
    // Do not mistake a file database for an empty cluster. PostgreSQL may
    // safely retain an unused path from a shared template.
    if read("DATABASE_PATH").is_some_and(|s| !s.is_empty())
        && read("DATABASE_TYPE").as_deref() != Some("postgres")
        && std::env::var_os("DATABASE_URL").is_none()
    {
        return Err(
            "database.path requires offline SQLite migration. Set database.type=postgres for PostgreSQL.",
        );
    }
    Ok(())
}

pub(crate) fn outgoing(max_seconds: u64) -> Duration {
    bounded(
        check_timeout(&setting("OUTGOINGREQUESTS_TIMEOUTSECONDS", "30")).unwrap_or(30),
        max_seconds,
    )
}
fn bounded(seconds: u64, max_seconds: u64) -> Duration {
    Duration::from_secs(if seconds == 0 {
        max_seconds
    } else {
        max_seconds.min(seconds)
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn legacy_timeouts_only_shorten_local_deadlines() {
        assert_eq!(bounded(0, 30).as_secs(), 30);
        assert_eq!(bounded(30, 5).as_secs(), 5);
        assert_eq!(bounded(2, 5).as_secs(), 2);
        assert_eq!(bounded(3600, 30).as_secs(), 30);
        for raw in ["-1", "1s", "3601", ""] {
            assert!(check_timeout(raw).is_err())
        }
    }
}
