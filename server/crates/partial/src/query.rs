//! .81 treats an omitted optional list filter and its empty query-string
//! representation identically. Do not apply this to JSON update fields.
use serde::{Deserialize, Deserializer, de::Error};
use std::str::FromStr;

pub fn optional<'de, D, T>(deserializer: D) -> Result<Option<T>, D::Error>
where
    D: Deserializer<'de>,
    T: FromStr,
{
    let raw = String::deserialize(deserializer)?;
    if raw.is_empty() {
        return Ok(None);
    }
    raw.parse()
        .map(Some)
        .map_err(|_| D::Error::custom("invalid filter"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::extract::Query;
    #[derive(Deserialize, Debug, Default, PartialEq)]
    #[serde(default)]
    struct Search {
        #[serde(deserialize_with = "optional")]
        page: Option<usize>,
        #[serde(deserialize_with = "optional")]
        order: Option<String>,
    }
    #[test]
    fn only_empty_values_use_defaults() {
        for value in ["/", "/?page=&order="] {
            assert_eq!(
                Query::<Search>::try_from_uri(&value.parse().unwrap())
                    .unwrap()
                    .0,
                Search::default()
            );
        }
        let Query(data) =
            Query::<Search>::try_from_uri(&"/?page=2&order=asc".parse().unwrap()).unwrap();
        assert_eq!(data.page, Some(2));
        assert_eq!(data.order.as_deref(), Some("asc"));
        assert!(Query::<Search>::try_from_uri(&"/?page=abc".parse().unwrap()).is_err());
    }
}
