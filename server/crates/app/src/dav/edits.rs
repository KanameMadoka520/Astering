//! All changes, including placeholders and alarms, share the same transaction
//! and notification hooks as native task edits. Never look up a foreign UID
//! without first restricting the query to the viewer's project scope.
use super::{parse::Edit, *};
use crate::access::TaskEvent;
use crate::{
    mutations::{self, Op},
    tasks::{labels, lifecycle, relations},
};
use chrono::Datelike;
use serde_json::{Value, json};
use std::collections::BTreeSet;

fn validate(uid: &str) -> Result<()> {
    if uid.is_empty() || uid.chars().count() > 250 || uid.contains(char::is_control) {
        return Err(invalid());
    }
    Ok(())
}

#[derive(Default, sqlx::FromRow)]
struct Prior {
    body: Option<String>,
    repeat_mode: i32,
    repeat_after: Option<i64>,
    civil: String,
    due_date: Option<NaiveDateTime>,
    start_date: Option<NaiveDateTime>,
}

// BYMONTHDAY is not stored separately. Check the merged input before a
// completion can advance January 31 to the last day of February.
fn validate_month(edit: &Edit, prior: &Prior, site: chrono_tz::Tz) -> Result<()> {
    let Some(day) = edit.month_day else {
        return Ok(());
    };
    let civil = edit
        .fields
        .get("all_day_start")
        .and_then(Value::as_str)
        .unwrap_or(&prior.civil);
    let instant = |key: &str, original| match edit.fields.get(key) {
        None => Ok(original),
        Some(value) => serde_json::from_value::<Option<DateTime<Utc>>>(value.clone())
            .map(|t| t.map(|t| t.naive_utc()))
            .map_err(|_| invalid()),
    };
    let due = instant("due_date", prior.due_date)?;
    let start = instant("start_date", prior.start_date)?;
    if day == calendar::monthly_day(civil, due, start)? {
        return Ok(());
    }
    // .81 rendered timed RRULEs from the deadline in the service zone,
    // including day 01 of its year-one sentinel when only DTSTART was set.
    // Tolerate an unchanged echo, never use that day to reschedule a task.
    let active = |t: Option<NaiveDateTime>| t.map(|t| t.and_utc()).filter(|t| t.timestamp() > 0);
    if prior.repeat_mode == 1
        && prior.civil.is_empty()
        && civil.is_empty()
        && active(due) == active(prior.due_date)
        && active(start) == active(prior.start_date)
        && (active(due).is_none() || edit.fields.contains_key("due_date"))
        && (active(start).is_none() || edit.fields.contains_key("start_date"))
        && day == active(due).map_or(1, |d| d.with_timezone(&site).day())
    {
        return Ok(());
    }
    Err(Problem::unsupported())
}

pub(super) async fn store(
    app: &Application,
    actor: &CalendarUser,
    p: ProjectId,
    uid: String,
    headers: &HeaderMap,
    body: Option<&[u8]>,
) -> Result<Response> {
    validate(&uid)?;
    let site = app.0.timezone.parse().unwrap_or(chrono_tz::UTC);
    let parsed = body.map(|b| parse::edit(b, &uid, site)).transpose()?;
    let mut tx = app.write(actor, p).await?;
    let current: Vec<(TaskId, NaiveDateTime)> = sqlx::query_as(
        "SELECT id,updated FROM tasks
       WHERE project_id=$1 AND uid=$2 AND deleted_at IS NULL ORDER BY id LIMIT 2 FOR UPDATE",
    )
    .bind(p)
    .bind(&uid)
    .fetch_all(&mut *tx)
    .await?;
    if current.len() > 1 {
        return Err(Problem::conflict());
    }
    let old = current.first().map(|(id, t)| agenda::tag(id.0, *t));
    condition(headers, old.as_deref(), false)?;
    let Some(mut edit) = parsed else {
        let (id, _) = current.first().ok_or_else(missing)?;
        lifecycle::remove_in(&mut tx, actor, p, *id).await?;
        tx.commit().await?;
        app.audit(actor, TaskEvent::Deleted(id.0));
        return Ok(StatusCode::NO_CONTENT.into_response());
    };
    let id = if let Some((id, _)) = current.first() {
        prepare(&mut tx, actor, p, *id, &mut edit, site).await?;
        let ops = edit
            .fields
            .into_iter()
            .map(|(key, value)| Op {
                op: "replace".into(),
                path: format!("/{key}"),
                value,
            })
            .collect::<Vec<_>>();
        if !ops.is_empty() {
            mutations::apply_batch_patch(app, &mut tx, actor, *id, p, ops).await?;
        }
        *id
    } else {
        // A placeholder with this identifier in a different visible project
        // does not authorize creation through a mismatched project URL.
        let visible = Access::load(&mut tx, actor).await?.ids();
        if sqlx::query_scalar::<_,bool>("SELECT exists(SELECT FROM tasks WHERE uid=$1 AND deleted_at IS NULL AND project_id=ANY($2))").bind(&uid).bind(visible).fetch_one(&mut *tx).await?{
            return Err(missing())
        }
        validate_month(&edit, &Prior::default(), site)?;
        prepare_html(&mut tx, actor, &mut edit, None).await?;
        create(&mut tx, actor, p, &uid, json!(edit.fields)).await?
    };
    if let Some(selected) = edit.labels {
        apply_labels(&mut tx, actor, id, selected).await?;
    }
    let events = apply_edges(&mut tx, actor, p, id, edit.edges).await?;
    let mut placed = vec![id.0];
    placed.extend(events.iter().filter_map(|event| match event {
        TaskEvent::Created(task) => Some(*task),
        _ => None,
    }));
    crate::filters::sync_tasks(&mut tx, app, &placed, &[p.0]).await?;
    // Compare with the locked, pre-edit stamp. A PUT can otherwise return
    // the same validator on clocks with coarse ticks.
    let updated: NaiveDateTime = sqlx::query_scalar(
        "UPDATE tasks SET updated=greatest(clock_timestamp()::timestamp, $3::timestamp + interval '1 microsecond')
        WHERE id=$1 AND project_id=$2 AND deleted_at IS NULL RETURNING updated",
    )
    .bind(id)
    .bind(p)
    .bind(current.first().map(|(_, stamp)| *stamp))
    .fetch_one(&mut *tx)
    .await?;
    sqlx::query("UPDATE projects SET updated=$2 WHERE id=$1")
        .bind(p)
        .bind(updated)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    app.audit(
        actor,
        if current.is_empty() {
            TaskEvent::Created(id.0)
        } else {
            TaskEvent::Updated(id.0)
        },
    );
    for event in events {
        app.audit(actor, event);
    }
    Ok((
        StatusCode::CREATED,
        [(header::ETAG, agenda::tag(id.0, updated))],
    )
        .into_response())
}

