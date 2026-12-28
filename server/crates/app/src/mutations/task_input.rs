//! The HTTP Task object includes read-only response metadata. Validate the
//! complete command before applying a bulk field mask or reserving any indexes.
//! Keep the internal NewTask decoder strict for agents and import callers.
use super::*;

const RESPONSE: &[&str] = &[
    "$schema",
    "id",
    "index",
    "identifier",
    "done_at",
    "created",
    "updated",
    "deleted_at",
    "created_by",
    "routine",
    "labels",
    "attachments",
    "comments",
    "comment_count",
    "time_entries_count",
    "related_tasks",
    "position",
    "positions",
    "reactions",
    "subscription",
    "is_unread",
    "max_permission",
];

const PERSON: &[&str] = &[
    "id",
    "name",
    "username",
    "email",
    "bot_owner_id",
    "created",
    "updated",
];

fn record(value: &Value, allowed: &[&str]) -> Result<()> {
    for (key, value) in value.as_object().ok_or_else(Problem::invalid)? {
        if !allowed.contains(&key.as_str()) || !valid(key, value)? {
            return Err(Problem::invalid());
        }
    }
    Ok(())
}

fn records(value: &Value, allowed: &[&str]) -> Result<()> {
    if !value.is_null() {
        for item in value.as_array().ok_or_else(Problem::invalid)? {
            record(item, allowed)?;
        }
    }
    Ok(())
}

// Response-only fields never become writes. Reject malformed echoes before
// stripping them so an invalid body cannot clear other fields during a PUT.
fn valid(key: &str, value: &Value) -> Result<bool> {
    if value.is_null() {
        return Ok(true);
    }
    match key {
        "id" | "index" | "task_id" | "bot_owner_id" | "project_view_id" | "comment_count"
        | "time_entries_count" | "limit" | "count" | "max_permission" => Ok(value.is_i64()),
        "position" => Ok(value.is_number()),
        "is_unread" => Ok(value.is_boolean()),
        "created" | "updated" | "deleted_at" | "done_at" => Ok(value
            .as_str()
            .is_some_and(|s| chrono::DateTime::parse_from_rfc3339(s).is_ok())),
        "subscription" | "routine" | "reactions" | "related_tasks" | "file" => {
            Ok(value.is_object())
        }
        "author" | "created_by" => record(value, PERSON).map(|_| true),
        "positions" => records(value, &["task_id", "project_view_id", "position"]).map(|_| true),
        "labels" => records(
            value,
            &[
                "id",
                "title",
                "description",
                "hex_color",
                "created_by",
                "created",
                "updated",
            ],
        )
        .map(|_| true),
        "attachments" => {
            records(value, &["id", "task_id", "created_by", "file", "created"]).map(|_| true)
        }
        "comments" => records(
            value,
            &["id", "comment", "author", "reactions", "created", "updated"],
        )
        .map(|_| true),
        "tasks" => Ok(value
            .as_array()
            .is_some_and(|rows| rows.iter().all(Value::is_object))),
        _ => Ok(value.is_string()),
    }
}

pub(super) fn assignees(value: &Value) -> Result<Vec<i64>> {
    records(value, PERSON)?;
    value
        .as_array()
        .into_iter()
        .flatten()
        .map(|member| {
            member["id"]
                .as_i64()
                .filter(|id| *id > 0)
                .ok_or_else(Problem::invalid)
        })
        .collect()
}

pub(super) fn color(text: &str) -> Result<&str> {
    let raw = text.strip_prefix('#').unwrap_or(text);
    if !color_valid(raw) || text == "#" {
        return Err(Problem::invalid());
    }
    Ok(raw)
}

// All writable fields are checked, including those outside a bulk update mask.
// The sparse object is retained to distinguish a missing field from a zero.
fn decode(mut data: Value, sparse: bool) -> Result<(NewTask, Value)> {
    let body = data.as_object_mut().ok_or_else(Problem::invalid)?;
    for key in RESPONSE {
        if let Some(value) = body.remove(*key)
            && !valid(key, &value)?
        {
            return Err(Problem::invalid());
        }
    }
    if body.get("title").and_then(Value::as_str) == Some("") {
        return Err(Problem::invalid());
    }
    if let Some(buckets) = body.get("buckets") {
        records(
            buckets,
            &[
                "id",
                "title",
                "project_view_id",
                "tasks",
                "limit",
                "count",
                "position",
                "created",
                "updated",
                "created_by",
            ],
        )?;
    }
    let members = body.remove("assignees");
    let requested = members
        .as_ref()
        .map(assignees)
        .transpose()?
        .unwrap_or_default();
    if let Some(text) = body.get("hex_color").and_then(Value::as_str) {
        body.insert("hex_color".into(), json!(color(text)?));
    }
    body.retain(|key, v| {
        !v.is_null() || !(replace::COLUMNS.contains(&key.as_str()) || key == "buckets")
    });
    let mut typed = data.clone();
    if sparse && typed.get("title").is_none() {
        typed["title"] = json!("");
    }
    let mut task: NewTask = serde_json::from_value(typed).map_err(|_| Problem::invalid())?;
    task.assignees = requested;
    if let Some(people) = members {
        data["assignees"] = people;
    }
    Ok((task, data))
}

