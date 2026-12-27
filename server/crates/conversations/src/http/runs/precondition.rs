//! Optional, read-only preconditions sent by the new composer. .81 and
//! existing automations still pass through all live authorization checks.
//! Keep headers out of the model payload, retry state and conversation.
use super::{HeaderMap, ProfileVersion};
use std::collections::BTreeMap;

#[derive(Default)]
pub(super) struct Scope {
    pub profile: ProfileVersion,
    pub servers: Option<BTreeMap<String, String>>,
}

impl Scope {
    pub(super) fn read(headers: &HeaderMap) -> Option<Self> {
        fn one<'a>(headers: &'a HeaderMap, key: &str) -> Option<&'a str> {
            let mut list = headers.get_all(key).iter();
            let value = list.next()?.to_str().ok()?;
            (list.next().is_none() && !value.is_empty()).then_some(value)
        }
        let mut current = Self::default();
        for key in [
            "x-astering-settings-version",
            "x-astering-profile-version",
            "x-astering-mcp-revisions",
        ] {
            if !headers.contains_key(key) {
                continue;
            }
            let value = one(headers, key)?;
            match key {
                "x-astering-settings-version" => {
                    if value.len() != 64 || !value.bytes().all(|c| c.is_ascii_hexdigit()) {
                        return None;
                    }
                    current.profile.settings = Some(value.to_owned());
                }
                "x-astering-profile-version" => {
                    let parsed = value.parse::<i64>().ok()?;
                    if parsed < 0 || parsed.to_string() != value {
                        return None;
                    }
                    current.profile.preferences = Some(parsed);
                }
                _ => {
                    if value.len() > 6144 {
                        return None;
                    }
                    let entries: Vec<(String, String)> = serde_json::from_str(value).ok()?;
                    if entries.len() > 20 {
                        return None;
                    }
                    let mut keys = BTreeMap::new();
                    for (id, version) in entries {
                        if id.is_empty()
                            || id.len() > 128
                            || version.is_empty()
                            || version.len() > 128
                            || keys.insert(id, version).is_some()
                        {
                            return None;
                        }
                    }
                    current.servers = Some(keys);
                }
            }
        }
        Some(current)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn header_ambiguity_fails_closed() {
        let mut headers = HeaderMap::new();
        let mcp = "x-astering-mcp-revisions";
        assert!(Scope::read(&headers).unwrap().servers.is_none());
        for v in [
            r#"[["k","a"],["k","b"]]"#,
            r#"[["","a"]]"#,
            r#"[["k",""]]"#,
            "{}",
            "null",
        ] {
            headers.insert(mcp, v.parse().unwrap());
            assert!(Scope::read(&headers).is_none());
        }
        headers.insert(mcp, r#"[["k","a"]]"#.parse().unwrap());
        assert_eq!(Scope::read(&headers).unwrap().servers.unwrap()["k"], "a");
        headers.append(mcp, "[]".parse().unwrap());
        assert!(Scope::read(&headers).is_none());
    }
}