async fn create(
    db: &mut PgConnection,
    actor: &CalendarUser,
    p: ProjectId,
    uid: &str,
    value: Value,
) -> Result<TaskId> {
    let task = serde_json::from_value(value).map_err(|_| invalid())?;
    let item = mutations::create_in(db, actor, p, task, uid).await?;
    Ok(TaskId(item["id"].as_i64().ok_or_else(invalid)?))
}
async fn prepare_html(
    db: &mut PgConnection,
    actor: &CalendarUser,
    edit: &mut Edit,
    before: Option<String>,
) -> Result<()> {
    let Some(Value::String(raw)) = edit.fields.remove("description") else {
        return Ok(());
    };
    // A client may reformat Markdown even when only editing the title.
    // Avoid replacing richer editor HTML on those calendar round trips.
    let can_resolve = actor.allows_mentions();
    let pending = crate::markup::convert(move || {
        if let Some(article) = before
            && !astering_richtext::changed::changed(&article, &raw).map_err(|_| invalid())?
        {
            return Ok(None);
        }
        let mut names = BTreeSet::new();
        if can_resolve {
            astering_richtext::collect_names(&raw, &mut names).map_err(|_| invalid())?;
        }
        Ok(Some((raw, names)))
    })
    .await?;
    if let Some((raw, names)) = pending {
        let names = crate::markup::names(db, actor.id(), names).await?;
        let html = crate::markup::convert(move || {
            astering_richtext::changed::render(&raw, &names).map_err(|_| invalid())
        })
        .await?;
        edit.fields.insert("description", json!(html));
    }
    Ok(())
}
async fn prepare(
    db: &mut PgConnection,
    actor: &CalendarUser,
    p: ProjectId,
    id: TaskId,
    edit: &mut Edit,
    site: chrono_tz::Tz,
) -> Result<()> {
    let prior: Prior = sqlx::query_as(
        "SELECT CASE WHEN $3 THEN description END AS body, repeat_mode, repeat_after,
                CASE WHEN all_day THEN all_day_start ELSE '' END AS civil, due_date, start_date
           FROM tasks WHERE id=$1 AND project_id=$2 AND deleted_at IS NULL",
    )
    .bind(id)
    .bind(p)
    .bind(edit.fields.contains_key("description"))
    .fetch_one(&mut *db)
    .await?;
    validate_month(edit, &prior, site)?;
    prepare_html(db, actor, edit, prior.body).await?;
    // The exported INTERVAL cannot encode .81's repeat-from-completion mode.
    if prior.repeat_mode == 2 && edit.fields.get("repeat_after") == Some(&json!(prior.repeat_after))
    {
        edit.fields.remove("repeat_mode");
    }
    if let Some(Value::Array(reminders)) = edit.fields.get_mut("reminders") {
        let offsets:Vec<i64>=sqlx::query_scalar("SELECT coalesce(relative_period,0) FROM task_reminders WHERE task_id=$1 AND relative_to='routine_period_end'")
          .bind(id).fetch_all(db).await?;
        reminders.extend(
            offsets
                .iter()
                .map(|n| json!({"relative_to":"routine_period_end","relative_period":n})),
        );
    }
    Ok(())
}

