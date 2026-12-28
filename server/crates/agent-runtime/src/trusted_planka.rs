//! An explicitly configured self-hosted Planka API. There is no generic
//! private fetch operation. Credentials stay on one origin and API root.

use crate::{
    Failure, Result,
    operator::{explicit_ca, pinned},
};
use reqwest::{Client, RequestBuilder, Url};
use serde::Deserialize;
use std::net::Ipv4Addr;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Rule {
    user_id: i64,
    api_url: String,
    address: Ipv4Addr,
    #[serde(default, deserialize_with = "explicit_ca")]
    ca_pem: Option<String>,
}

pub struct Site {
    owner: i64,
    api: Url,
    client: Client,
}

#[derive(Clone)]
pub struct Connection {
    api: Url,
    client: Client,
}

impl Site {
    pub fn parse(json: &str) -> Result<Self> {
        if json.len() > 16 * 1024 {
            return Err(Failure::Invalid);
        }
        let rule: Rule = serde_json::from_str(json).map_err(|_| Failure::Invalid)?;
        if rule.user_id <= 0 || !rule.api_url.ends_with("/api") {
            return Err(Failure::Invalid);
        }
        let (api, client) = pinned(&rule.api_url, rule.address, rule.ca_pem)?;
        Ok(Self {
            owner: rule.user_id,
            api,
            client,
        })
    }

    /// The reserved host may only be used by the configured user with
    /// exactly the configured root. Other domains keep the public policy.
    pub fn bind(&self, user: i64, raw: &str) -> Result<Option<Connection>> {
        let parsed = Url::parse(raw.trim()).map_err(|_| Failure::Destination)?;
        if parsed.domain().map(|name| name.trim_end_matches('.')) != self.api.domain() {
            return Ok(None);
        }
        if user != self.owner || raw != self.api.as_str() {
            return Err(Failure::Destination);
        }
        Ok(Some(Connection {
            api: self.api.clone(),
            client: self.client.clone(),
        }))
    }
}
fn key(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 1024
        && id
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || b"_-".contains(&c))
}

impl Connection {
    fn path<'a>(&self, url: &'a Url) -> Result<&'a str> {
        if self.api.origin() != url.origin()
            || !url.username().is_empty()
            || url.password().is_some()
            || url.fragment().is_some()
        {
            return Err(Failure::Destination);
        }
        let root = self
            .api
            .path()
            .strip_suffix("/api")
            .ok_or(Failure::Destination)?;
        url.path()
            .strip_prefix(root)
            .and_then(|p| p.strip_prefix('/'))
            .ok_or(Failure::Destination)
    }
    pub fn login(&self, url: Url) -> Result<RequestBuilder> {
        if self.path(&url)? != "api/access-tokens" || url.query().is_some() {
            return Err(Failure::Destination);
        }
        Ok(self.client.post(url))
    }
    pub fn logout(&self, url: Url) -> Result<RequestBuilder> {
        if self.path(&url)? != "api/access-tokens/me" || url.query().is_some() {
            return Err(Failure::Destination);
        }
        Ok(self.client.delete(url))
    }
    pub fn read(&self, url: Url, file: bool) -> Result<RequestBuilder> {
        let path = self.path(&url)?;
        let segments = path.split('/').collect::<Vec<_>>();
        let query = url.query_pairs().map(|(key, _)| key).collect::<Vec<_>>();
        let valid = match segments.as_slice() {
            ["api", "users", "me"] | ["api", "projects"] => !file && query.is_empty(),
            ["api", "boards", id] => !file && key(id) && query.is_empty(),
            ["api", "lists", id, "cards"] => {
                !file
                    && key(id)
                    && (query.is_empty() || query == ["before[listChangedAt]", "before[id]"])
            }
            ["api", "cards", id, "comments"] => {
                !file && key(id) && (query.is_empty() || query == ["beforeId"])
            }
            ["attachments", id, "download", name] => {
                file && key(id) && !name.is_empty() && query.is_empty() && {
                    let name = name.to_ascii_lowercase();
                    !["%2f", "%5c", "%25", "%00"]
                        .iter()
                        .any(|token| name.contains(token))
                }
            }
            _ => false,
        };
        if !valid {
            return Err(Failure::Destination);
        }
        Ok(self.client.get(url))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    const ROOT: &str = "https://import.example.invalid/root/api";
    fn site() -> Site {
        Site::parse(
            &serde_json::json!({"api_url":ROOT,"user_id":23,"address":"10.12.3.4"}).to_string(),
        )
        .unwrap()
    }
    #[test]
    fn unrelated_account_and_other_paths_get_no_pin() {
        let s = site();
        assert!(s.bind(42, ROOT).is_err());
        assert!(
            s.bind(23, "https://outside.example.invalid/root/api")
                .unwrap()
                .is_none()
        );
        for v in [
            "https://import.example.invalid/root",
            "https://import.example.invalid./root/api",
            "https://import.example.invalid/root/api?next",
            "https://import.example.invalid/x/../root/api",
            "https://import.example.invalid/other/api",
            "https://import.example.invalid:8443/root/api",
        ] {
            assert!(s.bind(23, v).is_err())
        }
    }
    #[test]
    fn check_the_complete_route_and_request_purpose() {
        let c = site().bind(23, ROOT).unwrap().unwrap();
        let route =
            |s: &str| Url::parse(&format!("https://import.example.invalid/root/{s}")).unwrap();
        assert!(c.login(route("api/access-tokens")).is_ok());
        assert!(c.logout(route("api/access-tokens/me")).is_ok());
        assert!(c.login(route("api/access-tokens/me")).is_err());
        assert!(c.logout(route("api/access-tokens/me?q")).is_err());
        for p in [
            "api/users/me",
            "api/projects",
            "api/boards/22",
            "api/cards/7/comments?beforeId=1",
            "api/lists/Q_2/cards?before%5BlistChangedAt%5D=when&before%5Bid%5D=1",
        ] {
            assert!(c.read(route(p), false).is_ok());
            assert!(c.read(route(p), true).is_err());
        }
        let file = route("attachments/3/download/中文图.png");
        assert!(c.read(file.clone(), true).is_ok());
        assert!(c.read(file, false).is_err());
        for p in [
            "api/projects?x=1",
            "api/projects#abc",
            "api/access-tokens",
            "api/thumbs",
            "api/boards/a%252Fb",
            "api/users/name",
            "api/boards/a/b",
            "../other/api/users/me",
            "api/boards",
            "api/cards/3/comments?url=injected",
            "attachments/a/download/a%5cb",
            "attachments/1/download/a%2Fb",
        ] {
            assert!(c.read(route(p), true).is_err());
            assert!(c.read(route(p), false).is_err());
        }
        assert!(
            c.read(
                Url::parse("https://other.invalid/root/api/users/me").unwrap(),
                false
            )
            .is_err()
        )
    }
}
