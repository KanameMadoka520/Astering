//! A deployment can pin one CA for its sole directory. Do not augment the
//! system trust store or pass this trust decision to other network clients.
use super::{Arc, AuthError, Outcome, UNAVAILABLE};
use rustls::{ClientConfig, RootCertStore};
use x509_parser::{parse_x509_certificate, pem::parse_x509_pem};

pub(super) struct Trust {
    tls: Arc<ClientConfig>,
    valid: std::ops::RangeInclusive<i64>,
}

impl Trust {
    pub(super) fn current(&self) -> Outcome<Arc<ClientConfig>> {
        // A trust anchor is not part of the server certificate chain.
        // Re-check its date on reconnect, including resumed TLS sessions.
        if !self.valid.contains(&chrono::Utc::now().timestamp()) {
            return Err(UNAVAILABLE);
        }
        Ok(self.tls.clone())
    }
}

pub(super) fn client(raw: &str) -> Outcome<Trust> {
    let bad = AuthError::CONFIG;
    if raw.len() > 12 * 1024
        || raw.trim().lines().next() != Some("-----BEGIN CERTIFICATE-----")
        || raw.trim().lines().next_back() != Some("-----END CERTIFICATE-----")
    {
        return Err(bad);
    }
    let (tail, pem) = parse_x509_pem(raw.trim().as_bytes()).map_err(|_| bad)?;
    if !tail.is_empty() || pem.label != "CERTIFICATE" {
        return Err(bad);
    }
    let (tail, ca) = parse_x509_certificate(&pem.contents).map_err(|_| bad)?;
    if !tail.is_empty()
        || !ca.is_ca()
        || !ca.validity().is_valid()
        || ca
            .key_usage()
            .map_err(|_| bad)?
            .is_some_and(|k| !k.value.key_cert_sign())
    {
        return Err(bad);
    }
    let valid = ca.validity().not_before.timestamp()..=ca.validity().not_after.timestamp();
    let mut roots = RootCertStore::empty();
    roots.add(pem.contents.into()).map_err(|_| bad)?;
    // Keep the existing ldap3 tls-rustls-ring provider. A workspace-wide
    // provider change also affects PostgreSQL, Redis and outbound requests.
    #[expect(
        deprecated,
        reason = "ldap3 uses the same ring provider, without PQ support"
    )]
    let provider = rustls::crypto::ring::default_provider();
    let config = ClientConfig::builder_with_provider(Arc::new(provider))
        .with_safe_default_protocol_versions()
        .map_err(|_| bad)?
        .with_root_certificates(roots)
        .with_no_client_auth();
    Ok(Trust {
        tls: Arc::new(config),
        valid,
    })
}
