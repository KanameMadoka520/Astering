mod compatibility;
pub(crate) mod database;
mod defaults;
mod file;
mod policy;
pub(crate) use policy::{outgoing, private_mcp, private_models, private_planka};
use sqlx::postgres::PgConnectOptions;
use std::{env, net::SocketAddr, path::PathBuf, time::Duration};

pub struct Config {
    pub address: SocketAddr,
    pub(crate) secret: String,
    pub(crate) public_url: String,
    pub(crate) auth: astering_identity::IdentityConfig,
    pub(crate) openid_images: Option<crate::openid::Pending>,
    pub(crate) database: PgConnectOptions,
    pub(crate) connections: u32,
    pub(crate) files: PathBuf,
    pub(crate) page_max: u32,
    pub(crate) web_root: Option<PathBuf>,
}

pub(crate) fn object_prefix() -> String {
    file::configured("S3_RAW_PREFIX").unwrap_or_else(|| setting("FILES_BASEPATH", "files"))
}

pub(crate) fn read(key: &str) -> Option<String> {
    file::configured(key).or_else(|| environment(key).map(|raw| compatibility::value(key, raw)))
}
fn environment(key: &str) -> Option<String> {
    env::var(format!("ASTERING_{key}"))
        .ok()
        .or_else(|| env::var(format!("VIKUNJA_{key}")).ok())
}

pub(crate) fn setting(key: &str, default: &str) -> String {
    read(key).unwrap_or_else(|| default.into())
}
// Go duration components as used by .81. Negative values select the disabled or default interval.
pub(crate) fn duration(text: &str) -> Option<Duration> {
    let text = text.trim();
    let mut input = text.strip_prefix(['-', '+']).unwrap_or(text);
    if input == "0" {
        return Some(Duration::ZERO);
    }
    if input.is_empty() || input.len() > 128 {
        return None;
    }
    let mut total = Duration::ZERO;
    while !input.is_empty() {
        let pos = input.find(|c: char| !c.is_ascii_digit() && c != '.')?;
        let amount = input[..pos].parse::<f64>().ok()?;
        let (unit, factor) = [
            ("ns", 1e-9),
            ("us", 1e-6),
            ("µs", 1e-6),
            ("μs", 1e-6),
            ("ms", 1e-3),
            ("s", 1.),
            ("m", 60.),
            ("h", 3600.),
        ]
        .into_iter()
        .find(|(unit, _)| input[pos..].starts_with(unit))?;
        input = &input[pos + unit.len()..];
        total = total.checked_add(Duration::try_from_secs_f64(amount * factor).ok()?)?;
    }
    if total.as_nanos() > i64::MAX as u128 {
        return None;
    }
    Some(if text.starts_with('-') {
        Duration::ZERO
    } else {
        total
    })
}

fn positive(key: &str, default: u32) -> Result<u32, &'static str> {
    match read(key) {
        None => Ok(default),
        Some(s) => s
            .parse::<u32>()
            .ok()
            .filter(|n| *n > 0)
            .ok_or("Expected a positive integer"),
    }
}

fn service_address(mut address: String) -> Result<SocketAddr, &'static str> {
    if address.starts_with(':') {
        address.insert_str(0, "0.0.0.0");
    } else if let Some((host, port)) = address.split_once(':')
        && host.eq_ignore_ascii_case("localhost")
    {
        // Preserve the loopback-only listener without a DNS lookup.
        address = format!("127.0.0.1:{port}");
    }
    address.parse().map_err(|_| "Invalid service address")
}

