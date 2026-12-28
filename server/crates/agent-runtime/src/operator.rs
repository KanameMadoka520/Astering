//! Only deployment-owned settings may construct an outbound client. The
//! caller must still check the account and limit its request path.
use crate::{Failure, Result};
use reqwest::Url;
use serde::Deserialize;
use std::net::{Ipv4Addr, SocketAddr};

pub(crate) fn destination(raw: &str, address: Ipv4Addr) -> Result<(Url, SocketAddr)> {
    let url = Url::parse(raw).map_err(|_| Failure::Invalid)?;
    if !address.is_private()
        || raw.len() > 2048
        || url.as_str() != raw
        || url.scheme() != "https"
        || url.query().is_some()
        || url.fragment().is_some()
        || !url.username().is_empty()
        || url.password().is_some()
        || url.port() == Some(0)
        || !url.domain().is_some_and(|host| {
            host.len() <= 253
                && host.contains('.')
                && host.split('.').all(|label| {
                    !label.is_empty()
                        && label.len() <= 63
                        && !label.starts_with('-')
                        && !label.ends_with('-')
                        && label
                            .bytes()
                            .all(|c| c.is_ascii_alphanumeric() || c == b'-')
                })
        })
        || url.path().contains("//")
        || !url
            .path()
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || b"/.-_~".contains(&c))
    {
        return Err(Failure::Invalid);
    }
    let destination = SocketAddr::new(
        address.into(),
        url.port_or_known_default().ok_or(Failure::Invalid)?,
    );
    Ok((url, destination))
}

pub(crate) fn pinned(
    raw: &str,
    address: Ipv4Addr,
    ca_pem: Option<String>,
) -> Result<(Url, reqwest::Client)> {
    let (url, destination) = destination(raw, address)?;
    // A deployment-specific root is exclusive to this one client. Never
    // change system roots or relax certificate and hostname validation.
    let mut builder = crate::transport::builder()
        .https_only(true)
        .resolve(url.domain().ok_or(Failure::Invalid)?, destination);
    if let Some(pem) = ca_pem {
        builder = builder
            .tls_built_in_root_certs(false)
            .add_root_certificate(crate::transport::private_root_certificate(&pem)?);
    }
    let client = builder.build().map_err(|_| Failure::Invalid)?;
    Ok((url, client))
}

pub(crate) fn explicit_ca<'de, D: serde::Deserializer<'de>>(
    de: D,
) -> std::result::Result<Option<String>, D::Error> {
    String::deserialize(de).map(Some)
}
