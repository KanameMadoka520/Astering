use super::*;
use crate::object::NamedJson;

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Input {
    expected_current_hash: String,
    plan_hash: String,
    request_id: String,
    // Response metadata is not part of the idempotency receipt.
    #[serde(rename = "$schema", skip_serializing)]
    _schema: Option<serde::de::IgnoredAny>,
}

async fn replay(
    db: &mut PgConnection,
    p: i64,
    v: i64,
    actor: i64,
    key: &str,
    digest: &str,
) -> Result<Option<Value>> {
    let old: Option<(i64, Option<String>)> = sqlx::query_as(
        "SELECT restored_from_version_id,restore_receipt FROM project_versions
        WHERE project_id=$1 AND created_by_id=$2 AND kind='restored' AND request_id=$3",
    )
    .bind(p)
    .bind(actor)
    .bind(key)
    .fetch_optional(db)
    .await?;
    let Some((source, body)) = old else {
        return Ok(None);
    };
    let mut receipt: Value = serde_json::from_str(&body.ok_or(REPLAY)?).map_err(|_| CORRUPT)?;
    if source != v
        || receipt["input_hash"] != digest
        || receipt["result"]["project_id"] != p
        || receipt["result"]["restored_from_version_id"] != v
        || receipt["result"]["verified"] != true
    {
        return Err(REPLAY);
    }
    Ok(Some(receipt["result"].take()))
}

fn name(source: &Value, label: &str) -> Result<String> {
    Ok(format!(
        "{label} · #{} · {}",
        source["sequence"].as_i64().ok_or(CORRUPT)?,
        source["name"].as_str().ok_or(CORRUPT)?
    )
    .chars()
    .take(160)
    .collect())
}

/// All writes, including the safety copy and idempotency receipt, are in the
/// same PostgreSQL transaction. No event or filesystem mutation escapes it.
pub(super) async fn restore(
    State(app): State<Application>,
    actor: SharedActor,
    VersionPath((p, v)): VersionPath<(i64, i64)>,
    NamedJson(input): NamedJson<Input>,
) -> Result<Json<Value>> {
    apply_approved(app, actor, p, v, input, None).await
}
pub(super) async fn apply_approved(
    app: Application,
    actor: SharedActor,
    p: i64,
    v: i64,
    input: Input,
    expected_review: Option<&Value>,
) -> Result<Json<Value>> {
    if !valid_request(&input.request_id)
        || input.plan_hash.len() != 64
        || input.expected_current_hash.len() != 64
    {
        return Err(INVALID);
    }
    let digest = snapshot::digest(&codec::encode(&input)?);
    let uid = actor.id();
    let _slot = slot().await?;
    let (mut tx, archived, permission) = begin(&app, &actor, p, 2).await?;
    if let Some(result) = replay(&mut tx, p, v, uid, &input.request_id, &digest).await? {
        tx.commit().await?;
        return Ok(app.envelope("ProjectVersionRestoreResult", result));
    }
    for sql in [
        "SELECT id FROM project_views WHERE project_id=$1 ORDER BY id FOR UPDATE",
        "SELECT id FROM buckets WHERE project_view_id IN (SELECT id FROM project_views WHERE project_id=$1) ORDER BY id FOR UPDATE",
        "SELECT id FROM tasks WHERE project_id=$1 ORDER BY id FOR UPDATE",
    ] {
        sqlx::query(sql).bind(p).execute(&mut *tx).await?;
    }
    let review = preview::review(&app, &mut tx, p, v, uid, archived, true).await?;
    if input.expected_current_hash != review.current.hash || input.plan_hash != review.hash {
        return Err(conflict("project_version_stale_preview"));
    }
    if let Some(err) = review.conflicts.first() {
        return Err(conflict(err.code));
    }
    if let Some(expected) = expected_review {
        agent::validate(&mut tx, p, permission, Some(&review), expected).await?;
    }
    if Access::load(&mut tx, &actor)
        .await?
        .permission(ProjectId(p))?
        < 2
    {
        return Err(Problem::denied());
    }
    let before = store::save(
        &app,
        &mut tx,
        &review.current,
        store::Label {
            name: &name(&review.source, "Before restore")?,
            kind: "before_restore",
            user: uid,
            source: v,
            request: "",
        },
    )
    .await?;
    let mapping = apply::write(&app, &mut tx, &review, uid).await?;
    let actual = snapshot::capture(&mut tx, p, None).await?;
    apply::verify(&app, &review, &actual, &mapping)?;
    let restored = store::save(
        &app,
        &mut tx,
        &actual,
        store::Label {
            name: &name(&review.source, "Restored")?,
            kind: "restored",
            user: uid,
            source: v,
            request: &input.request_id,
        },
    )
    .await?;
    let removed: Vec<_> = review
        .current
        .tasks
        .difference(&review.target.tasks)
        .collect();
    let result = json!({"project_id":p,"restored_from_version_id":v,"before_version_id":before["id"],
        "version":restored,"current_hash":actual.hash,"changed_task_ids":review.target.ids("task")?,
        "removed_task_ids":removed,"id_map":mapping,"verified":true});
    let receipt = json!({"input_hash":digest,"result":result});
    sqlx::query("UPDATE project_versions SET restore_receipt=$1 WHERE id=$2 AND project_id=$3")
        .bind(receipt.to_string())
        .bind(restored["id"].as_i64().ok_or(CORRUPT)?)
        .bind(p)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    Ok(app.envelope("ProjectVersionRestoreResult", result))
}
