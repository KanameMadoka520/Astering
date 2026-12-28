//! .81 GET parameters use the first value, applying defaults to a blank value.
//! Keep this separate from strict deserialization of commands and credentials.
use crate::{ListQuery, Scope};
use serde::de::{DeserializeOwned, value};
use std::borrow::Cow;

pub(super) fn first<'a>(raw: &'a str, key: &str) -> Cow<'a, str> {
    url::form_urlencoded::parse(raw.as_bytes())
        .find(|(k, _)| k == key)
        .map(|(_, v)| v)
        .unwrap_or_default()
}

pub(super) fn choice<T: DeserializeOwned>(raw: &str, key: &str, default: T) -> Option<T> {
    let v = first(raw, key);
    if v.is_empty() {
        return Some(default);
    }
    T::deserialize(value::StrDeserializer::<value::Error>::new(&v)).ok()
}

pub(super) fn page(raw: &str, max: usize) -> Option<ListQuery> {
    let positive = |key, default| {
        let v = first(raw, key);
        if v.is_empty() {
            return Some(default);
        }
        v.parse::<i64>()
            .ok()
            .filter(|n| *n > 0)
            .and_then(|n| usize::try_from(n).ok())
    };
    Some(ListQuery {
        page: positive("page", 1)?,
        per_page: positive("per_page", max)?.min(max),
        q: first(raw, "q").into_owned(),
        ..Default::default()
    })
}

pub(super) fn conversations(raw: &str, max: usize) -> Option<ListQuery> {
    Some(ListQuery {
        scope: choice(raw, "scope", Scope::All)?,
        ..page(raw, max)?
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn query_scope_is_conversation_only() {
        let q = conversations("scope=&page=&per_page=&q=雪+山", 50).unwrap();
        assert_eq!((q.page, q.per_page, q.q.as_str()), (1, 50, "雪 山"));
        assert!(matches!(q.scope, Scope::All));
        let q = conversations(
            "scope=archived&scope=unknown&page=2&page=0&per_page=501",
            50,
        )
        .unwrap();
        assert!(matches!(q.scope, Scope::Archived));
        assert_eq!((q.page, q.per_page), (2, 50));
        assert!(page("scope=invalid", 50).is_some());
        for v in [
            "scope=invalid",
            "scope=Active",
            "page=0",
            "per_page=0",
            "page=9223372036854775808",
        ] {
            assert!(conversations(v, 50).is_none());
        }
    }
}
