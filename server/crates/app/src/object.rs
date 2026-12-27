//! Require JSON names at object boundaries. Serde structs also accept an
//! ordered sequence by default. Keep normal field validation, source locations
//! and borrowing without copying the entire body through serde_json::Value.
use serde::{
    Deserialize, Deserializer,
    de::{MapAccess, Visitor, value::MapAccessDeserializer},
};
use std::{fmt, marker::PhantomData};

#[derive(Debug)]
pub(crate) struct Object<T>(pub T);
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

pub(crate) fn array<'de, T: Deserialize<'de>, D: Deserializer<'de>>(
    d: D,
) -> Result<Vec<T>, D::Error> {
    Vec::<Object<T>>::deserialize(d).map(|items| items.into_iter().map(|Object(t)| t).collect())
}
pub(crate) fn optional_array<'de, T: Deserialize<'de>, D: Deserializer<'de>>(
    d: D,
) -> Result<Option<Vec<T>>, D::Error> {
    let value = Option::<Vec<Object<T>>>::deserialize(d)?;
    Ok(value.map(|items| items.into_iter().map(|Object(t)| t).collect()))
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
