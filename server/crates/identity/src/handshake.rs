//! .81 JSON binding for sign-in and native authorization. Keep named-field
//! and duplicate checks on the original input, even for the older API.
use crate::AuthError;
use astering_partial::object::NamedJson;
use axum::{extract::rejection::JsonRejection, http::StatusCode};
use serde::{Deserialize, Deserializer, de::IgnoredAny};
use std::collections::HashMap;

pub(super) type Extra = HashMap<String, IgnoredAny>;

pub(super) fn validate(extra: &Extra, legacy: bool) -> Result<(), AuthError> {
    if !legacy && extra.keys().any(|key| key != "$schema") {
        return Err(AuthError::VALIDATION);
    }
    Ok(())
}

/// Missing and null primitive inputs had the same Go zero value. A value
/// of the wrong type remains a decoding error, never a successful default.
pub(super) fn zero<'de, T, D>(d: D) -> Result<T, D::Error>
where
    T: Default + Deserialize<'de>,
    D: Deserializer<'de>,
{
    Ok(Option::<T>::deserialize(d)?.unwrap_or_default())
}

pub(super) const BAD_BODY: AuthError =
    AuthError::new(StatusCode::BAD_REQUEST, 0, "Invalid request body.");

pub(super) fn document<T>(
    body: Result<NamedJson<T>, JsonRejection>,
    legacy: bool,
    invalid: AuthError,
) -> Result<T, AuthError> {
    body.map(|input| input.0).map_err(|error| {
        if legacy
            && matches!(
                error.status(),
                StatusCode::BAD_REQUEST | StatusCode::UNPROCESSABLE_ENTITY
            )
        {
            invalid
        } else {
            error.into()
        }
    })
}
