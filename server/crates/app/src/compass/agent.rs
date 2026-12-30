//! Agent tools go through the ordinary Compass query, sanitization and
//! write paths. Revisions and live team membership are checked on each write.
use super::*;
use astering_conversations::Plan;
use sha2::{Digest, Sha256};
use uuid::Uuid;

pub(crate) fn reads(name: &str) -> bool {
    matches!(
        name,
        "list_compass_spaces"
            | "get_compass_space"
            | "list_compass_entries"
            | "get_compass_entry"
            | "list_compass_revisions"
            | "get_compass_revision"
            | "list_compass_topics"
    )
}
pub(crate) fn writes(name: &str) -> bool {
    matches!(
        name,
        "create_compass_space"
            | "update_compass_space"
            | "create_compass_entry"
            | "update_compass_entry"
            | "restore_compass_revision"
    )
}
fn id(v: &Value, key: &str) -> Result<i64> {
    v[key]
        .as_i64()
        .filter(|n| *n > 0)
        .ok_or_else(Problem::invalid)
}
pub(crate) async fn inspect(
    app: &Application,
    actor: &Actor,
    name: &str,
    args: &Value,
    query: Option<String>,
) -> Result<Value> {
    let state = State(app.clone());
    let actor = AccountActor::from(actor);
    let raw = RawQuery(query);
    let response = match name {
        "list_compass_spaces" => spaces::list_payload(state, actor, raw).await?,
        "get_compass_space" => spaces::read_payload(state, actor, Path(id(args, "id")?)).await?,
        "list_compass_entries" => {
            library::list_payload(state, actor, Path(id(args, "space_id")?), raw).await?
        }
        "get_compass_entry" => entries::read_payload(state, actor, Path(id(args, "id")?)).await?,
        "list_compass_revisions" => {
            library::history_payload(state, actor, Path(id(args, "id")?), raw).await?
        }
        "get_compass_revision" => {
            entries::version_payload(state, actor, Path((id(args, "id")?, id(args, "revision")?)))
                .await?
        }
        "list_compass_topics" => {
            library::topics_payload(state, actor, Path(id(args, "space_id")?)).await?
        }
        _ => return Err(Problem::denied()),
    };
    let mut result = response.0;
    remove_audience(&mut result);
    if let Some(items) = result.get_mut("items").and_then(Value::as_array_mut) {
        for item in items {
            remove_audience(item);
        }
    }
    Ok(result)
}

fn remove_audience(value: &mut Value) {
    if let Some(object) = value.as_object_mut() {
        object.remove("audience");
        object.remove("can_manage_audience");
    }
}

fn fields(data: &Value) -> Value {
    let mut result = json!({});
    for key in [
        "id",
        "space_id",
        "team_id",
        "title",
        "kind",
        "category",
        "state",
        "pinned",
        "theme",
        "revision",
        "max_permission",
        "restricted",
        "image_count",
        "content_bytes",
    ] {
        if let Some(value) = data.get(key) {
            result[key] = value.clone()
        }
    }
    result
}
pub(crate) async fn prepare(
    app: &Application,
    actor: &Actor,
    name: &str,
    args: &Value,
) -> Result<Plan> {
    let mut before = json!([]);
    let mut after = fields(args);
    let mut restore = Value::Null;
    if name == "create_compass_space" {
        let team_id = args["team_id"].as_i64().unwrap_or_default();
        if team_id > 0 {
            let mut tx = app.0.auth.begin_authorized(&actor.0).await?;
            if team(&mut tx, actor.id(), team_id, false).await? < 2 {
                return Err(Problem::denied());
            }
            tx.rollback().await?;
        }
    } else {
        let current = match name {
            "update_compass_space" => inspect(app, actor, "get_compass_space", args, None).await?,
            "create_compass_entry" => {
                inspect(
                    app,
                    actor,
                    "get_compass_space",
                    &json!({"id":id(args,"space_id")?}),
                    None,
                )
                .await?
            }
            "update_compass_entry" | "restore_compass_revision" => {
                inspect(app, actor, "get_compass_entry", args, None).await?
            }
            _ => return Err(Problem::denied()),
        };
        let role = if name == "update_compass_space" { 2 } else { 1 };
        if current["max_permission"].as_i64().unwrap_or_default() < role {
            return Err(Problem::denied());
        }
        if name != "create_compass_entry" {
            let key = if name == "restore_compass_revision" {
                "expected_revision"
            } else {
                "revision"
            };
            if id(args, key)? != id(&current, "revision")? {
                return Err(STALE);
            }
            if name == "restore_compass_revision" {
                let mut target = inspect(app, actor, "get_compass_revision", args, None).await?;
                after = fields(&target);
                after["state"] = current["state"].clone();
                after["pinned"] = current["pinned"].clone();
                after["source_revision"] = args["revision"].clone();
                if let Some(snapshot) = target.as_object_mut() {
                    // A contributor's profile or membership can change while
                    // the approved historical content remains the same.
                    snapshot.remove("created_by");
                    snapshot.remove("updated_by");
                }
                restore = format!("{:x}", Sha256::digest(target.to_string())).into();
            } else if args.as_object().is_none_or(|o| o.len() <= 2) {
                return Err(Problem::invalid());
            }
            after["based_on_revision"] = current["revision"].clone();
            if let Some(fields) = after.as_object_mut() {
                fields.remove("revision");
            }
        }
        before = json!([fields(&current)]);
    }
    let version = format!(
        "{:x}",
        Sha256::digest(json!([actor.id(), name, args, before, after, restore]).to_string())
    );
    Ok(Plan {
        version,
        before,
        after,
        ..Default::default()
    })
}
pub(crate) async fn execute(
    app: &Application,
    actor: &Actor,
    name: &str,
    args: &Value,
    expected: &Plan,
    op: Uuid,
) -> Result<Value> {
    if op.is_nil() || prepare(app, actor, name, args).await? != *expected {
        return Err(STALE);
    }
    let mut data = args.clone();
    if let Some(map) = data.as_object_mut() {
        map.remove("id");
        map.remove("space_id");
    }
    let current = match name {
        "create_compass_space" => {
            spaces::create(
                State(app.clone()),
                AccountActor::from(actor),
                crate::object::NamedJson(
                    serde_json::from_value::<crate::object::Object<_>>(data)
                        .map_err(|_| Problem::invalid())?
                        .0,
                ),
            )
            .await?
            .1
            .0
        }
        "update_compass_space" => {
            spaces::patch_from_agent(app, &AccountActor::from(actor), id(args, "id")?, data)
                .await?
                .0
        }
        _ => {
            let write = match name {
                "create_compass_entry" => entries::Write::Create(
                    id(args, "space_id")?,
                    serde_json::from_value(data).map_err(|_| Problem::invalid())?,
                ),
                "update_compass_entry" => entries::Write::ToolPatch(id(args, "id")?, data),
                "restore_compass_revision" => entries::Write::Restore(
                    id(args, "id")?,
                    id(args, "revision")?,
                    id(args, "expected_revision")?,
                ),
                _ => return Err(Problem::denied()),
            };
            write.persist_agent(app, actor).await?.0
        }
    };
    let mut receipt = fields(&current);
    receipt["operation_id"] = json!(op);
    receipt["success"] = true.into();
    receipt["verified"] = true.into();
    Ok(receipt)
}
