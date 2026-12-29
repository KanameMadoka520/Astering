//! Whole-task replacements and explicit field masks. Lock the complete set of
//! affected projects, then tasks, then re-read the membership before writing.
use super::*;
use crate::{access::Access, query::Page};
use std::collections::{BTreeMap, BTreeSet};

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Batch {
    task_ids: Vec<i64>,
    fields: Vec<String>,
    #[serde(default)]
    values: Value,
    #[serde(default, rename = "$schema")]
    _schema: Option<serde::de::IgnoredAny>,
    #[serde(
        default,
        rename = "tasks",
        deserialize_with = "crate::object::optional_array"
    )]
    response: Option<Vec<Value>>,
}

pub(super) const COLUMNS: &[&str] = &[
    "title",
    "description",
    "priority",
    "hex_color",
    "percent_done",
    "done",
    "repeat_after",
    "repeat_mode",
    "due_date",
    "start_date",
    "end_date",
    "all_day",
    "all_day_start",
    "all_day_end",
    "reminders",
    "is_favorite",
    "cover_image_attachment_id",
    "project_id",
    "bucket_id",
    "assignees",
];

pub(super) fn fallback(column: &str) -> Value {
    match column {
        "title" | "description" | "hex_color" | "all_day_start" | "all_day_end" => json!(""),
        "done" | "is_favorite" | "all_day" => json!(false),
        "start_date" | "end_date" | "due_date" => json!("0001-01-01T00:00:00Z"),
        "assignees" | "reminders" => Value::Null,
        _ => json!(0),
    }
}

struct Changes {
    requested_project: Option<ProjectId>,
    destination: Option<ProjectId>,
    assignees: Option<Vec<i64>>,
    ops: Vec<Op>,
}
impl Changes {
    fn parse(values: &Value, fields: &[String]) -> Result<Self> {
        if !values.is_null() && !values.is_object() {
            return Err(Problem::invalid());
        }
        let mut edits = Self {
            // .81 requires access to a supplied destination even when the
            // mask omits project_id. Only the mask can request an actual move.
            requested_project: values["project_id"]
                .as_i64()
                .filter(|p| *p > 0)
                .map(ProjectId),
            destination: None,
            assignees: None,
            ops: Vec::new(),
        };
        let mut seen = BTreeSet::new();
        for field in fields {
            let key = field.as_str();
            if !seen.insert(key) {
                continue;
            }
            if !COLUMNS.contains(&key) {
                return Err(Problem::Request(
                    StatusCode::BAD_REQUEST,
                    4027,
                    "Invalid task field.",
                ));
            }
            let value = values.get(key).cloned().unwrap_or_else(|| fallback(key));
            match key {
                "project_id" => {
                    let id = value
                        .as_i64()
                        .filter(|x| *x >= 0)
                        .ok_or_else(Problem::invalid)?;
                    edits.destination = (id != 0).then_some(ProjectId(id));
                }
                "assignees" => {
                    edits.assignees = Some(task_input::assignees(&value)?);
                }
                // .81 stores memberships per view. A bare task replacement
                // has no view context and cannot act as a kanban drag.
                "bucket_id" => {
                    if value.as_i64().is_none() {
                        return Err(Problem::invalid());
                    }
                }
                _ => edits.ops.push(Op {
                    op: "replace".into(),
                    path: format!("/{key}"),
                    value,
                }),
            }
        }
        Ok(edits)
    }
}

async fn owners(
    db: &mut PgConnection,
    ids: &[i64],
    locked: bool,
) -> Result<BTreeMap<i64, ProjectId>> {
    let sql = if locked {
        "SELECT id,project_id FROM tasks WHERE deleted_at IS NULL AND id=ANY($1) ORDER BY id FOR UPDATE"
    } else {
        "SELECT id,project_id FROM tasks WHERE deleted_at IS NULL AND id=ANY($1)"
    };
    let rows = sqlx::query_as::<_, (i64, ProjectId)>(sql)
        .bind(ids)
        .fetch_all(db)
        .await?;
    if rows.len() != ids.len() {
        return Err(Problem::no_task());
    }
    Ok(rows.into_iter().collect())
}

pub(super) async fn lock(
    app: &Application,
    actor: &dyn Subject,
    ids: &[i64],
    destination: Option<ProjectId>,
) -> Result<(Tx, BTreeMap<i64, ProjectId>)> {
    lock_many(app, actor, ids, &destination.into_iter().collect()).await
}

pub(crate) async fn lock_many(
    app: &Application,
    actor: &dyn Subject,
    ids: &[i64],
    destinations: &BTreeSet<ProjectId>,
) -> Result<(Tx, BTreeMap<i64, ProjectId>)> {
    let before = owners(&mut *app.0.pool.acquire().await?, ids, false).await?;
    let projects: Vec<_> = before
        .values()
        .copied()
        .chain(destinations.iter().copied())
        .map(|p| p.0)
        .collect::<BTreeSet<_>>()
        .into_iter()
        .collect();
    let mut tx = app.write_many(actor, &projects).await?;
    if owners(&mut tx, ids, true).await? != before {
        return Err(Problem::conflict());
    }
    Ok((tx, before))
}

