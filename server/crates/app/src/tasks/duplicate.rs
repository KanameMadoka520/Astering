//! Duplicate a task, preserving the original's lineage but none of its
//! completion events, private favorites, comments or check-in history.
use super::*;
use crate::access::TaskEvent;
use axum::http::{HeaderMap, StatusCode};
use uuid::Uuid;

fn fields(source: &Value) -> Result<mutations::NewTask> {
    let mut body = json!({});
    for key in [
        "title",
        "priority",
        "hex_color",
        "percent_done",
        "repeat_after",
        "repeat_mode",
        "due_date",
        "start_date",
        "end_date",
        "all_day",
        "all_day_start",
        "all_day_end",
        "reminders",
    ] {
        if let Some(value) = source.get(key).filter(|v| !v.is_null()) {
            body[key] = value.clone();
        }
    }
    serde_json::from_value(body).map_err(|_| Problem::invalid())
}

pub(super) async fn copy(
    State(app): State<Application>,
    actor: SharedActor,
    Path(source): Path<TaskId>,
    headers: HeaderMap,
) -> Result<(StatusCode, Json<Value>)> {
    let files = crate::drive::Replicas::stage(&app, &actor, source).await?;
    let (mut tx, project) =
        mutations::begin_task(&app, &actor, source, Some(files.project)).await?;
    let original = one(&mut tx, &actor, source).await?;
    if let Some(expected) = headers.get("x-astering-task-updated")
        && expected.to_str().ok() != original["updated"].as_str()
    {
        return Err(Problem::conflict());
    }
    let draft = fields(&original)?;
    let created = mutations::create_in(&mut tx, &actor, project, draft, Uuid::new_v4()).await?;
    let id = TaskId(created["id"].as_i64().ok_or_else(Problem::conflict)?);
    let members = original["assignees"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|member| member["id"].as_i64())
        .collect::<Vec<_>>();
    let assignments = if !members.is_empty() {
        assign(&mut tx, project, id, &actor, &members, false).await?
    } else {
        Vec::new()
    };
    sqlx::query(
        "INSERT INTO task_routines(task_id,enabled,paused,timezone,period,reset_hour,reset_minute,
        week_start,month_day,target,unit,revision,created,updated)
        SELECT $2,enabled,paused,timezone,period,reset_hour,reset_minute,
        week_start,month_day,target,unit,1,now(),now() FROM task_routines WHERE task_id=$1",
    )
    .bind(source)
    .bind(id)
    .execute(&mut *tx)
    .await?;
    sqlx::query(
        "INSERT INTO label_tasks(task_id,label_id,created)
        SELECT $2,label_id,now() FROM label_tasks WHERE task_id=$1",
    )
    .bind(source)
    .bind(id)
    .execute(&mut *tx)
    .await?;
    let body = original["description"].as_str().unwrap_or_default();
    let cover = original["cover_image_attachment_id"]
        .as_i64()
        .unwrap_or_default();
    files.attach(&app, &mut tx, &actor, id, body, cover).await?;
    if !body.is_empty() {
        crate::notifications::events::described(&mut tx, &actor, project, id, body, true).await?;
    }
    sqlx::query(
        "INSERT INTO task_relations(task_id,other_task_id,relation_kind,created_by_id,created)
        VALUES($1,$2,'copiedfrom',$3,now()), ($2,$1,'copiedto',$3,now())",
    )
    .bind(id)
    .bind(source)
    .bind(actor.id())
    .execute(&mut *tx)
    .await?;
    crate::filters::sync_tasks(&mut tx, &app, &[id.0], &[project.0]).await?;
    let mut item = one(&mut tx, &actor, id).await?;
    item["positions"] = created["positions"].clone();
    files.commit(tx).await?;
    app.audit(&actor, TaskEvent::Created(id.0));
    for event in assignments {
        app.audit(&actor, event);
    }
    for attachment in item["attachments"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|row| row["id"].as_i64())
    {
        app.audit(
            &actor,
            TaskEvent::Attached {
                task: id.0,
                attachment,
            },
        );
    }
    app.audit(
        &actor,
        TaskEvent::Related {
            task: id.0,
            other: source.0,
            kind: "copiedfrom",
        },
    );
    Ok((
        StatusCode::CREATED,
        app.envelope("TaskDuplicate", json!({"duplicated_task":item})),
    ))
}