async fn apply_labels(
    db: &mut PgConnection,
    actor: &CalendarUser,
    id: TaskId,
    mut names: BTreeSet<String>,
) -> Result<()> {
    let previous:Vec<(i64,String)>=sqlx::query_as("SELECT l.id,l.title FROM labels l JOIN label_tasks t ON l.id=t.label_id WHERE t.task_id=$1 ORDER BY l.id FOR SHARE OF l")
        .bind(id).fetch_all(&mut *db).await?;
    for (key, name) in previous {
        if !names.remove(&name) {
            labels::detach_in(db, id, key).await?;
        }
    }
    if names.is_empty() {
        return Ok(());
    }
    let acl = Access::load(db, actor).await?;
    let known:BTreeMap<String,i64>=sqlx::query_as("SELECT l.title,min(l.id) FROM labels l LEFT JOIN users u ON u.id=l.created_by_id WHERE l.title=ANY($1)
        AND (l.created_by_id=$2 OR u.bot_owner_id=$2 OR EXISTS(SELECT FROM label_tasks lt JOIN tasks t ON t.id=lt.task_id WHERE lt.label_id=l.id
        AND t.project_id=ANY($3) AND t.deleted_at IS NULL)) GROUP BY l.title")
        .bind(names.iter().collect::<Vec<_>>()).bind(actor.id()).bind(acl.ids()).fetch_all(&mut *db).await?
        .into_iter().collect();
    for title in names {
        let label = if let Some(label) = known.get(&title) {
            *label
        } else {
            labels::new_in(db, actor, &json!({"title":title})).await?["id"]
                .as_i64()
                .ok_or_else(invalid)?
        };
        labels::attach_in(db, actor, id, label).await?;
    }
    Ok(())
}

async fn apply_edges(
    db: &mut PgConnection,
    actor: &CalendarUser,
    p: ProjectId,
    id: TaskId,
    requested: BTreeSet<(&'static str, String)>,
) -> Result<Vec<TaskEvent>> {
    let mut events = Vec::new();
    let acl = Access::load(db, actor).await?;
    let candidates = requested.iter().map(|(_, key)| key).collect::<Vec<_>>();
    for uid in &candidates {
        validate(uid)?
    }
    let rows:Vec<(TaskId,ProjectId,String,Option<String>)>=sqlx::query_as("SELECT t.id,t.project_id,t.uid,r.relation_kind
        FROM tasks t LEFT JOIN task_relations r ON r.other_task_id=t.id AND r.task_id=$1 AND r.relation_kind IN ('parenttask','subtask')
        WHERE (r.id IS NOT NULL OR t.uid=ANY($2)) AND t.project_id=ANY($3) AND t.deleted_at IS NULL AND t.uid<>''
        ORDER BY t.id LIMIT 2049 FOR UPDATE OF t NOWAIT")
        .bind(id).bind(&candidates).bind(acl.ids()).fetch_all(&mut *db).await?;
    if rows.len() > 2048 {
        return Err(limit());
    }
    let projects = rows.iter().map(|r| r.1.0).collect::<Vec<_>>();
    if !projects.is_empty() {
        // We already hold the edited project. Never wait on a remote lock
        // while holding it. Recheck all remote grants after the gate.
        sqlx::query("SELECT id FROM projects WHERE id IN (SELECT ancestor_id FROM project_ancestors WHERE project_id=ANY($1)) ORDER BY id FOR SHARE NOWAIT")
            .bind(&projects).execute(&mut *db).await?;
        let acl = Access::load(db, actor).await?;
        for project in projects {
            acl.permission(ProjectId(project))?;
        }
    }
    let mut targets = BTreeMap::new();
    let mut retained = BTreeSet::new();
    let explicit_children = requested.iter().any(|(kind, _)| *kind == "subtask");
    for (other, _, uid, edge) in rows {
        if other == id
            || targets
                .insert(uid.clone(), other)
                .is_some_and(|prior| prior != other)
        {
            return Err(Problem::conflict());
        }
        if let Some(kind) = edge {
            if requested.contains(&(kind.as_str(), uid.clone())) {
                retained.insert((kind, uid));
            } else if kind == "parenttask" || explicit_children {
                relations::remove_in(db, id, other, &kind).await?;
                events.push(relations::change(id, other, &kind, false)?);
            }
        }
    }
    let mut pending = 0;
    for (kind, uid) in requested {
        if retained.contains(&(kind.to_owned(), uid.clone())) {
            continue;
        }
        let other = if let Some(other) = targets.get(&uid) {
            *other
        } else {
            // Match .81's out-of-order sync. Missing and unauthorized UIDs
            // both produce a placeholder solely in the caller's own scope.
            if pending == 50 {
                continue;
            }
            pending += 1;
            let other = create(
                db,
                actor,
                p,
                &uid,
                json!({"title":format!("DUMMY-UID-{uid}")}),
            )
            .await?;
            events.push(TaskEvent::Created(other.0));
            targets.insert(uid, other);
            other
        };
        relations::create_in(db, actor, id, other, kind).await?;
        events.push(relations::change(id, other, kind, true)?);
    }
    Ok(events)
}
