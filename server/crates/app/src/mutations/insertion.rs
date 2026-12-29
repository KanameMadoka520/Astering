//! Single and bulk creation use one project gate, a contiguous index reservation,
//! one insertion, and batched view placement and task expansion.
use super::*;
use crate::{access::Access, query::Page};
use axum::{
    http::header,
    response::{IntoResponse, Response},
};
use std::collections::BTreeMap;
use uuid::Uuid;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Batch {
    #[serde(deserialize_with = "crate::object::array")]
    tasks: Vec<Value>,
    #[serde(default, rename = "$schema")]
    _schema: Option<serde::de::IgnoredAny>,
}

pub(crate) struct Issue(Option<usize>, pub(super) Problem);
impl From<Problem> for Issue {
    fn from(problem: Problem) -> Self {
        Self(None, problem)
    }
}
impl From<sqlx::Error> for Issue {
    fn from(error: sqlx::Error) -> Self {
        Self(None, error.into())
    }
}
impl IntoResponse for Issue {
    fn into_response(self) -> Response {
        match self {
            Self(Some(i), Problem::Request(status, _, message)) if status.is_client_error() => (
                StatusCode::BAD_REQUEST,
                [(header::CONTENT_TYPE, "application/problem+json")],
                Json(json!({"status":400,"code":4031,"title":"Bad Request",
                    "detail":format!("The task at index {i} is invalid: {message}")})),
            )
                .into_response(),
            Self(_, problem) => problem.into_response(),
        }
    }
}

pub(crate) async fn create_batch(
    State(app): State<Application>,
    actor: SharedActor,
    Path(p): Path<ProjectId>,
    headers: axum::http::HeaderMap,
    crate::markup::Payload(input): crate::markup::Payload<Batch>,
) -> std::result::Result<(StatusCode, Json<Value>), Issue> {
    if !(1..=100).contains(&input.tasks.len()) {
        return Err(Problem::invalid().into());
    }
    let mut tx = app.write(&actor, p).await?;
    let ticket = match creation::admit(&mut tx, &actor, p, &headers, &input.tasks, true).await? {
        creation::Admission::Create(ticket) => ticket,
        creation::Admission::Replay(tasks) => {
            tx.commit().await?;
            return Ok((StatusCode::CREATED, Json(json!({"tasks":tasks}))));
        }
    };
    let drafts = input
        .tasks
        .into_iter()
        .map(|raw| task_input::draft(raw, p))
        .collect::<Result<Vec<_>>>()?;
    let tasks = insert(&mut tx, &actor, p, drafts, None).await?;
    let ids = tasks
        .iter()
        .map(|task| task["id"].as_i64().ok_or_else(Problem::conflict))
        .collect::<Result<Vec<_>>>()?;
    filters::sync_tasks(&mut tx, &app, &ids, &[p.0]).await?;
    if let Some(ticket) = ticket {
        ticket.confirm(&mut tx, &tasks).await?;
    }
    tx.commit().await?;
    for item in &tasks {
        task_input::audit(&app, &actor, item);
    }
    Ok((StatusCode::CREATED, Json(json!({"tasks":tasks}))))
}

async fn destination(
    tx: &mut PgConnection,
    p: ProjectId,
    lanes: &[LaneView],
    t: &NewTask,
) -> Result<Option<(ViewId, BucketId)>> {
    let mut dest = t.buckets.first().map(|b| (b.project_view_id, b.id));
    if t.bucket_id != 0 {
        let bucket = BucketId(t.bucket_id);
        let view = sqlx::query_scalar::<_, ViewId>(
            "SELECT b.project_view_id FROM buckets b JOIN project_views v ON b.project_view_id=v.id
          WHERE b.id=$1 AND v.project_id=$2",
        )
        .bind(bucket)
        .bind(p)
        .fetch_optional(&mut *tx)
        .await?
        .ok_or_else(Problem::no_bucket)?;
        if dest.is_some_and(|pair| pair != (view, bucket)) {
            return Err(Problem::invalid());
        }
        dest = Some((view, bucket));
    }
    if let Some((view, _)) = dest
        && !lanes.iter().any(|lane| lane.id == view)
    {
        return Err(Problem::no_view());
    }
    Ok(dest)
}

