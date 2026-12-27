//! Single-flight reconnect and one bounded Redis command per admission.
//! The application supplies a Redis client only for an explicit shared store.
use super::{Bucket, Change, Denial, Kind, Rule};
use redis::{Client, ErrorKind, ServerErrorKind, aio::MultiplexedConnection};
use ring::{digest, hmac};
use std::time::{Duration, Instant};
use tokio::{
    sync::{Mutex, Semaphore},
    time::timeout,
};

const SCRIPT: &str = include_str!("window.lua");
const TIMEOUT: Duration = Duration::from_secs(2);

#[derive(Default)]
struct Link {
    generation: u64,
    connected: Option<MultiplexedConnection>,
    retry: Option<Instant>,
}

pub(super) struct Store {
    client: Client,
    namespace: hmac::Key,
    sha: String,
    state: Mutex<Link>,
    capacity: Semaphore,
}
type Result<T> = std::result::Result<T, Denial>;

impl Store {
    pub(super) fn new(client: Client, namespace: &[u8]) -> Self {
        // Redis addresses its script cache by SHA-1.
        let sha = hex::encode(
            digest::digest(&digest::SHA1_FOR_LEGACY_USE_ONLY, SCRIPT.as_bytes()).as_ref(),
        );
        Self {
            client,
            namespace: hmac::Key::new(hmac::HMAC_SHA256, namespace),
            sha,
            state: Mutex::default(),
            capacity: Semaphore::new(256),
        }
    }
    fn key(&self, bucket: Bucket) -> String {
        let Bucket(kind, ip) = bucket;
        let (prefix, owner) = match kind {
            Kind::AccountList => ("directory", ip.to_string()),
            Kind::Credentials => ("credentials", ip.to_string()),
            Kind::Reauthentication(id) => ("reauth", id.to_string()),
            Kind::Refresh => ("refresh", ip.to_string()),
            Kind::Basic => ("basic", ip.to_string()),
            Kind::PendingSocket => ("handshake", ip.to_string()),
            Kind::ActiveSocket(id) => ("socket", id.to_string()),
            Kind::PendingSpeech => ("pending", ip.to_string()),
            Kind::ActiveSpeech(id) => ("speech", id.to_string()),
            Kind::GlobalUser(id) => ("actor", id.to_string()),
            Kind::GlobalIp => ("ip", ip.to_string()),
        };
        let tag = hmac::sign(
            &self.namespace,
            format!("astering:limits:v1:{prefix}:{owner}").as_bytes(),
        );
        format!("astering:limits:v1:{prefix}:{}", hex::encode(tag.as_ref()))
    }

    async fn acquire(&self) -> Result<(u64, MultiplexedConnection)> {
        let mut state = self.state.lock().await;
        if let Some(conn) = state.connected.as_ref() {
            return Ok((state.generation, conn.clone()));
        }
        if state.retry.is_some_and(|then| then > Instant::now()) {
            return Err(Denial::Unavailable);
        }
        let cfg = redis::AsyncConnectionConfig::new()
            .set_connection_timeout(Some(Duration::from_secs(1)))
            .set_response_timeout(Some(Duration::from_secs(1)));
        let conn = self
            .client
            .get_multiplexed_async_connection_with_config(&cfg)
            .await
            .map_err(|_| {
                state.retry = Some(Instant::now() + Duration::from_millis(500));
                Denial::Unavailable
            })?;
        state.generation = state.generation.wrapping_add(1);
        state.connected = Some(conn.clone());
        Ok((state.generation, conn))
    }

    pub(super) async fn probe(&self) -> Result<()> {
        // Check scripting and write privileges without spending anyone's
        // allowance. This independent key self-expires in one second.
        let nonce = hmac::Key::generate(hmac::HMAC_SHA256, &ring::rand::SystemRandom::new())
            .map_err(|_| Denial::Unavailable)?;
        let key = format!(
            "astering:limits:v1:probe:{}",
            hex::encode(hmac::sign(&nonce, b"probe").as_ref())
        );
        self.dispatch(
            key,
            Rule {
                limit: 1,
                millis: 1000,
            },
            false,
            None,
        )
        .await?;
        Ok(())
    }
    // A warning crossing a process boundary is claimed once. Never retry
    // an uncertain write; this is independent of the credential decision.
    pub(super) async fn password_notice(&self, uid: i64, successful: bool) -> Result<bool> {
        use super::alerts::{QUIET, THRESHOLD, WINDOW};
        let _slot = self
            .capacity
            .try_acquire()
            .map_err(|_| Denial::Unavailable)?;
        timeout(TIMEOUT, async {
            let (_, mut conn) = self.acquire().await?;
            let tag = hmac::sign(
                &self.namespace,
                format!("astering:password-warning:v1:{uid}").as_bytes(),
            );
            let key = format!("astering:password-warning:v1:{}", hex::encode(tag.as_ref()));
            redis::cmd("EVAL")
                .arg(include_str!("alerts.lua"))
                .arg(1)
                .arg(key)
                .arg(u8::from(successful))
                .arg(THRESHOLD)
                .arg(WINDOW)
                .arg(QUIET)
                .query_async::<bool>(&mut conn)
                .await
                .map_err(|_| Denial::Unavailable)
        })
        .await
        .map_err(|_| Denial::Unavailable)?
    }
    pub(super) async fn change(
        &self,
        bucket: Bucket,
        rule: Rule,
        refund: Option<u64>,
    ) -> Result<Change> {
        self.dispatch(self.key(bucket), rule, bucket.aligned(), refund)
            .await
    }
    async fn dispatch(
        &self,
        key: String,
        rule: Rule,
        aligned: bool,
        refund: Option<u64>,
    ) -> Result<Change> {
        let _slot = self
            .capacity
            .try_acquire()
            .map_err(|_| Denial::Unavailable)?;
        timeout(TIMEOUT, async {
            let (generation, mut conn) = self.acquire().await?;
            let command = |cached| {
                let mut cmd = redis::cmd(if cached { "EVALSHA" } else { "EVAL" });
                cmd.arg(if cached { &self.sha } else { SCRIPT })
                    .arg(1)
                    .arg(&key)
                    .arg(rule.limit)
                    .arg(rule.millis)
                    .arg(u8::from(aligned))
                    .arg(refund.unwrap_or_default());
                cmd
            };
            let mut data = command(true)
                .query_async::<(u8, u32, u64, u64)>(&mut conn)
                .await;
            if matches!(&data,Err(e) if e.kind()==ErrorKind::Server(ServerErrorKind::NoScript)) {
                // NOSCRIPT is the only result that proves no write was attempted.
                data = command(false).query_async(&mut conn).await;
            }
            let (status, remaining, until, now) = match data {
                Ok(data) => data,
                Err(_) => {
                    let mut state = self.state.lock().await;
                    if state.generation == generation {
                        state.connected = None;
                        state.retry = Some(Instant::now() + Duration::from_millis(250));
                    }
                    return Err(Denial::Unavailable);
                }
            };
            if remaining > rule.limit || until < now || status > 1 {
                return Err(Denial::Unavailable);
            }
            Ok(Change {
                admitted: status == 1,
                remaining,
                until,
                now,
            })
        })
        .await
        .map_err(|_| Denial::Unavailable)?
    }
}
