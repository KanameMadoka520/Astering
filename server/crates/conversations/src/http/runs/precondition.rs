//! Optional, read-only preconditions sent by the new composer. .81 and
//! existing automations still pass through all live authorization checks.
//! Keep headers out of the model payload, retry state and conversation.
use super::{Deserialize, Error, HeaderMap, ProfileVersion, Result, Slot, Uuid};
use std::collections::BTreeMap;

#[derive(Default)]
pub(super) struct Scope {
    pub profile: ProfileVersion,
    pub servers: Option<BTreeMap<String, String>>,
}

fn one<'a>(headers: &'a HeaderMap, key: &str) -> Option<&'a str> {
    let mut list = headers.get_all(key).iter();
    let value = list.next()?.to_str().ok()?;
    (list.next().is_none() && !value.is_empty()).then_some(value)
}

// The target is captured at click time. A delayed request from another tab
// must never cancel the next run or turn a superseded proposal into a stop.
#[derive(Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
pub(super) enum Stop {
    #[serde(skip)]
    Legacy,
    Running {
        id: Uuid,
        execution: Uuid,
    },
    Compact(String),
    Paused {
        id: Uuid,
        status: String,
        finished: Option<String>,
    },
}

impl Stop {
    pub fn read(headers: &HeaderMap) -> Option<Self> {
        const KEY: &str = "x-astering-stop-target";
        if !headers.contains_key(KEY) {
            return Some(Self::Legacy);
        }
        let value = one(headers, KEY)?;
        if value.len() > 320 {
            return None;
        }
        let target = serde_json::from_str(value).ok()?;
        match &target {
            Self::Compact(started) if started.is_empty() => None,
            Self::Paused { status, .. }
                if !matches!(
                    status.as_str(),
                    "awaiting_approval" | "awaiting_input" | "paused"
                ) =>
            {
                None
            }
            _ => Some(target),
        }
    }

    pub fn paused(&self) -> bool {
        matches!(self, Self::Paused { .. })
    }

    // Cancel only the exact Arc we checked. A successor in the directory
    // has its own token, even if admission races the response.
    pub fn cancel(&self, slot: &Slot) -> Result<()> {
        let current = match self {
            Self::Legacy => true,
            Self::Running { id, execution } => {
                *execution == slot.execution_id()
                    && slot.turn.lock().as_ref().is_some_and(|turn| {
                        turn["status"] == "running" && turn["id"] == id.to_string()
                    })
            }
            Self::Compact(started) => slot.compact.lock().as_ref().is_some_and(|snapshot| {
                snapshot["compact_progress"]["started"].as_str() == Some(started.as_str())
            }),
            Self::Paused { .. } => false,
        };
        if !current {
            return Err(Error::Changed);
        }
        slot.cancel.cancel();
        Ok(())
    }
}

