//! The .81 preview cache was stored in Redis without an expiry. Only
//! operate in the explicitly selected logical database, with a fixed prefix.
//! There is no reason to mount an originals directory for this command.
use crate::config::setting;
use redis::{Client, IntoConnectionInfo as _, RedisConnectionInfo};
use std::time::Duration;
use tokio::time::timeout;

const PREFIX: &[u8] = b"task_attachment_preview_";
const INVALID: &str = "Check the legacy key-value backend and Redis connection settings";
const IO: &str = "Redis preview cleanup incomplete. Check the selected cache, then retry";
const WAIT: Duration = Duration::from_secs(8);

fn client() -> Result<Client, &'static str> {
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

pub(super) async fn run(dry: bool) -> Result<(), &'static str> {
    match setting("KEYVALUE_TYPE", "memory").as_str() {
        "memory" => {
            println!("No persistent legacy preview cache configured");
            return Ok(());
        }
        "redis" => {}
        _ => return Err(INVALID),
    }
    let mut conn = timeout(WAIT, client()?.get_multiplexed_async_connection())
        .await
        .map_err(|_| IO)?
        .map_err(|_| IO)?;
    let (mut cursor, mut scanned, mut removed) = (0u64, 0usize, 0u64);
    loop {
        let (next, keys): (u64, Vec<Vec<u8>>) = timeout(
            WAIT,
            redis::cmd("SCAN")
                .arg(cursor)
                .arg("MATCH")
                .arg("task_attachment_preview_*")
                .arg("COUNT")
                .arg(100)
                .query_async(&mut conn),
        )
        .await
        .map_err(|_| IO)?
        .map_err(|_| IO)?;
        // Check the returned bytes too. Never pass an arbitrary key through
        // to UNLINK on the strength of the server-side pattern alone.
        if !keys.iter().all(|key| key.starts_with(PREFIX)) {
            return Err(IO);
        }
        scanned += keys.len();
        if !dry && !keys.is_empty() {
            removed += timeout(
                WAIT,
                redis::cmd("UNLINK")
                    .arg(&keys)
                    .query_async::<u64>(&mut conn),
            )
            .await
            .map_err(|_| IO)?
            .map_err(|_| IO)?;
        }
        cursor = next;
        if cursor == 0 {
            break;
        }
    }
    // A SCAN may repeat a key, so hits and actual removals are separate.
    println!("attachment-previews dry_run={dry} scan_hits={scanned} unlinked={removed}");
    Ok(())
}
