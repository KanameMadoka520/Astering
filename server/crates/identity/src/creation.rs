//! One explicit creation intent. Callers must still authorize each attempt and
//! bind the key to their own authenticated principal and destination.
use axum::http::HeaderMap;
use uuid::{Uuid, Variant, Version};

#[derive(Debug)]
pub struct InvalidCreationKey;

pub fn creation_key(headers: &HeaderMap) -> Result<Option<Uuid>, InvalidCreationKey> {
    let mut keys = headers.get_all("idempotency-key").iter();
    let Some(value) = keys.next() else {
        return Ok(None);
    };
    if keys.next().is_some() || value.len() != 36 {
        return Err(InvalidCreationKey);
    }
    let id = Uuid::try_parse_ascii(value.as_bytes()).map_err(|_| InvalidCreationKey)?;
    if id.get_variant() != Variant::RFC4122 || id.get_version() != Some(Version::Random) {
        return Err(InvalidCreationKey);
    }
    Ok(Some(id))
}