pub(super) async fn reserve(tx: &mut PgConnection, p: ProjectId, count: i64) -> Result<i64> {
    let last=sqlx::query_scalar::<_,i64>("INSERT INTO project_task_counters(project_id,last_index)
        SELECT $1,$2::bigint+greatest(coalesce((SELECT max(index) FROM tasks WHERE project_id=$1),0),
                            coalesce((SELECT max(index) FROM task_index_aliases WHERE project_id=$1),0))
        ON CONFLICT(project_id) DO UPDATE SET last_index=greatest(project_task_counters.last_index+$2,excluded.last_index) RETURNING last_index")
        .bind(p).bind(count).fetch_one(tx).await?;
    Ok(last - count + 1)
}

pub(super) async fn insert(
    tx: &mut PgConnection,
    actor: &dyn Subject,
    p: ProjectId,
    mut items: Vec<NewTask>,
    uid: Option<String>,
) -> std::result::Result<Vec<Value>, Issue> {
    let views = lanes(tx, p).await?;
    let mut destinations = Vec::with_capacity(items.len());
    let mut limits = BTreeMap::new();
    for (i, t) in items.iter_mut().enumerate() {
        if t.buckets.len() > 1
            || !color_valid(&t.hex_color)
            || !t.percent_done.is_finite()
            || t.cover_image_attachment_id != 0
            || (uid.is_none() && t.title.is_empty())
        {
            return Err(Problem::invalid().into());
        }
        title_valid(&t.title).map_err(|e| Issue(Some(i), e))?;
        t.schedule
            .validate(t.repeat_after, t.repeat_mode)
            .map_err(|e| Issue(Some(i), e))?;
        if t.is_favorite && actor.human().is_none() {
            return Err(Problem::denied().into());
        }
        t.description = clean(std::mem::take(&mut t.description)).await?;
        let selected = destination(tx, p, &views, t).await?;
        // .81 applies creation limits only to explicitly targeted buckets.
        if let Some((v, b)) = selected {
            let (limit, used) = match limits.entry(b.0) {
                std::collections::btree_map::Entry::Vacant(slot) => {
                    slot.insert(occupancy(tx, v, b, p, TaskId(0)).await?)
                }
                std::collections::btree_map::Entry::Occupied(slot) => slot.into_mut(),
            };
            if *limit > 0 && *used >= *limit {
                return Err(Issue(
                    Some(i),
                    Problem::Request(
                        StatusCode::PRECONDITION_FAILED,
                        10004,
                        "Bucket limit exceeded.",
                    ),
                ));
            }
            *used += 1;
        }
        t.done |= views
            .iter()
            .any(|v| v.done_id.0 > 0 && selected == Some((v.id, v.done_id)));
        destinations.push(selected);
    }
    let first = reserve(tx, p, items.len() as i64).await?;
    let mut statement = sqlx::QueryBuilder::new(
        "INSERT INTO tasks(title,description,project_id,done,done_at,
         repeat_after,priority,hex_color,percent_done,index,uid,created,updated,created_by_id) ",
    );
    statement.push_values(items.iter().enumerate(), |mut row, (i, t)| {
        row.push_bind(&t.title)
            .push_bind(&t.description)
            .push_bind(p)
            .push_bind(t.done)
            .push(if t.done { "now()" } else { "NULL" })
            .push("0")
            .push_bind(t.priority)
            .push_bind(&t.hex_color)
            .push_bind(t.percent_done)
            .push_bind(first + i as i64)
            .push_bind(uid.clone().unwrap_or_else(|| Uuid::new_v4().to_string()))
            .push("now()")
            .push("now()")
            .push_bind(actor.id());
    });
    let mut rows = statement
        .push(" RETURNING index,id")
        .build_query_as::<(i64, i64)>()
        .fetch_all(&mut *tx)
        .await?;
    rows.sort_unstable_by_key(|r| r.0);
    if rows.len() != items.len() {
        return Err(Problem::conflict().into());
    }
    let ids: Vec<_> = rows.into_iter().map(|(_, id)| id).collect();
    for lane in &views {
        let targets = items
            .iter()
            .zip(&destinations)
            .map(|(t, dest)| {
                if t.done && lane.done_id.0 > 0 {
                    lane.done_id.0
                } else {
                    dest.filter(|(v, _)| *v == lane.id)
                        .map(|(_, b)| b)
                        .unwrap_or(lane.default_id)
                        .0
                }
            })
            .collect::<Vec<_>>();
        let count = sqlx::query(
            "INSERT INTO task_buckets(task_id,project_view_id,bucket_id)
            SELECT x.tid,$1,x.bid FROM unnest($2::bigint[], $3::bigint[]) AS x(tid,bid)
            JOIN buckets b ON b.id=x.bid AND b.project_view_id=$1",
        )
        .bind(lane.id)
        .bind(&ids)
        .bind(&targets)
        .execute(&mut *tx)
        .await?
        .rows_affected();
        if count != ids.len() as u64 {
            return Err(Problem::no_bucket().into());
        }
    }
    let positions = ordering::prepend(tx, p, &ids, first).await?;
    for (i, (&key, t)) in ids.iter().zip(&items).enumerate() {
        let id = TaskId(key);
        if t.schedule.supplied() || t.repeat_after != 0 || t.repeat_mode != 0 {
            t.schedule
                .save(tx, id, t.repeat_after, t.repeat_mode)
                .await
                .map_err(|err| Issue(Some(i), err))?;
        }
        if !t.assignees.is_empty() {
            tasks::assignees::assign_during_edit(tx, p, id, actor, &t.assignees, false).await?;
        }
        if t.is_favorite {
            sqlx::query("INSERT INTO favorites(entity_id,user_id,kind) VALUES($1,$2,1) ON CONFLICT DO NOTHING")
                .bind(id).bind(actor.id()).execute(&mut *tx).await?;
        }
        if actor.id() > 0 {
            crate::notifications::subscriptions::implicit(tx, id, p, &[actor.id()]).await?;
        }
        crate::notifications::events::described(tx, actor, p, id, &t.description, true).await?;
    }
    let access = Access::load(tx, actor).await?;
    let page = Page::parse(Some("expand=buckets"), 100)?;
    let mut expanded = tasks::hydrate(tx, &access, actor, &ids, None, &page).await?;
    let mut result = Vec::with_capacity(ids.len());
    for ((id, t), positions) in ids.into_iter().zip(items).zip(positions) {
        let row = expanded.remove(&id).ok_or_else(Problem::no_task)?;
        result.push(response(row, t.bucket_id, positions, uid.is_none())?);
    }
    Ok(result)
}

pub(super) fn response(
    mut row: Value,
    bucket: i64,
    positions: Vec<Value>,
    bulk: bool,
) -> Result<Value> {
    row["bucket_id"] = bucket.into();
    row["positions"] = positions.into();
    if row["assignees"].is_null() {
        row["assignees"] = json!([]);
    }
    row["related_tasks"] = Value::Null;
    if bulk {
        row.as_object_mut()
            .ok_or_else(Problem::invalid)?
            .remove("buckets");
    }
    Ok(row)
}
