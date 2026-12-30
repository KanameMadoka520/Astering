use super::*;
use crate::assistant::map_error;
use astering_conversations::{Plan, ToolError};
use sha2::{Digest, Sha256};
use uuid::Uuid;

type ToolResult<T> = std::result::Result<T, ToolError>;

pub(crate) fn reads(name: &str) -> bool {
    name == "list_wellness_sleep"
}
pub(crate) fn writes(name: &str) -> bool {
    matches!(
        name,
        "log_wellness_sleep" | "update_wellness_sleep" | "delete_wellness_sleep"
    )
}

pub(crate) async fn inspect(
    app: &Application,
    actor: &Actor,
    name: &str,
    args: &Value,
) -> Result<Value> {
    if !reads(name) {
        return Err(Problem::denied());
    }
    let (query, page, per_page, offset) = agent::Selection::parse(args, false)?;
    let mut tx = begin(app, actor).await?;
    let tz = entries::zone(&mut tx, app, actor).await?;
    let (start, end) = query.range(Utc::now().with_timezone(&tz).date_naive())?;
    let mut items = sleep::list(
        &mut tx,
        actor.id(),
        query.id,
        start,
        end,
        Some(i64::from(per_page) + 1),
        offset,
    )
    .await?;
    tx.commit().await?;
    if query.id.is_some() && items.is_empty() {
        return Err(MISSING);
    }
    let more = items.len() > per_page as usize;
    items.truncate(per_page as usize);
    if query.id.is_none() {
        for item in &mut items {
            agent::preview(item);
        }
    }
    let mut result = json!({"items":items,"page":page,"per_page":per_page,"has_more":more,
        "timezone":tz.name()});
    if query.id.is_none() {
        result["date_from"] = json!(start);
        result["date_until"] = json!(end);
    }
    Ok(result)
}

struct Checked {
    tx: Transaction<'static, Postgres>,
    plan: Plan,
    record: sleep::Record,
}

fn merge(args: &Value, before: &Value, creating: bool) -> Result<sleep::Edit> {
    let mut body = json!({});
    if !creating {
        for key in ["kind", "start_local", "end_local", "description", "quality"] {
            body[key] = before[key].clone();
        }
    }
    for (key, value) in args.as_object().ok_or_else(Problem::invalid)? {
        if value.is_null() {
            return Err(Problem::invalid());
        }
        match key.as_str() {
            "id" | "expected_revision" if !creating => (),
            "kind" | "start_local" | "end_local" | "description" | "quality" => {
                body[key] = value.clone()
            }
            "clear_quality" if !creating && value.is_boolean() => {
                if value == true {
                    if args.get("quality").is_some() {
                        return Err(Problem::invalid());
                    }
                    body["quality"] = Value::Null;
                }
            }
            _ => return Err(Problem::invalid()),
        }
    }
    serde_json::from_value(body).map_err(|_| Problem::invalid())
}

async fn checked(app: &Application, actor: &Actor, name: &str, args: &Value) -> Result<Checked> {
    if !writes(name) {
        return Err(Problem::denied());
    }
    let mut tx = begin(app, actor).await?;
    sleep::lock(&mut tx, actor.id()).await?;
    let mut before = json!({});
    let deleting = name == "delete_wellness_sleep";
    let record = if name == "log_wellness_sleep" {
        let zone = entries::zone(&mut tx, app, actor).await?;
        merge(args, &before, true)?.record(zone, 0, 1)?
    } else {
        let id = args["id"].as_i64().ok_or_else(Problem::invalid)?;
        let revision = args["expected_revision"]
            .as_i64()
            .ok_or_else(Problem::invalid)?;
        let current = sleep::target(&mut tx, actor.id(), id, revision).await?;
        before = current.item()?;
        if deleting {
            if args.as_object().is_none_or(|fields| fields.len() != 2) {
                return Err(Problem::invalid());
            }
            current
        } else {
            current.changed(merge(args, &before, false)?)?
        }
    };
    let after = if deleting {
        json!({"id":record.id,"revision":record.revision,"deleted":true})
    } else {
        let mut item = record.item()?;
        if record.id != 0 {
            item["revision"] = before["revision"].clone();
            if item == before {
                return Err(Problem::invalid());
            }
            item["revision"] = record.revision.into();
        }
        sleep::proposed(&mut tx, actor.id(), &record).await?;
        item
    };
    let binding = json!([actor.id(), name, args, before, after]);
    let version = hex::encode(Sha256::digest(binding.to_string()));
    Ok(Checked {
        tx,
        record,
        plan: Plan {
            before,
            after,
            version,
            ..Default::default()
        },
    })
}

pub(crate) async fn prepare(
    app: &Application,
    actor: &Actor,
    name: &str,
    args: &Value,
) -> ToolResult<Plan> {
    let Checked { tx, plan, .. } = checked(app, actor, name, args).await.map_err(map_error)?;
    tx.rollback().await.map_err(|_| ToolError::Unavailable)?;
    Ok(plan)
}

pub(crate) async fn execute(
    app: &Application,
    actor: &Actor,
    name: &str,
    args: &Value,
    expected: &Plan,
    op: Uuid,
) -> ToolResult<Value> {
    let Checked {
        mut tx,
        plan,
        record,
    } = checked(app, actor, name, args).await.map_err(map_error)?;
    if plan != *expected {
        return Err(ToolError::Conflict);
    }
    agent::claim(&mut tx, actor.id(), op).await?;
    let deleted = name == "delete_wellness_sleep";
    let entry = if deleted {
        sleep::delete_in(&mut tx, actor.id(), &record)
            .await
            .map_err(map_error)?;
        plan.before
    } else {
        let key = (name == "log_wellness_sleep").then(|| Uuid::new_v4().to_string());
        let id = sleep::save(&mut tx, actor.id(), &record, key.as_deref())
            .await
            .map_err(map_error)?;
        let mut item = plan.after;
        item["id"] = id.into();
        item
    };
    actor
        .0
        .revalidate(&mut tx)
        .await
        .map_err(|_| ToolError::Denied)?;
    tx.commit().await.map_err(|_| ToolError::Unknown)?;
    Ok(
        json!({"success":true,"verified":true,"operation_id":op,"entry_id":entry["id"],
         "entries":[entry],"deleted":deleted}),
    )
}
