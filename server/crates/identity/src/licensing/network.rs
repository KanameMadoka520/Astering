use super::Service;
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use std::{net::IpAddr, path::Path, time::Duration};
use tokio::time;
use zeroize::Zeroizing;

const HOSTS: [&str; 2] = ["console.vikunja.io", "check.vikunja.io"];
const MAX_BYTES: usize = 64 * 1024;
const DEADLINE: Duration = Duration::from_secs(10);

#[derive(Deserialize, Serialize)]
pub(super) struct Response {
    pub valid: bool,
    pub features: Vec<String>,
    pub max_users: i64,
    pub expires_at: DateTime<Utc>,
}

#[derive(Serialize)]
struct Request<'a> {
    license_key: &'a str,
    instance_id: &'a str,
    database_type: &'static str,
    host_os: &'static str,
    is_container: bool,
    version: &'static str,
    user_counts: Counts,
}
#[derive(Serialize, sqlx::FromRow)]
struct Counts {
    active: i64,
    disabled: i64,
    email_confirmation_pending: i64,
}

pub(super) async fn verify(service: &Service) -> Option<Response> {
    let counts=sqlx::query_as::<_,Counts>("SELECT count(*) FILTER(WHERE status=0) AS active, count(*) FILTER(WHERE status=2) AS disabled, count(*) FILTER(WHERE status=1) AS email_confirmation_pending FROM users").fetch_one(&service.pool).await.ok()?;
    let request = Request {
        license_key: &service.key,
        instance_id: &service.instance,
        database_type: "postgres",
        host_os: std::env::consts::OS,
        is_container: Path::new("/.dockerenv").exists() || Path::new("/run/.containerenv").exists(),
        version: env!("CARGO_PKG_VERSION"),
        user_counts: counts,
    };
    let bytes = Zeroizing::new(serde_json::to_vec(&request).ok()?);
    for domain in HOSTS {
        for delay in [0, 3, 9] {
            if delay > 0 {
                let jitter = getrandom::u32().unwrap_or_default() % 601;
                time::sleep(Duration::from_millis(delay * (700 + u64::from(jitter)))).await;
            }
            if let Ok(Some(outcome)) = time::timeout(service.deadline, check(domain, &bytes)).await
            {
                return Some(outcome);
            }
        }
    }
    None
}

async fn check(domain: &str, bytes: &[u8]) -> Option<Response> {
    if !HOSTS.contains(&domain) {
        return None;
    }
    let addresses: Vec<_> = tokio::net::lookup_host((domain, 443))
        .await
        .ok()?
        .take(33)
        .collect();
    if !(1..=32).contains(&addresses.len()) || addresses.iter().any(|a| !public(a.ip())) {
        return None;
    }
    let client = reqwest::Client::builder()
        .no_proxy()
        .https_only(true)
        .redirect(reqwest::redirect::Policy::none())
        .retry(reqwest::retry::never())
        .resolve_to_addrs(domain, &addresses)
        .timeout(DEADLINE)
        .build()
        .ok()?;
    let mut response = client
        .post(format!("https://{domain}/api/v1/check"))
        .header("Content-Type", "application/json")
        .body(bytes.to_vec())
        .send()
        .await
        .ok()?;
    if response.status() != reqwest::StatusCode::OK
        || response
            .content_length()
            .is_some_and(|n| n > MAX_BYTES as u64)
    {
        return None;
    }
    let mut data = Vec::new();
    while let Some(chunk) = response.chunk().await.ok()? {
        if chunk.len() > MAX_BYTES - data.len() {
            return None;
        }
        data.extend_from_slice(&chunk);
    }
    parse(&data)
}

fn parse(data: &[u8]) -> Option<Response> {
    #[derive(Deserialize)]
    struct Decision {
        valid: bool,
    }
    // An explicit refusal must take effect even if optional fields are absent.
    if !serde_json::from_slice::<Decision>(data).ok()?.valid {
        return Some(Response {
            valid: false,
            features: Vec::new(),
            max_users: 0,
            expires_at: DateTime::UNIX_EPOCH,
        });
    }
    serde_json::from_slice(data).ok()
}

fn public(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v) => {
            let [a, b, c, _] = v.octets();
            !(v.is_private()
                || v.is_loopback()
                || v.is_link_local()
                || v.is_documentation()
                || a == 0
                || a >= 224
                || (a == 100 && (64..128).contains(&b))
                || (a == 192 && ((b == 0 && c == 0) || (b == 88 && c == 99)))
                || (a == 198 && (18..=19).contains(&b)))
        }
        IpAddr::V6(v) => {
            let [a, b, ..] = v.segments();
            (0x2000..0x4000).contains(&a)
                && a != 0x2002
                && !(a == 0x2001 && (b < 0x200 || b == 0xdb8))
                && !(a == 0x3fff && b < 0x1000)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn denies_incomplete_negative_and_reserved_answers() {
        assert!(!parse(br#"{"valid":false}"#).unwrap().valid);
        assert!(parse(br#"{"features":["time_tracking"]}"#).is_none());
        for v in [
            "::1",
            "127.0.0.1",
            "169.254.169.254",
            "10.0.0.1",
            "::ffff:127.0.0.1",
            "fc00::1",
            "2001:db8::1",
            "2002::",
            "0.0.0.0",
        ] {
            assert!(!public(v.parse().unwrap()), "{v}")
        }
    }
}
