//! .81 accepts server projections on PUT. Check their shape but persist only
//! the editable fields. Partial writes apply to one authorized snapshot.
use super::*;
use serde::de::DeserializeOwned;

#[derive(Clone, Copy, PartialEq)]
pub(super) enum Form {
    Space,
    Entry,
}

fn text(v: &Value, max: usize) -> bool {
    v.as_str().is_some_and(|s| s.chars().count() <= max)
}

impl Form {
    fn accepts(self, key: &str, v: &Value) -> bool {
        let valid = match (self, key) {
            (_, "$schema") => true,
            (_, "created" | "updated") => v
                .as_str()
                .is_some_and(|s| chrono::DateTime::parse_from_rfc3339(s).is_ok()),
            (_, "id" | "max_permission") => v.is_i64(),
            (_, "title") => {
                v.as_str().is_some_and(|s| !s.is_empty())
                    && text(v, if self == Self::Space { 80 } else { 200 })
            }
            (_, "revision") | (Self::Space, "team_id" | "background_file_id") => {
                v.as_i64().is_some_and(|n| n >= 0)
            }
            (Self::Space, "owner_id" | "pinned_count" | "entry_count")
            | (
                Self::Entry,
                "space_id" | "created_by_id" | "updated_by_id" | "image_count" | "content_bytes",
            ) => v.is_i64(),
            (Self::Entry, "created_by" | "updated_by") => credit::contributor(v),
            (Self::Entry, "created_source" | "source") => v.as_str().is_some_and(credit::source),
            (Self::Entry, "restored_from_revision") => v.as_i64().is_some_and(|n| n > 0),
            (Self::Entry, "actions") => v.as_array().is_some_and(|actions| {
                actions.len() <= 9
                    && actions
                        .iter()
                        .all(|v| v.as_str().is_some_and(credit::action))
            }),
            (Self::Space, "background_focus_x" | "background_focus_y") => {
                v.as_i64().is_some_and(|n| (0..=100).contains(&n))
            }
            (Self::Space, "background_scrim") => {
                matches!(v.as_str(), Some("soft" | "medium" | "strong"))
            }
            (Self::Space, "introduction") => text(v, 65536),
            (Self::Space, "motto") | (Self::Entry, "subtitle") => text(v, 600),
            (_, "theme") => v
                .as_str()
                .is_some_and(|v| theme(v) || (self == Self::Entry && v == "inherit")),
            (Self::Entry, "audience") => v.is_object(),
            (Self::Entry, "restricted" | "can_manage_audience") => v.is_boolean(),
            (Self::Entry, "tags") => v
                .as_array()
                .is_some_and(|a| a.len() <= 24 && a.iter().all(Value::is_string)),
            (Self::Entry, "quote") => text(v, 1000),
            (Self::Entry, "kind") => v.as_str().is_some_and(entries::kind),
            (Self::Entry, "pinned") => v.is_boolean(),
            (Self::Entry, "state") => matches!(v.as_str(), Some("active" | "archived" | "trashed")),
            (Self::Entry, "category") => text(v, 80),
            (Self::Entry, "content") => text(v, 2097152),
            (Self::Entry, "excerpt") => v.is_string(),
            _ => return false,
        };
        v.is_null() || valid
    }

    pub(super) fn decode<T: DeserializeOwned>(self, mut payload: Value) -> Result<T> {
        let fields = payload.as_object_mut().ok_or_else(Problem::invalid)?;
        for (key, value) in fields.iter() {
            if !self.accepts(key, value) {
                return Err(Problem::invalid());
            }
        }
        fields.retain(|_, v| !v.is_null());
        serde_json::from_value(payload).map_err(|_| Problem::invalid())
    }

    pub(super) fn patch<T: DeserializeOwned>(
        self,
        original: Value,
        doc: Value,
        http: bool,
    ) -> Result<T> {
        let mut next = original.clone();
        if doc.is_object() {
            json_patch::merge(&mut next, &doc);
        } else {
            // One article can be several MiB long. Do not copy entire
            // documents or nested arrays into tags via JSON pointers.
            let ops = doc
                .as_array()
                .filter(|a| a.len() <= 64)
                .ok_or_else(Problem::invalid)?;
            let valid = |p: &str| {
                p.strip_prefix('/').is_some_and(|key| {
                    (!key.is_empty() && !key.contains(['/', '~']))
                        || (self == Self::Entry
                            && key
                                .strip_prefix("tags/")
                                .is_some_and(|s| s == "-" || s.parse::<usize>().is_ok()))
                })
            };
            for op in ops {
                let target = op["path"].as_str().ok_or_else(Problem::invalid)?;
                if !valid(target) {
                    return Err(Problem::invalid());
                }
                // Validate against the intermediate state, not just the input.
                // Bound each duplication to a short metadata value.
                if matches!(op["op"].as_str(), Some("copy" | "move")) {
                    let from = op["from"]
                        .as_str()
                        .filter(|p| valid(p))
                        .ok_or_else(Problem::invalid)?;
                    let value = next.pointer(from).ok_or_else(Problem::invalid)?;
                    if value.is_array()
                        || value.is_object()
                        || value.as_str().is_some_and(|s| s.len() > 4096)
                    {
                        return Err(Problem::invalid());
                    }
                }
                let change =
                    json_patch::PatchOperation::deserialize(op).map_err(|_| Problem::invalid())?;
                json_patch::patch_unsafe(&mut next, &[change]).map_err(|_| Problem::invalid())?;
            }
        }
        if http && original == next {
            return Err(Problem::unchanged());
        }
        for field in ["theme", "kind", "state"] {
            if original.get(field).is_some() && next.get(field).is_none() {
                return Err(invalid("Required writing field is missing."));
            }
        }
        self.decode(next)
    }
}
