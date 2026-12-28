//! Domain bridge for Arona snapshots. No external URL, account selector,
//! permission flag or request ID ever comes from a model.
use super::*;
use astering_conversations::Plan;
use astering_identity::Principal;
use uuid::Uuid;

pub(crate) fn writes(name: &str) -> bool {
    matches!(name, "save_project_version" | "restore_project_version")
}
pub(crate) fn reads(name: &str) -> bool {
    matches!(
        name,
        "list_project_versions"
            | "get_project_version"
            | "list_project_version_entities"
            | "get_project_version_entity"
            | "get_project_version_preview"
    )
}
fn principal(actor: &Principal) -> SharedActor {
    SharedActor::Human(crate::Actor(actor.clone()))
}
fn id(args: &Value, key: &str) -> Result<i64> {
    args[key]
        .as_i64()
        .filter(|n| (1..=9_007_199_254_740_991).contains(n))
        .ok_or(INVALID)
}
fn text<'a>(args: &'a Value, key: &str) -> Result<&'a str> {
    args[key]
        .as_str()
        .filter(|s| !s.trim().is_empty())
        .ok_or(INVALID)
}
fn digest(data: &Value) -> String {
    snapshot::digest(data.to_string().as_bytes())
}

pub(crate) async fn inspect(
    app: &Application,
    actor: &Principal,
    tool: &str,
    args: &Value,
) -> Result<Value> {
    let p = id(args, "project_id")?;
    let page = args["page"].as_u64().unwrap_or(1);
    let per_page = args["per_page"].as_u64().unwrap_or(12);
    let mut query = format!("page={page}&per_page={per_page}");
    let kind = args["kind"].as_str().unwrap_or_default();
    if args.get("kind").is_some() {
        if !codec::KINDS.contains(&kind) {
            return Err(INVALID);
        }
        query.push_str("&kind=");
        query.push_str(kind);
    }
    let actor = principal(actor);
    let state = State(app.clone());
    let query = RawQuery(Some(query));
    let version = || id(args, "version_id");
    let Json(mut response) = match tool {
        "list_project_versions" => list(state, actor, VersionPath(p), query).await?,
        "get_project_version" => read(state, actor, VersionPath((p, version()?))).await?,
        "list_project_version_entities" => {
            entities(state, actor, VersionPath((p, version()?)), query).await?
        }
        "get_project_version_preview" => {
            preview::get_preview(state, actor, VersionPath((p, version()?)), query).await?
        }
        "get_project_version_entity" => {
            let entity_id = text(args, "entity_id")?;
            if !entity_id
                .bytes()
                .all(|c| c.is_ascii_alphanumeric() || b"_:.=-".contains(&c))
            {
                return Err(INVALID);
            }
            entity(
                state,
                actor,
                VersionPath((p, version()?, kind.to_owned(), entity_id.to_owned())),
            )
            .await?
        }
        _ => return Err(INVALID),
    };
    if let Some(object) = response.as_object_mut() {
        object.remove("$schema");
    }
    Ok(response)
}

async fn facts(
    db: &mut PgConnection,
    p: i64,
    permission: i64,
    review: Option<&preview::Review>,
) -> Result<Value> {
    let title = sqlx::query_scalar::<_, String>("SELECT title FROM projects WHERE id=$1")
        .bind(p)
        .fetch_one(db)
        .await?;
    let mut before = json!({"project_id":p,"title":title,"max_permission":permission});
    if let Some(r) = review {
        before["version_id"] = r.source["id"].clone();
        before["target_sequence"] = r.source["sequence"].clone();
        before["version_name"] = r.source["name"].clone();
        before["current_hash"] = json!(r.current.hash);
        before["plan_hash"] = json!(r.hash);
        before["summary"] = r.summary.clone();
        before["preserved"] = r.preserved.clone();
    }
    Ok(json!([before]))
}

pub(super) async fn validate(
    db: &mut PgConnection,
    p: i64,
    permission: i64,
    review: Option<&preview::Review>,
    expected: &Value,
) -> Result<()> {
    if &facts(db, p, permission, review).await? != expected {
        return Err(Problem::conflict());
    }
    Ok(())
}

pub(crate) async fn prepare(
    app: &Application,
    user: &Principal,
    tool: &str,
    args: &Value,
) -> Result<Plan> {
    let p = id(args, "project_id")?;
    let actor = principal(user);
    let restore = tool == "restore_project_version";
    let _slot = slot().await?;
    let (mut tx, archived, permission) = begin(app, &actor, p, if restore { 2 } else { 1 }).await?;
    let review = if restore {
        let v = id(args, "version_id")?;
        let r = preview::review(app, &mut tx, p, v, actor.id(), archived, false).await?;
        if !r.conflicts.is_empty()
            || r.hash != text(args, "plan_hash")?
            || r.current.hash != text(args, "expected_current_hash")?
        {
            return Err(Problem::conflict());
        }
        Some(r)
    } else {
        text(args, "name")?;
        None
    };
    let before = facts(&mut tx, p, permission, review.as_ref()).await?;
    tx.rollback().await?;
    Ok(Plan {
        project_ids: vec![p],
        units: 1,
        version: digest(&before),
        before,
        after: args.clone(),
    })
}

pub(crate) async fn commit(
    app: &Application,
    user: &Principal,
    tool: &str,
    args: Value,
    approved: &Plan,
    op: Uuid,
) -> Result<Value> {
    let p = id(&args, "project_id")?;
    if op.is_nil()
        || approved.project_ids != [p]
        || approved.units != 1
        || approved.after != args
        || approved.version != digest(&approved.before)
    {
        return Err(Problem::conflict());
    }
    let actor = principal(user);
    let request_id = op.to_string();
    let mut result = match tool {
        "save_project_version" => {
            let input = Create {
                name: text(&args, "name")?.to_owned(),
                request_id,
                _schema: None,
            };
            let Json(saved) =
                save_checkpoint(app.clone(), actor, p, input, Some(&approved.before)).await?;
            if saved["project_id"] != p || id(&saved, "id").is_err() {
                return Err(CORRUPT);
            }
            saved
        }
        "restore_project_version" => {
            let v = id(&args, "version_id")?;
            // Project and version are already checked separately. Pass only
            // the reviewed restore fields and the server's own operation ID.
            let input = serde_json::from_value(json!({
                "expected_current_hash":text(&args,"expected_current_hash")?,
                "plan_hash":text(&args,"plan_hash")?,
                "request_id":request_id
            }))
            .map_err(|_| INVALID)?;
            let Json(restored) =
                restore::apply_approved(app.clone(), actor, p, v, input, Some(&approved.before))
                    .await?;
            if restored["verified"] != true
                || restored["project_id"] != p
                || restored["restored_from_version_id"] != v
                || restored["version"]["project_id"] != p
                || id(&restored["version"], "id").is_err()
                || id(&restored, "before_version_id").is_err()
            {
                return Err(CORRUPT);
            }
            restored
        }
        _ => return Err(INVALID),
    };
    if let Some(object) = result.as_object_mut() {
        object.remove("$schema");
        object.remove("id_map");
    }
    result["verified"] = true.into();
    Ok(result)
}
