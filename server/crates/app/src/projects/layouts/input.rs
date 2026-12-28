// .81 view edits may update just one filter member or one computed column.
// Apply the entire patch to a private copy before writing any view state.
use super::*;

pub(super) fn fields(mut raw: Value) -> Result<Fields> {
    let object = raw.as_object_mut().ok_or_else(Problem::invalid)?;
    for key in [
        "$schema",
        "id",
        "project_id",
        "created",
        "updated",
        "max_permission",
    ] {
        object.remove(key);
    }
    serde_json::from_value(raw).map_err(|_| Problem::invalid())
}

fn editable(key: &str) -> bool {
    matches!(
        key,
        "title"
            | "view_kind"
            | "filter"
            | "position"
            | "bucket_configuration_mode"
            | "bucket_configuration"
            | "default_bucket_id"
            | "done_bucket_id"
    )
}

pub(super) fn change(old: &Value, mut doc: Value) -> Result<Fields> {
    let mut next = old.clone();
    if let Some(changes) = doc.as_object() {
        if changes.keys().any(|key| !editable(key)) {
            return Err(Problem::invalid());
        }
        json_patch::merge(&mut next, &doc);
    } else {
        let ops = doc
            .as_array_mut()
            .filter(|ops| ops.len() <= 64)
            .ok_or_else(Problem::invalid)?;
        for op in ops {
            let path = op["path"].as_str().ok_or_else(Problem::invalid)?;
            let verb = op["op"].as_str().ok_or_else(Problem::invalid)?;
            let root = path.strip_prefix('/').ok_or_else(Problem::invalid)?;
            if !matches!(verb, "test" | "add" | "replace" | "remove")
                || !(editable(root)
                    || root.starts_with("filter/")
                    || root.starts_with("bucket_configuration/")
                    || verb == "test"
                        && matches!(root, "id" | "project_id" | "created" | "updated"))
            {
                return Err(Problem::invalid());
            }
            // PostgreSQL returns positions as float8 even when the SDK sends
            // an integral JSON number. Retain numeric tests without rounding IDs.
            if root == "position"
                && let Some(n) = op["value"].as_f64()
            {
                op["value"] = json!(n);
            }
        }
        let patch = json_patch::Patch::deserialize(doc).map_err(|_| Problem::invalid())?;
        json_patch::patch(&mut next, &patch).map_err(|error| {
            if matches!(error.kind, json_patch::PatchErrorKind::TestFailed) {
                Problem::conflict()
            } else {
                Problem::invalid()
            }
        })?;
    }
    if &next == old {
        return Err(Problem::unchanged());
    }
    fields(next)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn editing_search_does_not_replace_the_filter() {
        let old = json!({"title":"Queue", "filter":{"s":"x","filter":"done = false",
            "sort_by":["id"],"order_by":["desc"]}});
        let updated = change(&old, json!({"filter":{"s":"y"}})).unwrap();
        let filter = updated.filter.unwrap();
        assert_eq!(filter.s, "y");
        assert_eq!(filter.filter, "done = false");
        assert_eq!(filter.sort_by.unwrap(), ["id"]);
        assert_eq!(filter.order_by.unwrap(), ["desc"]);
        assert!(change(&old, json!({"filter":{"typo":1}})).is_err());
        assert!(matches!(
            change(&old, json!({})),
            Err(Problem::Request(StatusCode::NOT_MODIFIED, ..))
        ));
    }

    #[test]
    fn nested_column_edit_and_late_error_are_isolated() {
        let old = json!({"id":4,"title":"Q","position":50.0,
            "bucket_configuration":[{"title":"X","filter":{"filter":"id > 0"}}]});
        let mut edits = json!([
            {"op":"test","path":"/position","value":50},
            {"op":"replace","path":"/bucket_configuration/0/title","value":"Y"}]);
        let updated = change(&old, edits.clone()).unwrap();
        assert_eq!(updated.bucket_configuration.unwrap()[0].title, "Y");
        edits
            .as_array_mut()
            .unwrap()
            .push(json!({"op":"replace","path":"/id","value":3}));
        assert!(change(&old, edits).is_err());
        assert_eq!(old["bucket_configuration"][0]["title"], "X");
    }
}
