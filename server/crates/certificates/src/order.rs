use super::{Active, Cache, Challenge, Policy, Result, signing};
use instant_acme::{
    Account, AuthorizationStatus, ChallengeType, Identifier, LetsEncrypt, NewAccount, NewOrder,
    OrderStatus, RetryPolicy,
};
use rustls::RootCertStore;
use rustls_pki_types::UnixTime;
use std::{sync::Arc, time::Duration};
use tokio::{
    sync::watch::Sender,
    time::{sleep, timeout},
};
use zeroize::Zeroizing;
const ACCOUNT: &str = "AutoTLS account not available.";
const ISSUE: &str = "AutoTLS certificate not issued.";
const PEM: &str = "current.pem";
const CREDS: &str = "account.json";

pub(super) struct Authority {
    pub directory: String,
    pub roots: Arc<RootCertStore>,
    #[cfg(test)]
    pub local: Option<std::path::PathBuf>,
}

impl Authority {
    pub fn public() -> Self {
        Self {
            directory: LetsEncrypt::Production.url().to_owned(),
            roots: Arc::new(RootCertStore::from_iter(
                webpki_roots::TLS_SERVER_ROOTS.iter().cloned(),
            )),
            #[cfg(test)]
            local: None,
        }
    }

    async fn account(&self, policy: &Policy, cache: &Cache) -> Result<Account> {
        #[cfg(not(test))]
        let builder = Account::builder();
        #[cfg(test)]
        let builder = match &self.local {
            Some(root) => Account::builder_with_root(root),
            None => Account::builder(),
        };
        let builder = builder.map_err(|_| ACCOUNT)?;
        if let Some(data) = cache.read(CREDS)? {
            // Refuse to restore an account targeted at an unconfigured CA or
            // an older legacy endpoint list, even if the JSON is well formed.
            let record: serde_json::Value = serde_json::from_slice(&data).map_err(|_| ACCOUNT)?;
            let id = record["id"].as_str().ok_or(ACCOUNT)?;
            let expected = url::Url::parse(&self.directory).map_err(|_| ACCOUNT)?;
            if record["directory"] != self.directory
                || !record["urls"].is_null()
                || url::Url::parse(id).map_err(|_| ACCOUNT)?.origin() != expected.origin()
            {
                return Err(ACCOUNT);
            }
            return builder
                .from_credentials(serde_json::from_slice(&data).map_err(|_| ACCOUNT)?)
                .await
                .map_err(|_| ACCOUNT);
        }
        let (account, credentials) = builder
            .create(
                &NewAccount {
                    contact: &[&policy.contact],
                    terms_of_service_agreed: true,
                    only_return_existing: false,
                },
                self.directory.clone(),
                None,
            )
            .await
            .map_err(|_| ACCOUNT)?;
        let bytes = Zeroizing::new(serde_json::to_vec(&credentials).map_err(|_| ACCOUNT)?);
        cache.store(CREDS, &bytes)?;
        Ok(account)
    }

    pub(super) fn cached(&self, cache: &Cache, domain: &str) -> Result<Option<Active>> {
        if let Some(bytes) = cache.read(PEM)?
            && let Ok(cert) = signing::load(&bytes, domain, self.roots.clone())
        {
            return Ok(Some(cert));
        }
        // .81 autocert.DirCache wrote the private key before the chain.
        for key in [domain.to_owned(), format!("{domain}+rsa")] {
            if let Some(bytes) = cache.legacy(&key)?
                && let Ok(cert) = signing::load(&bytes, domain, self.roots.clone())
            {
                return Ok(Some(cert));
            }
        }
        Ok(None)
    }

    async fn issue(
        &self,
        policy: &Policy,
        cache: &Cache,
        alpn: bool,
        challenge: &Sender<Option<Challenge>>,
    ) -> Result<Active> {
        let account = self.account(policy, cache).await?;
        let ids = [Identifier::Dns(policy.domain.clone())];
        let mut order = account
            .new_order(&NewOrder::new(&ids))
            .await
            .map_err(|_| ISSUE)?;
        let mut authorizations = order.authorizations();
        while let Some(next) = authorizations.next().await {
            let mut auth = next.map_err(|_| ISSUE)?;
            if auth.identifier().to_string() != policy.domain {
                return Err(ISSUE);
            }
            match auth.status {
                AuthorizationStatus::Valid => continue,
                AuthorizationStatus::Pending => {}
                _ => return Err(ISSUE),
            }
            let kind = if alpn {
                ChallengeType::TlsAlpn01
            } else {
                ChallengeType::Http01
            };
            let mut handle = auth.challenge(kind).ok_or(ISSUE)?;
            let key = handle.key_authorization();
            let proof = if alpn {
                Challenge::Alpn(signing::proof(&policy.domain, key.digest().as_ref())?)
            } else {
                Challenge::Http {
                    token: handle.token.clone(),
                    value: key.as_str().to_owned(),
                }
            };
            challenge.send_replace(Some(proof));
            handle.set_ready().await.map_err(|_| ISSUE)?;
        }
        if order
            .poll_ready(&RetryPolicy::default())
            .await
            .map_err(|_| ISSUE)?
            != OrderStatus::Ready
        {
            return Err(ISSUE);
        }
        challenge.send_replace(None);
        let mut bytes = Zeroizing::new(order.finalize().await.map_err(|_| ISSUE)?);
        let chain = order
            .poll_certificate(&RetryPolicy::default())
            .await
            .map_err(|_| ISSUE)?;
        bytes.push('\n');
        bytes.push_str(&chain);
        let cert = signing::load(bytes.as_bytes(), &policy.domain, self.roots.clone())?;
        cache.store(PEM, bytes.as_bytes())?;
        Ok(cert)
    }
}

fn delay(cert: &Active, policy: &Policy) -> Duration {
    let lead = policy.renew.as_secs().max(1).min(cert.lifetime / 2);
    // Re-check the wall clock periodically for long sleeps and VM resumes.
    Duration::from_secs(
        cert.expiry
            .saturating_sub(lead)
            .saturating_sub(UnixTime::now().as_secs())
            .min(3600),
    )
}

pub async fn maintain(
    ca: Authority,
    policy: Policy,
    cache: Cache,
    tls_only: bool,
    active: Sender<Option<Active>>,
    challenge: Sender<Option<Challenge>>,
) {
    let mut current = match ca.cached(&cache, &policy.domain) {
        Ok(value) => value,
        Err(_) => {
            tracing::error!("AutoTLS cache permissions invalid");
            return;
        }
    };
    active.send_replace(current.clone());
    let mut wait = 60;
    let mut alpn = tls_only;
    loop {
        if let Some(cert) = &current {
            let d = delay(cert, &policy);
            if !d.is_zero() {
                sleep(d).await;
                continue;
            }
        }
        let result = timeout(
            Duration::from_secs(180),
            ca.issue(&policy, &cache, alpn, &challenge),
        )
        .await;
        challenge.send_replace(None);
        match result {
            Ok(Ok(cert)) => {
                current = Some(cert);
                active.send_replace(current.clone());
                tracing::info!("AutoTLS renewed the certificate");
                wait = 60;
                sleep(Duration::from_secs(30)).await;
            }
            _ => {
                tracing::warn!("AutoTLS renewal failed; retaining any unexpired certificate");
                sleep(Duration::from_secs(wait)).await;
                wait = (wait * 2).min(3600);
                if !tls_only {
                    alpn = !alpn
                }
            }
        }
    }
}
