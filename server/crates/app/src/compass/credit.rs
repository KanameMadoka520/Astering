use super::*;

// Keep the recorded account ID even when its current profile is unavailable.
// The same team roster that exposes names elsewhere in Compass governs profiles.
const PROFILE: &str = "SELECT jsonb_strip_nulls(jsonb_build_object('id',u.id,
    'name',CASE WHEN position('@' IN u.name)=0 THEN NULLIF(btrim(u.name),'') END,
    'username',CASE WHEN position('@' IN u.username)=0 THEN NULLIF(btrim(u.username),'') END))
    FROM users u JOIN compass_spaces s ON s.id=compass_entries.space_id
    WHERE (s.team_id=0 AND s.owner_id=u.id OR EXISTS(
        SELECT FROM team_members m WHERE m.team_id=s.team_id AND m.user_id=u.id)) AND u.id=";

pub(super) const CREATED_BY: &str =
    const_str::concat!("(", PROFILE, "compass_entries.created_by_id) AS created_by");
pub(super) const ENTRY_EDITOR: &str =
    const_str::concat!("(", PROFILE, "compass_entries.updated_by_id) AS updated_by");
pub(super) const REVISION_EDITOR: &str =
    const_str::concat!("(", PROFILE, "r.updated_by_id) AS updated_by");

// A legacy revision records the saver and the time. Its first row establishes
// a creation event only when it also matches the entry's creation metadata.
pub(super) const REVISION_ACTIONS: &str =
    "COALESCE(r.actions,CASE WHEN r.revision=1 AND r.updated_by_id>0
        AND r.updated_by_id=compass_entries.created_by_id
        AND r.created=compass_entries.created THEN ARRAY['created']::text[] END)";

pub(super) const ENTRY_CHANGE: &str = const_str::concat!(
    "(SELECT jsonb_strip_nulls(jsonb_build_object('actions',",
    REVISION_ACTIONS,
    ",'source',r.source,'restored_from_revision',r.restored_from_revision))
    FROM compass_revisions r WHERE r.entry_id=compass_entries.id
        AND r.revision=compass_entries.revision) AS change,
    (SELECT r.source FROM compass_revisions r WHERE r.entry_id=compass_entries.id
        AND r.revision=1) AS created_source"
);

#[derive(Default, Deserialize, Serialize, sqlx::FromRow)]
pub(super) struct Change {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) actions: Option<Vec<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) source: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) restored_from_revision: Option<i64>,
}

impl Change {
    pub(super) fn project(&self, data: &mut Value) -> Result<()> {
        let Value::Object(fields) = serde_json::to_value(self).map_err(|_| Problem::invalid())?
        else {
            return Err(Problem::invalid());
        };
        data.as_object_mut()
            .ok_or_else(Problem::invalid)?
            .extend(fields);
        Ok(())
    }
}

pub(super) fn contributor(value: &Value) -> bool {
    value.as_object().is_some_and(|fields| {
        value["id"].as_i64().is_some_and(|id| id > 0)
            && fields.iter().all(|(field, value)| match field.as_str() {
                "id" => true,
                "name" | "username" => value.is_string(),
                _ => false,
            })
    })
}

pub(super) fn action(value: &str) -> bool {
    matches!(
        value,
        "created"
            | "edited"
            | "archived"
            | "trashed"
            | "restored_to_library"
            | "pinned"
            | "unpinned"
            | "audience_changed"
            | "restored_revision"
    )
}

pub(super) fn source(value: &str) -> bool {
    matches!(value, "account" | "api_token" | "arona")
}
