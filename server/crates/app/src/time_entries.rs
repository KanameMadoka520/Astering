//! Time-tracking endpoints share one module gate. Authentication
//! precedes it and the gate precedes all resource, query and body extraction.
use crate::{
    Application, Problem, Result,
    access::{Access, AccountActor, ProjectId, SharedActor, Subject, SubjectRef, TaskId, Tx},
    query::{Page, conditional},
    tasks,
};
use axum::{
    Json, Router,
    extract::{FromRequestParts, Path, RawQuery, State},
    http::{HeaderMap, StatusCode, header, request::Parts},
    response::Response,
    routing::{get, post},
};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sqlx::{PgConnection, Postgres, QueryBuilder};
use std::collections::BTreeMap;

mod edits;

fn enabled(app: &Application) -> Result<()> {
    if app.0.auth.time_tracking_enabled() {
        Ok(())
    } else {
        Err(Problem::Request(StatusCode::NOT_FOUND, 0, "Not Found"))
    }
}

struct Tracking(Option<AccountActor>);
impl FromRequestParts<Application> for Tracking {
    type Rejection = Problem;
    async fn from_request_parts(parts: &mut Parts, app: &Application) -> Result<Self> {
        let actor = SharedActor::from_request_parts(parts, app).await?;
        enabled(app)?;
        Ok(Self(match actor {
            SharedActor::Human(user) => Some(AccountActor::Human(user)),
            SharedActor::Key(key) => Some(AccountActor::Key(key)),
            SharedActor::Link(_) => None,
        }))
    }
}
impl Tracking {
    fn account(self) -> Result<AccountActor> {
        self.0.ok_or_else(Problem::denied)
    }
}

pub(crate) fn routes() -> Router<Application> {
    Router::new()
        .route("/time-entries", get(list).post(edits::create))
        .route(
            "/time-entries/{id}",
            get(read)
                .put(edits::update)
                .patch(edits::patch)
                .delete(edits::remove),
        )
        .route("/time-entries/timer/stop", post(edits::stop))
        .route("/tasks/{task}/time-entries", get(by_task))
        .route("/projects/{project}/time-entries", get(by_project))
}

const MISSING: Problem = Problem::Request(
    StatusCode::NOT_FOUND,
    18001,
    "This time entry does not exist.",
);
const FIELDS:&str="id,user_id,COALESCE(task_id,0) task_id,COALESCE(project_id,0) project_id,
    start_time AT TIME ZONE 'UTC' start_time,end_time AT TIME ZONE 'UTC' end_time,COALESCE(comment,'') AS comment,
    created AT TIME ZONE 'UTC' created, updated AT TIME ZONE 'UTC' updated";

#[derive(Serialize, sqlx::FromRow)]
struct Entry {
    id: i64,
    user_id: i64,
    task_id: i64,
    project_id: i64,
    start_time: DateTime<Utc>,
    end_time: Option<DateTime<Utc>>,
    comment: String,
    created: DateTime<Utc>,
    updated: DateTime<Utc>,
}
impl Entry {
    fn value(&self) -> Result<Value> {
        serde_json::to_value(self).map_err(|_| Problem::invalid())
    }

    fn projection(&self, app: &Application, level: i64) -> Result<Json<Value>> {
        let mut value = self.value()?;
        value["max_permission"] = level.into();
        Ok(app.envelope("TimeEntryReadBody", value))
    }

    fn check(&self, app: &Application, headers: &HeaderMap, level: i64) -> Result<()> {
        if (headers.contains_key(header::IF_MATCH) || headers.contains_key(header::IF_NONE_MATCH))
            && !conditional(headers, self.projection(app, level)?)?
                .status()
                .is_success()
        {
            return Err(CHANGED);
        }
        Ok(())
    }
}
const CHANGED: Problem = Problem::Request(
    StatusCode::PRECONDITION_FAILED,
    0,
    "Time entry changed. Reload the current entry.",
);
async fn one(db: &mut PgConnection, id: i64, lock: bool) -> Result<Entry> {
    const SELECT_ONE: &str =
        const_str::concat!("SELECT ", FIELDS, " FROM time_entries WHERE id=$1");
    sqlx::query_as(if lock {
        const_str::concat!(SELECT_ONE, " FOR UPDATE")
    } else {
        SELECT_ONE
    })
    .bind(id)
    .fetch_optional(db)
    .await?
    .ok_or(MISSING)
}

async fn read(
    State(app): State<Application>,
    tracking: Tracking,
    Path(id): Path<i64>,
    headers: HeaderMap,
) -> Result<Response> {
    let actor = tracking.account()?;
    let (mut tx, access) = app.snapshot(&actor).await?;
    let entry = one(&mut tx, id, false).await?;
    let p = if entry.task_id > 0 {
        tasks::project_id(&mut tx, TaskId(entry.task_id)).await?
    } else {
        ProjectId(entry.project_id)
    };
    let level = access.permission(p)?;
    tx.commit().await?;
    enabled(&app)?;
    conditional(&headers, entry.projection(&app, level)?)
}