impl Config {
    pub fn load() -> Result<Self, &'static str> {
        policy::check()?;
        let secret =
            compatibility::signing_key(read("SERVICE_SECRET"), || read("SERVICE_JWTSECRET"))?;
        crate::telemetry::Metrics::load(&secret)?;
        crate::resources::branding::validate()?;
        let public_url = setting("SERVICE_PUBLICURL", "http://127.0.0.1:13457/");
        let address = if setting("SERVICE_UNIXSOCKET", "").is_empty() {
            service_address(setting("SERVICE_INTERFACE", "127.0.0.1:13457"))?
        } else {
            // The Unix listener overrides and never opens a TCP interface.
            SocketAddr::from(([127, 0, 0, 1], 0))
        };
        let database = database::connect_options()?;
        database::Limits::load()?;
        let mut auth = astering_identity::IdentityConfig::new(&secret, &public_url)
            .map_err(|_| "Invalid service configuration")?;
        let modules = match env::var("ASTERING_MODULES") {
            Ok(raw) => raw,
            Err(env::VarError::NotPresent) => astering_identity::Modules::STANDARD.into(),
            Err(_) => return Err("Invalid ASTERING_MODULES"),
        };
        auth.configure_modules(&modules)?;
        let openid_images = crate::openid::configure(&mut auth)?;
        auth.timezone = setting("SERVICE_TIMEZONE", "GMT");
        defaults::configure(&mut auth)?;
        auth.caldav_enabled = setting("SERVICE_ENABLECALDAV", "true")
            .parse()
            .map_err(|_| "Invalid service.enablecaldav")?;
        auth.link_sharing_enabled = setting("SERVICE_ENABLELINKSHARING", "true")
            .parse()
            .map_err(|_| "Invalid link sharing flag")?;
        auth.local_enabled = setting("AUTH_LOCAL_ENABLED", "true")
            .parse()
            .map_err(|_| "Invalid local auth flag")?;
        auth.totp_enabled = setting("SERVICE_ENABLETOTP", "true")
            .parse()
            .map_err(|_| "Invalid TOTP flag")?;
        auth.deletion_enabled = setting("SERVICE_ENABLEUSERDELETION", "true")
            .parse()
            .map_err(|_| "Invalid account deletion flag")?;
        auth.registration_enabled = auth.local_enabled
            && setting("SERVICE_ENABLEREGISTRATION", "false")
                .parse()
                .map_err(|_| "Invalid registration flag")?;
        let files = PathBuf::from(read("FILES_BASEPATH").ok_or("Missing file root")?);
        auth.set_lifetimes(
            positive("SERVICE_JWTTTLSHORT", 600)?,
            positive("SERVICE_JWTTTL", 259_200)?,
            positive("SERVICE_JWTTTLLONG", 2_592_000)?,
        )
        .map_err(|_| "Invalid session lifetime")?;
        auth.set_bcrypt_cost(positive("SERVICE_BCRYPTROUNDS", 11)?)
            .map_err(|_| "Invalid bcrypt cost")?;
        auth.limits.credentials = positive("RATELIMIT_NOAUTHLIMIT", auth.limits.credentials)?;
        auth.limits.refresh = positive("RATELIMIT_TOKENREFRESHLIMIT", auth.limits.refresh)?;
        auth.max_items_per_page = positive("SERVICE_MAXITEMSPERPAGE", 50)?;
        let config = Self {
            address,
            secret,
            public_url,
            database,
            connections: positive("DATABASE_MAXOPENCONNECTIONS", 12)?,
            page_max: auth.max_items_per_page,
            auth,
            openid_images,
            files,
            web_root: read("WEB_ROOT").map(Into::into),
        };
        config.https_policy()?;
        Ok(config)
    }
}

pub(crate) fn journal(auth: &mut astering_identity::IdentityConfig) -> Result<(), &'static str> {
    let audit = if setting("AUDIT_ENABLED", "false")
        .parse::<bool>()
        .map_err(|_| "Invalid audit flag")?
    {
        let path = setting("AUDIT_LOGFILE", "");
        Some(astering_identity::AuditOptions {
            path: if path.is_empty() {
                PathBuf::from(setting("LOG_PATH", "logs")).join("audit.log")
            } else {
                path.into()
            },
            max_mib: positive("AUDIT_ROTATION_MAXSIZEMB", 100)?,
            max_age_days: setting("AUDIT_ROTATION_MAXAGE", "30")
                .parse()
                .map_err(|_| "Invalid audit retention")?,
        })
    } else {
        None
    };
    if let Some(options) = audit {
        auth.configure_journal(options)?;
    }
    Ok(())
}

pub(crate) fn redis_client() -> Result<redis::Client, &'static str> {
    use redis::{Client, IntoConnectionInfo as _, RedisConnectionInfo};
    const INVALID: &str = "Check the configured Redis connection settings";
    if !matches!(setting("REDIS_ENABLED", "false").as_str(), "true" | "1") {
        return Err(INVALID);
    }
    let addr = setting("REDIS_HOST", "localhost:6379");
    let (h, p) = addr.rsplit_once(':').ok_or(INVALID)?;
    let host = h
        .strip_prefix('[')
        .and_then(|s| s.strip_suffix(']'))
        .unwrap_or(h);
    let port = p.parse::<u16>().ok().filter(|v| *v != 0).ok_or(INVALID)?;
    if host.is_empty()
        || host
            .bytes()
            .any(|b| !b.is_ascii_alphanumeric() && !b".:_-".contains(&b))
    {
        return Err(INVALID);
    }
    let db = setting("REDIS_DB", "0")
        .parse::<u32>()
        .map_err(|_| INVALID)?;
    let password = setting("REDIS_PASSWORD", "");
    let mut options = RedisConnectionInfo::default().set_db(i64::from(db));
    if !password.is_empty() {
        options = options.set_password(password);
    }
    let info = (host, port)
        .into_connection_info()
        .map_err(|_| INVALID)?
        .set_redis_settings(options);
    Client::open(info).map_err(|_| INVALID)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn localhost_remains_local_and_other_names_are_not_resolved() {
        for value in ["localhost:3456", "LOCALhost:3456", "127.0.0.1:3456"] {
            assert_eq!(
                service_address(value.into()),
                Ok(SocketAddr::from(([127, 0, 0, 1], 3456)))
            );
        }
        assert!(
            service_address("[::1]:3456".into())
                .unwrap()
                .ip()
                .is_loopback()
        );
        assert!(
            service_address(":3456".into())
                .unwrap()
                .ip()
                .is_unspecified()
        );
        for value in [
            "localhost",
            "localhost:65536",
            "localhost.example:3456",
            "host:80",
        ] {
            assert!(service_address(value.into()).is_err());
        }
    }
}