async fn apply(
    app: &Application,
    actor: &dyn Subject,
    ids: &[i64],
    edits: Changes,
) -> Result<Vec<Value>> {
    let mut assignments = Vec::new();
    let (mut tx, projects) = lock(app, actor, ids, edits.requested_project).await?;
    let moving = ids
        .iter()
        .copied()
        .filter(|key| {
            edits
                .destination
                .is_some_and(|target| projects[key] != target)
        })
        .collect::<Vec<_>>();
    if let Some(target) = edits.destination
        && !moving.is_empty()
    {
        transfer::move_to(&mut tx, target, &moving).await?;
    }
    if edits.assignees.is_none() && edits.ops.len() == 1 && edits.ops[0].path == "/priority" {
        let priority = edits.ops[0].value.as_i64().ok_or_else(Problem::invalid)?;
        sqlx::query("UPDATE tasks SET priority=$2,updated=statement_timestamp() WHERE id=ANY($1)")
            .bind(ids)
            .bind(priority)
            .execute(&mut *tx)
            .await?;
    } else {
        for &key in ids {
            let project = edits.destination.unwrap_or(projects[&key]);
            if let Some(list) = &edits.assignees {
                assignments.extend(
                    tasks::assignees::assign_during_edit(
                        &mut tx,
                        project,
                        TaskId(key),
                        actor,
                        list,
                        true,
                    )
                    .await?,
                );
            }
            if !edits.ops.is_empty() {
                apply_batch_patch(app, &mut tx, actor, TaskId(key), project, edits.ops.clone())
                    .await?;
            }
        }
    }
    if let Some(target) = edits.destination {
        task_input::validate_destination(&mut tx, target, ids).await?;
    }
    let affected: Vec<_> = projects
        .values()
        .copied()
        .chain(edits.destination)
        .map(|id| id.0)
        .collect::<BTreeSet<_>>()
        .into_iter()
        .collect();
    filters::sync_transferred(&mut tx, app, ids, &affected, &moving).await?;
    sqlx::query("UPDATE projects SET updated=clock_timestamp() WHERE id=ANY($1)")
        .bind(affected)
        .execute(&mut *tx)
        .await?;
    let scope = Access::load(&mut tx, actor).await?;
    let mut expanded =
        tasks::hydrate(&mut tx, &scope, actor, ids, None, &Page::parse(None, 1)?).await?;
    let result = ids
        .iter()
        .map(|id| expanded.remove(id).ok_or_else(Problem::no_task))
        .collect::<Result<Vec<_>>>()?;
    tx.commit().await?;
    for event in assignments {
        app.audit(actor, event);
    }
    for &id in ids {
        app.audit(actor, TaskEvent::Updated(id));
    }
    Ok(result)
}

pub(crate) async fn replace(
    State(app): State<Application>,
    actor: SharedActor,
    Path(id): Path<TaskId>,
    crate::markup::Payload(values): crate::markup::Payload<Value>,
) -> Result<Json<Value>> {
    let values = task_input::values(values, false)?;
    let fields = COLUMNS
        .iter()
        .map(|key| key.to_string())
        .collect::<Vec<_>>();
    let changes = Changes::parse(&values, &fields)?;
    let mut row = apply(&app, &actor, &[id.0], changes)
        .await?
        .pop()
        .ok_or_else(Problem::no_task)?;
    if row["assignees"].is_null() {
        row["assignees"] = json!([])
    }
    Ok(app.envelope("Task", row))
}

pub(crate) async fn update_batch(
    State(app): State<Application>,
    actor: SharedActor,
    crate::markup::Payload(body): crate::markup::Payload<Batch>,
) -> Result<Json<Value>> {
    if body.fields.is_empty() {
        return Err(Problem::Request(
            StatusCode::BAD_REQUEST,
            4036,
            "Need at least one field to do bulk editing.",
        ));
    }
    if body.task_ids.is_empty() {
        return Err(Problem::Request(
            StatusCode::BAD_REQUEST,
            4004,
            "Need at least one task to do bulk editing.",
        ));
    }
    let mut seen = BTreeSet::new();
    let ids: Vec<_> = body
        .task_ids
        .iter()
        .copied()
        .filter(|key| seen.insert(*key))
        .collect();
    for echo in body.response.unwrap_or_default() {
        task_input::values(echo, true)?;
    }
    let values = task_input::values(body.values, true)?;
    let changes = Changes::parse(&values, &body.fields)?;
    let tasks = apply(&app, &actor, &ids, changes).await?;
    Ok(Json(
        json!({"task_ids":body.task_ids,"fields":body.fields,"values":values,"tasks":tasks}),
    ))
}
