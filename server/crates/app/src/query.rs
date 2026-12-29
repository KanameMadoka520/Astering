use crate::{Application, Problem, Result};
use axum::Json;
use serde_json::{Value, json};
use std::collections::BTreeMap;

pub struct Page {
    pub number: i64,
    pub size: i64,
    pub offset: i64,
    pub params: BTreeMap<String, Vec<String>>,
}
impl Page {
    pub fn parse(query: Option<&str>, max: u32) -> Result<Self> {
        let mut params = BTreeMap::<String, Vec<String>>::new();
        for (key, value) in url::form_urlencoded::parse(query.unwrap_or_default().as_bytes()) {
            params
                .entry(key.into_owned())
                .or_default()
                .push(value.into_owned());
        }
        let int = |key: &str, default: i64| match params.get(key) {
            None => Ok(default),
            Some(values) if matches!(values.as_slice(), [value] if value.is_empty()) => Ok(default),
            Some(values) if values.len() == 1 => values[0]
                .parse::<i64>()
                .ok()
                .filter(|n| *n > 0)
                .ok_or_else(Problem::invalid),
            _ => Err(Problem::invalid()),
        };
        let number = int("page", 1)?;
        let size = int("per_page", max as i64)?.min(max as i64);
        let offset = (number - 1)
            .checked_mul(size)
            .ok_or_else(Problem::invalid)?;
        Ok(Self {
            number,
            size,
            offset,
            params,
        })
    }
    pub fn get(&self, key: &str) -> &str {
        self.params
            .get(key)
            .and_then(|v| v.first())
            .map(String::as_str)
            .unwrap_or_default()
    }
    pub fn has(&self, key: &str, term: &str) -> bool {
        self.params
            .get(key)
            .is_some_and(|v| v.iter().flat_map(|s| s.split(',')).any(|s| s == term))
    }
    pub fn response(
        &self,
        app: &Application,
        schema: &str,
        items: Vec<Value>,
        total: i64,
    ) -> Json<Value> {
        app.envelope(schema,json!({"items":items,"total":total,"page":self.number,"per_page":self.size,"total_pages":total/self.size + i64::from(total%self.size>0)}))
    }
}
/// File-backed .81 snapshots use Go's RFC3339Nano wire form. Chrono's
/// AutoSi pads to a multiple of three digits, changing a read-after-write.
pub(crate) fn snapshot_instant(value: impl Into<chrono::DateTime<chrono::FixedOffset>>) -> String {
    let mut stamp = value
        .into()
        .to_rfc3339_opts(chrono::SecondsFormat::AutoSi, true);
    if stamp.contains('.') {
        // Preserve the publisher's UTC offset, including non-hour offsets.
        let end = stamp.len() - if stamp.ends_with('Z') { 1 } else { 6 };
        let digits = stamp[..end].trim_end_matches('0').len();
        stamp.replace_range(digits..end, "");
    }
    stamp
}

pub fn stamp(t: Option<chrono::NaiveDateTime>) -> String {
    t.map(|d| {
        d.and_utc()
            .to_rfc3339_opts(chrono::SecondsFormat::AutoSi, true)
    })
    .unwrap_or_else(|| "0001-01-01T00:00:00Z".into())
}

pub(crate) fn matches_etag(
    headers: &axum::http::HeaderMap,
    key: axum::http::HeaderName,
    tag: &str,
    weak: bool,
) -> bool {
    headers
        .get_all(key)
        .iter()
        .filter_map(|h| h.to_str().ok())
        .flat_map(|h| h.split(','))
        .map(str::trim)
        .any(|s| s == "*" || s == tag || weak && s.strip_prefix("W/") == Some(tag))
}

/// Evaluate only after authentication, resource permissions and the complete
/// authorized projection. A shared resource can change without updated_at
/// changing, for example after a grant, attachment or related task changes.
pub(crate) fn conditional(
    headers: &axum::http::HeaderMap,
    Json(data): Json<Value>,
) -> Result<axum::response::Response> {
    use axum::{
        http::{StatusCode, header},
        response::IntoResponse,
    };
    use sha2::{Digest, Sha256};
    let bytes = serde_json::to_vec(&data).map_err(|_| Problem::invalid())?;
    let tag = format!("\"{:x}\"", Sha256::digest(&bytes));
    let matches = |key, weak| matches_etag(headers, key, &tag, weak);
    let mut res = if headers.contains_key(header::IF_MATCH) && !matches(header::IF_MATCH, false) {
        StatusCode::PRECONDITION_FAILED.into_response()
    } else if matches(header::IF_NONE_MATCH, true) {
        StatusCode::NOT_MODIFIED.into_response()
    } else {
        ([(header::CONTENT_TYPE, "application/json")], bytes).into_response()
    };
    res.headers_mut()
        .insert(header::ETAG, tag.parse().map_err(|_| Problem::invalid())?);
    Ok(res)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn snapshot_preserves_significant_nanoseconds_only() {
        for suffix in [
            "",
            ".1",
            ".12",
            ".123",
            ".000001",
            ".00000001",
            ".123456789",
        ] {
            let time = format!("2026-03-19T02:30:00{suffix}Z");
            let input = time.parse::<chrono::DateTime<chrono::Utc>>().unwrap();
            assert_eq!(snapshot_instant(input), time);
        }
    }

    #[test]
    fn page_is_capped_and_overflow_is_rejected() {
        let p = Page::parse(
            Some("per_page=900&page=2&expand=comment_count&expand=is_unread"),
            50,
        )
        .unwrap();
        assert_eq!((p.size, p.offset), (50, 50));
        assert!(p.has("expand", "is_unread"));
        let empty = Page::parse(Some("page=&per_page="), 50).unwrap();
        assert_eq!((empty.number, empty.size, empty.offset), (1, 50, 0));
        for q in [
            "page=&page=1",
            "per_page=&per_page=",
            "page=0",
            "page=999999999999999999",
            "page=3&page=2",
            "per_page=-1",
        ] {
            assert!(Page::parse(Some(q), 50).is_err());
        }
    }
}