enum Scope {
    All,
    Project(i64),
    Task(i64),
}
async fn list(
    State(app): State<Application>,
    actor: Tracking,
    RawQuery(q): RawQuery,
) -> Result<Json<Value>> {
    listing(app, actor, Scope::All, q).await
}
async fn by_task(
    State(app): State<Application>,
    actor: Tracking,
    Path(id): Path<i64>,
    RawQuery(q): RawQuery,
) -> Result<Json<Value>> {
    listing(app, actor, Scope::Task(id), q).await
}
async fn by_project(
    State(app): State<Application>,
    actor: Tracking,
    Path(id): Path<i64>,
    RawQuery(q): RawQuery,
) -> Result<Json<Value>> {
    listing(app, actor, Scope::Project(id), q).await
}

async fn listing(
    app: Application,
    tracking: Tracking,
    scope: Scope,
    q: Option<String>,
) -> Result<Json<Value>> {
    let page = Page::parse(q.as_deref(), app.0.page_max)?;
    let Some(actor) = tracking.0 else {
        return Ok(page.response(&app, "PaginatedTimeEntry", vec![], 0));
    };
    let (mut tx, access) = app.snapshot(&actor).await?;
    let projects = access.ids();
    let filter = if matches!(scope, Scope::All) {
        page.get("filter")
    } else {
        ""
    };
    let zone = match page.get("filter_timezone") {
        "" => app.0.timezone.as_str(),
        requested => requested,
    };
    if !filter.is_empty()
        && !matches!(zone, "UTC" | "GMT")
        && !sqlx::query_scalar::<_, bool>(
            "SELECT EXISTS(SELECT FROM pg_timezone_names WHERE name=$1)",
        )
        .bind(zone)
        .fetch_one(&mut *tx)
        .await?
    {
        return Err(Problem::invalid());
    }
    // A task always follows its current project. A stale standalone id can
    // never expose a moved or deleted task. Count and page use one snapshot.
    let query = |select: &str| -> Result<QueryBuilder<Postgres>> {
        let mut sql = QueryBuilder::new(select.to_owned());
        sql.push(" FROM (SELECT e.*, CASE WHEN coalesce(e.task_id,0)<>0 THEN t.project_id ELSE e.project_id END AS container_id
            FROM time_entries e LEFT JOIN tasks t ON e.task_id=t.id AND t.deleted_at IS NULL) entry WHERE entry.container_id=ANY(")
            .push_bind(projects.clone()).push(")");
        match scope {
            Scope::Task(id) => {
                sql.push(" AND entry.task_id>0 AND entry.task_id=")
                    .push_bind(id);
            }
            Scope::Project(id) => {
                sql.push(" AND entry.container_id=").push_bind(id);
            }
            Scope::All => {}
        }
        let search = page.get("q");
        if !search.is_empty() {
            sql.push(" AND position(lower(")
                .push_bind(search.to_owned())
                .push(") in lower(entry.comment))>0");
        }
        tasks::filter::add_time_entry(&mut sql, filter, zone)?;
        Ok(sql)
    };
    let total = query("SELECT count(*)")?
        .build_query_scalar::<i64>()
        .fetch_one(&mut *tx)
        .await?;
    let rows = query(const_str::concat!("SELECT ", FIELDS))?
        .push(" ORDER BY start_time,id LIMIT ")
        .push_bind(page.size)
        .push(" OFFSET ")
        .push_bind(page.offset)
        .build_query_as::<Entry>()
        .fetch_all(&mut *tx)
        .await?;
    let items = rows.iter().map(Entry::value).collect::<Result<Vec<_>>>()?;
    tx.commit().await?;
    enabled(&app)?;
    Ok(page.response(&app, "PaginatedTimeEntry", items, total))
}

pub(crate) async fn expand(
    app: &Application,
    db: &mut PgConnection,
    actor: &dyn Subject,
    page: &Page,
    items: &mut BTreeMap<i64, Value>,
) -> Result<()> {
    if items.is_empty()
        || !page.has("expand", "time_entries_count")
        || !app.0.auth.time_tracking_enabled()
    {
        return Ok(());
    }
    match actor.subject() {
        SubjectRef::Link(_) | SubjectRef::Calendar(_) => return Ok(()),
        SubjectRef::Key(key) if !key.allows("time_entries", "read_all") => {
            return Err(Problem::denied());
        }
        _ => {}
    }
    let counts = sqlx::query_as::<_, (i64, i64)>(
        "SELECT task_id,count(*) FROM time_entries WHERE task_id=ANY($1) GROUP BY task_id",
    )
    .bind(items.keys().copied().collect::<Vec<_>>())
    .fetch_all(db)
    .await?;
    if app.0.auth.time_tracking_enabled() {
        for item in items.values_mut() {
            item["time_entries_count"] = 0.into()
        }
        for (id, count) in counts {
            if let Some(item) = items.get_mut(&id) {
                item["time_entries_count"] = count.into()
            }
        }
    }
    Ok(())
}