impl Scope {
    pub(super) fn read(headers: &HeaderMap) -> Option<Self> {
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
    use super::super::Document;
    use super::*;
    use serde_json::json;

    fn parse(value: &str) -> Option<Stop> {
        let mut headers = HeaderMap::new();
        headers.insert("x-astering-stop-target", value.parse().unwrap());
        Stop::read(&headers)
    }

    #[test]
    fn invalid_stop_never_becomes_an_unconditional_request() {
        for value in [
            "",
            "{}",
            "null",
            "legacy",
            r#""legacy""#,
            r#"{"running":"bad"}"#,
            r#"{"compact":""}"#,
            r#"{"compact":"a","compact":"b"}"#,
            r#"{"paused":{"id":"596bba72-92cc-4ff7-ad31-18e9d53b7646","status":"running"}}"#,
        ] {
            assert!(parse(value).is_none());
        }
        let mut headers = HeaderMap::new();
        let legacy = Stop::read(&headers).unwrap();
        let old = Slot::default();
        legacy.cancel(&old).unwrap();
        assert!(old.cancel.is_cancelled());
        for _ in 0..2 {
            headers.append(
                "x-astering-stop-target",
                r#"{"compact":"a"}"#.parse().unwrap(),
            );
        }
        assert!(Stop::read(&headers).is_none());
    }

    #[test]
    fn a_stop_follows_neither_a_successor_nor_a_retried_compaction() {
        let id = Uuid::new_v4();
        let slot = Slot::default();
        let running =
            parse(&json!({"running":{"id":id,"execution":slot.execution_id()}}).to_string())
                .unwrap();
        assert!(running.cancel(&slot).is_err());
        slot.set(json!({"id":Uuid::new_v4(),"status":"running"}));
        assert!(running.cancel(&slot).is_err());
        slot.set(json!({"id":id,"status":"paused"}));
        assert!(running.cancel(&slot).is_err());
        slot.set(json!({"id":id,"status":"running"}));
        let retry = Slot::default();
        retry.set(json!({"id":id,"status":"running"}));
        assert!(running.cancel(&retry).is_err());
        assert!(!retry.cancel.is_cancelled());
        let request = parse(r#"{"compact":"first"}"#).unwrap();
        assert!(request.cancel(&slot).is_err());
        assert!(!slot.cancel.is_cancelled());
        running.cancel(&slot).unwrap();
        assert!(slot.cancel.is_cancelled());
        let compact = Slot::default();
        *compact.compact.lock() = Some(json!({"compact_progress":{"started":"second"}}));
        assert!(running.cancel(&compact).is_err());
        assert!(request.cancel(&compact).is_err());
        assert!(!compact.cancel.is_cancelled());
        parse(r#"{"compact":"second"}"#)
            .unwrap()
            .cancel(&compact)
            .unwrap();
        assert!(compact.cancel.is_cancelled());
    }

    #[test]
    fn execution_id_only_comes_from_the_live_lease() {
        use super::super::{ChatTurn, Conversation, api::live_snapshot};
        let id = Uuid::new_v4();
        let raw = json!({"id":id,"status":"running","execution_id":Uuid::new_v4()});
        let wire: ChatTurn = serde_json::from_value(raw.clone()).unwrap();
        assert!(wire.execution_id.is_none());
        let mut doc = Conversation {
            turns: vec![wire],
            ..Default::default()
        };
        let slot = Slot::default();
        slot.set(raw.clone());
        slot.overlay(&mut doc);
        assert_eq!(doc.turns[0].execution_id, Some(slot.execution_id()));
        let frame = live_snapshot(&slot, &json!({"turn":raw})).unwrap();
        assert_eq!(
            frame["turn"]["execution_id"],
            slot.execution_id().to_string()
        );
        slot.set(json!({"id":id,"status":"paused"}));
        slot.overlay(&mut doc);
        assert!(
            serde_json::to_value(&doc.turns[0])
                .unwrap()
                .get("execution_id")
                .is_none()
        );
    }

    #[test]
    fn a_resumed_turn_must_match_the_exact_pause() {
        let id = Uuid::new_v4();
        let saved =
            json!({"turns":[{"id":id,"status":"paused","finished":"later","result":{"pause":{}}}]});
        let mut doc = Document::parse(&serde_json::to_vec(&saved).unwrap()).unwrap();
        let target = |key: Uuid, status: &str, stamp: &str| {
            parse(&json!({"paused":{"status":status,"id":key,"finished":stamp}}).to_string())
                .unwrap()
        };
        for stale in [
            target(id, "paused", "earlier"),
            target(id, "awaiting_input", "later"),
            target(Uuid::new_v4(), "paused", "later"),
            Stop::Running {
                id,
                execution: Uuid::new_v4(),
            },
        ] {
            assert!(matches!(doc.stop_paused(&stale), Err(Error::Changed)));
            assert_eq!(doc.last().unwrap(), saved["turns"][0]);
        }
        let seen = target(id, "paused", "later");
        assert!(doc.stop_paused(&seen).unwrap());
        assert_eq!(doc.last().unwrap()["status"], "stopped");
        assert!(matches!(doc.stop_paused(&seen), Err(Error::Changed)));
        assert!(!doc.stop_paused(&Stop::Legacy).unwrap());
    }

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