pub(super) fn draft(data: Value, p: ProjectId) -> Result<NewTask> {
    let (mut task, _) = decode(data, false)?;
    // .81 always uses the authorized route project for both create operations.
    task.project_id = Some(p);
    Ok(task)
}

pub(super) fn values(data: Value, sparse: bool) -> Result<Value> {
    if data.is_null() && sparse {
        return Ok(data);
    }
    decode(data, sparse).map(|(_, data)| data)
}

pub(super) fn audit(app: &Application, actor: &dyn Subject, item: &Value) {
    if let Some(task) = item["id"].as_i64() {
        app.audit(actor, TaskEvent::Created(task));
        for user in item["assignees"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|u| u["id"].as_i64())
        {
            app.audit(actor, TaskEvent::Assigned { task, user });
        }
    }
}

// A task patch may test or replace an assignee ID inside an existing list.
// Apply it to the private task snapshot. Grant checks and writes happen only
// after every operation has succeeded and the final project has been locked.
pub(super) fn edit_assignees(task: &mut Value, op: &Op) -> Result<()> {
    if !matches!(op.op.as_str(), "test" | "add" | "replace" | "remove") {
        return Err(Problem::invalid());
    }
    let mut command = json!({"op":op.op,"path":op.path});
    if op.op != "remove" {
        command["value"] = op.value.clone();
    }
    let patch = json_patch::Patch::deserialize(Value::Array(vec![command]))
        .map_err(|_| Problem::invalid())?;
    json_patch::patch(task, &patch).map_err(|err| {
        if matches!(err.kind, json_patch::PatchErrorKind::TestFailed) {
            Problem::conflict()
        } else {
            Problem::invalid()
        }
    })
}

// A transfer may keep all previous assignees. Checking only newly added
// rows would leave a member of the source project assigned in a private one.
pub(super) async fn validate_destination(
    tx: &mut PgConnection,
    project: ProjectId,
    ids: &[i64],
) -> Result<()> {
    let people = sqlx::query_scalar::<_, i64>(
        "SELECT DISTINCT user_id FROM task_assignees WHERE task_id=ANY($1) ORDER BY user_id",
    )
    .bind(ids)
    .fetch_all(&mut *tx)
    .await?;
    tasks::assignees::validate(tx, project, &people).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn response_echo_cannot_redirect_a_new_task() {
        let draft = draft(
            json!({"title":"Queue","project_id":2,"index":33,"created_by":{"id":8},
            "hex_color":"#ffaa11","assignees":[{"id":7,"username":"Example"}]}),
            ProjectId(1),
        )
        .unwrap();
        assert_eq!(draft.project_id, Some(ProjectId(1)));
        assert_eq!(draft.assignees, [7]);
        assert_eq!(draft.hex_color, "ffaa11");
        assert!(
            serde_json::from_value::<NewTask>(json!({"title":"X","assignees":[{"id":7}]})).is_err()
        );
    }

    #[test]
    fn invalid_unselected_fields_do_not_bypass_the_bulk_mask() {
        for input in [
            json!({"unknown":1}),
            json!({"unknown":null}),
            json!({"created_by":{"unknown":true}}),
            json!({"labels":[2]}),
            json!({"assignees":[{"id":7,"username":2}]}),
            json!({"done":"false"}),
            json!({"reminders":[{"hidden":1}]}),
            json!({"buckets":[{"id":7,"project_view_id":8,"hidden":1}]}),
            json!({"assignees":[{"id":7,"extra":false}]}),
            json!({"assignees":[[7]]}),
        ] {
            assert!(values(input, true).is_err());
        }
        assert_eq!(
            values(json!({"priority":-7,"done":false}), true).unwrap(),
            json!({"priority":-7,"done":false})
        );
    }
}
