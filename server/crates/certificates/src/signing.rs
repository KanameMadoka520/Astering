use super::Result;
use rustls::{
    RootCertStore, ServerConfig,
    client::{WebPkiServerVerifier, danger::ServerCertVerifier},
};
use rustls_pki_types::{CertificateDer, PrivateKeyDer, ServerName, UnixTime, pem::PemObject};
use std::sync::Arc;
use x509_parser::prelude::*;
const BAD: &str = "AutoTLS certificate or key is invalid for this service.";
#[derive(Clone)]
pub struct Active {
    pub config: Arc<ServerConfig>,
    pub expiry: u64,
    pub lifetime: u64,
}

pub fn load(bytes: &[u8], name: &str, roots: Arc<RootCertStore>) -> Result<Active> {
    let key = PrivateKeyDer::from_pem_slice(bytes).map_err(|_| BAD)?;
    let certs = CertificateDer::pem_slice_iter(bytes)
        .collect::<std::result::Result<Vec<_>, _>>()
        .map_err(|_| BAD)?;
    let (leaf, intermediates) = certs.split_first().ok_or(BAD)?;
    let verifier = WebPkiServerVerifier::builder_with_provider(roots, provider())
        .build()
        .map_err(|_| BAD)?;
    verifier
        .verify_server_cert(
            leaf,
            intermediates,
            &ServerName::try_from(name).map_err(|_| BAD)?,
            &[],
            UnixTime::now(),
        )
        .map_err(|_| BAD)?;
    let (_, parsed) = parse_x509_certificate(leaf.as_ref()).map_err(|_| BAD)?;
    let expiry = parsed.validity().not_after.timestamp();
    let lifetime = expiry
        .saturating_sub(parsed.validity().not_before.timestamp())
        .max(0) as u64;
    let mut config = ServerConfig::builder_with_provider(provider())
        .with_safe_default_protocol_versions()
        .map_err(|_| BAD)?
        .with_no_client_auth()
        .with_single_cert(certs, key)
        .map_err(|_| BAD)?;
    config.alpn_protocols = vec![b"h2".to_vec(), b"http/1.1".to_vec()];
    Ok(Active {
        config: Arc::new(config),
        expiry: expiry as u64,
        lifetime,
    })
}

pub fn proof(name: &str, digest: &[u8]) -> Result<Arc<ServerConfig>> {
    let mut params = rcgen::CertificateParams::new(vec![name.to_owned()]).map_err(|_| BAD)?;
    params
        .custom_extensions
        .push(rcgen::CustomExtension::new_acme_identifier(digest));
    let key = rcgen::KeyPair::generate().map_err(|_| BAD)?;
    let cert = params.self_signed(&key).map_err(|_| BAD)?;
    // RFC 8737 needs a critical acmeIdentifier, which is not an ordinary
    // HTTPS certificate extension. Build an ephemeral resolver only for
    // acme-tls/1. This path accepts neither cache files nor external keys.
    use rustls::sign::{CertifiedKey, SingleCertAndKey};
    let backend = provider();
    let signer = backend
        .key_provider
        .load_private_key(PrivateKeyDer::Pkcs8(key.serialize_der().into()))
        .map_err(|_| BAD)?;
    let (_, parsed) = parse_x509_certificate(cert.der().as_ref()).map_err(|_| BAD)?;
    if signer.public_key().ok_or(BAD)?.as_ref() != parsed.public_key().raw {
        return Err(BAD);
    }
    let proof = CertifiedKey::new(vec![cert.der().clone()], signer);
    let mut config = ServerConfig::builder_with_provider(backend)
        .with_safe_default_protocol_versions()
        .map_err(|_| BAD)?
        .with_no_client_auth()
        .with_cert_resolver(Arc::new(SingleCertAndKey::from(proof)));
    config.alpn_protocols = vec![b"acme-tls/1".to_vec()];
    Ok(Arc::new(config))
}

pub(super) fn provider() -> Arc<rustls::crypto::CryptoProvider> {
    // Match the explicit rustls backend already used by the workspace.
    #[expect(
        deprecated,
        reason = "the shared ring provider does not include PQ support"
    )]
    let backend = rustls::crypto::ring::default_provider();
    Arc::new(backend)
}
