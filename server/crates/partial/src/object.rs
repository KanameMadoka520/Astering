//! Require JSON names at object boundaries. Serde structs also accept an
//! ordered sequence by default. Keep normal field validation, source locations
//! and borrowing without copying the entire body through serde_json::Value.
use serde::{
    Deserialize, Deserializer,
    de::{MapAccess, Visitor, value::MapAccessDeserializer},
};
use std::{fmt, marker::PhantomData};

#[derive(Debug)]
pub struct Object<T>(pub T);
impl<'de, T: Deserialize<'de>> Deserialize<'de> for Object<T> {
    fn deserialize<D: Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
        struct Named<T>(PhantomData<T>);
        impl<'de, T: Deserialize<'de>> Visitor<'de> for Named<T> {
            type Value = Object<T>;
            fn expecting(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
                f.write_str("a JSON object")
            }
            fn visit_map<M: MapAccess<'de>>(self, map: M) -> Result<Self::Value, M::Error> {
                T::deserialize(MapAccessDeserializer::new(map)).map(Object)
            }
        }
        d.deserialize_map(Named(PhantomData))
    }
}

/// Opt in only for .81 fields where JSON null means the type's zero value.
/// A zero revision still requires an exact match against the original state.
pub fn empty_if_null<'de, T: Default + Deserialize<'de>, D: serde::Deserializer<'de>>(
    d: D,
) -> std::result::Result<T, D::Error> {
    Ok(Option::<T>::deserialize(d)?.unwrap_or_default())
}

pub fn named<'de, T: Deserialize<'de>, D: Deserializer<'de>>(d: D) -> Result<T, D::Error> {
    Object::<T>::deserialize(d).map(|Object(t)| t)
}
pub fn optional<'de, T: Deserialize<'de>, D: Deserializer<'de>>(
    d: D,
) -> Result<Option<T>, D::Error> {
    Option::<Object<T>>::deserialize(d).map(|opt| opt.map(|Object(t)| t))
}

pub fn array<'de, T: Deserialize<'de>, D: Deserializer<'de>>(d: D) -> Result<Vec<T>, D::Error> {
    Vec::<Object<T>>::deserialize(d).map(|items| items.into_iter().map(|Object(t)| t).collect())
}
pub fn optional_array<'de, T: Deserialize<'de>, D: Deserializer<'de>>(
    d: D,
) -> Result<Option<Vec<T>>, D::Error> {
    let value = Option::<Vec<Object<T>>>::deserialize(d)?;
    Ok(value.map(|items| items.into_iter().map(|Object(t)| t).collect()))
}

/// Axum extractor for a named request body. Keep Axum's normal rejection
/// paths for missing content type, size limits and invalid JSON.
#[derive(Debug)]
pub struct NamedJson<T>(pub T);
impl<S, T> axum::extract::FromRequest<S> for NamedJson<T>
where
    S: Send + Sync,
    T: serde::de::DeserializeOwned + Send,
{
    type Rejection = axum::extract::rejection::JsonRejection;

    async fn from_request(req: axum::extract::Request, state: &S) -> Result<Self, Self::Rejection> {
        let axum::Json(Object(value)) = axum::Json::<Object<T>>::from_request(req, state).await?;
        Ok(Self(value))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[derive(Debug, Deserialize, PartialEq)]
    struct Identity {
        id: i64,
    }
    #[derive(Debug, Deserialize)]
    struct Body {
        #[serde(default, deserialize_with = "optional_array")]
        labels: Option<Vec<Identity>>,
    }
    #[test]
    fn positional_arrays_are_never_named_records() {
        for bad in [
            r#"[[{"id":2}]]"#,
            r#"{"labels":[[2]]}"#,
            r#"{"labels":[{"id":1,"id":2}]}"#,
            "null",
            "[]",
            "false",
        ] {
            assert!(serde_json::from_str::<Object<Body>>(bad).is_err());
        }
        let Object(body) =
            serde_json::from_str::<Object<Body>>(r#"{"labels":[{"id":2}]}"#).unwrap();
        assert_eq!(body.labels.unwrap(), vec![Identity { id: 2 }]);
        for empty in ["{}", r#"{"labels": null}"#] {
            assert!(
                serde_json::from_str::<Object<Body>>(empty)
                    .unwrap()
                    .0
                    .labels
                    .is_none()
            );
        }
    }
}
