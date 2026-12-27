use super::{Policy, source::Source};
use crate::config::{read, setting};
use astering_identity::{Identity, IdentityConfig};
use redis::Client;
type Result<T> = std::result::Result<T, &'static str>;

pub(crate) struct Settings {
    pub policy: Policy,
    shared: Option<Client>,
}

impl Settings {
    pub(crate) fn load(auth: &mut IdentityConfig) -> Result<Self> {
        let proxy = Source::new(
            &setting("SERVICE_IPEXTRACTIONMETHOD", "direct"),
            &setting("SERVICE_TRUSTEDPROXIES", ""),
        )?;
        let enabled = match setting("RATELIMIT_ENABLED", "false").as_str() {
            "1" | "true" => true,
            "0" | "false" => false,
            _ => return Err("Expected ratelimit.enabled to be true or false"),
        };
        let users = match setting("RATELIMIT_KIND", "user").as_str() {
            "ip" => false,
            "user" => true,
            _ => return Err("Expected ratelimit.kind to be user or ip"),
        };
        let number = |key, default| match read(key) {
            None => Ok(default),
            Some(value) => value
                .parse::<u32>()
                .ok()
                .filter(|v| *v > 0)
                .ok_or("Expected a positive integer in ratelimit settings"),
        };
        auth.limits.basic = number("RATELIMIT_BASICAUTHLIMIT", 10)?;
        auth.limits.global = number("RATELIMIT_LIMIT", 100)?;
        auth.limits.period = number("RATELIMIT_PERIOD", 60)?;
        let store = setting("RATELIMIT_STORE", "memory");
        let keyvalue = setting("KEYVALUE_TYPE", "memory");
        let storage = if store == "keyvalue" {
            &keyvalue
        } else {
            &store
        };
        if keyvalue != "memory" && !(store == "keyvalue" && keyvalue == "redis") {
            return Err(
                "keyvalue.type is used only with ratelimit.store=keyvalue or repair attachment-previews",
            );
        }
        let shared = match storage.as_str() {
            "memory" => {
                if !matches!(setting("REDIS_ENABLED", "false").as_str(), "false" | "0") {
                    return Err(
                        "Select ratelimit.store=redis before enabling Redis for the server",
                    );
                }
                None
            }
            "redis" => Some(crate::config::redis_client()?),
            _ => return Err("Expected ratelimit.store to be memory, redis or keyvalue"),
        };
        Ok(Self {
            policy: Policy {
                proxy,
                enabled,
                users,
            },
            shared,
        })
    }
    pub(crate) fn apply(&self, auth: Identity, secret: &str) -> Identity {
        match self.shared.as_ref() {
            Some(client) => auth.with_redis_limits(client.clone(), secret.as_bytes()),
            None => auth,
        }
    }
    pub(crate) fn describe(&self) -> String {
        let mode = if !self.policy.enabled {
            "credential, refresh, Basic and live floors only"
        } else if self.policy.users {
            "per verified identity, guest IP fallback, plus independent floors"
        } else {
            "per source IP plus independent floors"
        };
        let backend = if self.shared.is_some() {
            "shared Redis"
        } else {
            "per-process memory"
        };
        format!("{}, {mode}, {backend}", self.policy.proxy.description())
    }
    pub(crate) async fn probe(
        &self,
        auth: &Identity,
        secret: &str,
        probe: bool,
    ) -> Result<&'static str> {
        if self.shared.is_none() {
            return Ok("disabled");
        }
        if !probe {
            return Ok("rate-limit store configured, not probed");
        }
        self.apply(auth.clone(), secret)
            .probe_limits()
            .await
            .map(|_| "atomic rate-limit command succeeded")
            .map_err(|_| "Redis rate-limit store unavailable")
    }
}
