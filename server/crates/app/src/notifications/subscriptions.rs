//! .81 direct opt-outs override the nearest ancestor. Never discard an
//! existing task mute just because an assignee is added again.
use super::*;
use crate::access::{ProjectId, TaskId};
use axum::{body::to_bytes, extract::Request, http::header, routing::post};
use std::collections::BTreeMap;

pub(super) fn routes() -> Router<Application> {
    Router::new().route("/subscriptions/{entity}/{id}", post(create).delete(remove))
}

#[derive(sqlx::FromRow)]
struct Subscription {
    id: i64,
    entity_id: i64,
    created: NaiveDateTime,
    muted: bool,
}
impl Subscription {
    fn payload(&self, kind: &str) -> Value {
        json!({"id":self.id,"entity":kind,"entity_id":self.entity_id,"created":stamp(Some(self.created))})
    }
}
#[derive(sqlx::FromRow)]
struct Nearest {
    project_id: i64,
    #[sqlx(flatten)]
    row: Subscription,
}

/// Caller has already applied the viewer's ACL to the page. A subscription
/// row itself never authorizes project or task access.
pub(crate) async fn projects(
    db: &mut PgConnection,
    uid: i64,
    ids: &[i64],
) -> Result<BTreeMap<i64, Value>> {
    if uid <= 0 || ids.is_empty() {
        return Ok(BTreeMap::new());
    }
    let rows=sqlx::query_as::<_,Nearest>("SELECT DISTINCT ON (a.project_id)
        a.project_id,s.id,s.entity_id,s.created,s.muted
        FROM project_ancestors a JOIN subscriptions s ON s.entity_type=2 AND s.entity_id=a.ancestor_id
        WHERE a.project_id=ANY($1) AND s.user_id=$2 ORDER BY a.project_id,a.depth")
        .bind(ids).bind(uid).fetch_all(db).await?;
    Ok(rows
        .into_iter()
        .filter(|n| !n.row.muted)
        .map(|n| (n.project_id, n.row.payload("project")))
        .collect())
}
async fn direct(
    db: &mut PgConnection,
    uid: i64,
    kind: i32,
    id: i64,
    lock: bool,
) -> Result<Option<Subscription>> {
    const SELECT_ONE: &str = "SELECT id,entity_id,created,muted FROM subscriptions
        WHERE user_id=$1 AND entity_type=$2 AND entity_id=$3";
    Ok(sqlx::query_as(if lock {
        const_str::concat!(SELECT_ONE, " FOR UPDATE")
    } else {
        SELECT_ONE
    })
    .bind(uid)
    .bind(kind)
    .bind(id)
    .fetch_optional(db)
    .await?)
}
pub(crate) async fn task(
    db: &mut PgConnection,
    uid: i64,
    p: ProjectId,
    id: TaskId,
) -> Result<Option<Value>> {
    if uid <= 0 {
        return Ok(None);
    }
    if let Some(sub) = direct(db, uid, 3, id.0, false).await? {
        return Ok((!sub.muted).then(|| sub.payload("task")));
    }
    Ok(projects(db, uid, &[p.0]).await?.remove(&p.0))
}

pub(crate) async fn implicit(
    db: &mut PgConnection,
    id: TaskId,
    p: ProjectId,
    users: &[i64],
) -> Result<()> {
    // One insertion query, even for bulk assignment. An inherited follow
    // needs no extra row. An existing explicit decision always wins.
    sqlx::query("INSERT INTO subscriptions(entity_type,entity_id,user_id,created,muted)
        SELECT 3,$1,u.id,clock_timestamp() AT TIME ZONE 'UTC',false FROM unnest($3::bigint[]) AS u(id)
        WHERE u.id>0 AND NOT EXISTS(SELECT FROM subscriptions s WHERE s.user_id=u.id AND s.entity_type=3 AND s.entity_id=$1)
        AND coalesce((SELECT s.muted FROM project_ancestors a JOIN subscriptions s
            ON s.entity_type=2 AND s.entity_id=a.ancestor_id AND s.user_id=u.id
            WHERE a.project_id=$2 ORDER BY a.depth LIMIT 1),true)
        ON CONFLICT DO NOTHING")
        .bind(id).bind(p).bind(users).execute(db).await?;
    Ok(())
}

async fn create(
    State(app): State<Application>,
    actor: SharedActor,
    Path(target): Path<(String, String)>,
    request: Request,
) -> Result<(StatusCode, Json<Value>)> {
    let data = write(
        &app,
        actor.human().ok_or_else(Problem::denied)?,
        target_from(target, request, true).await?,
        true,
    )
    .await?;
    Ok((StatusCode::CREATED, app.envelope("Subscription", data)))
}
async fn remove(
    State(app): State<Application>,
    actor: SharedActor,
    Path(target): Path<(String, String)>,
    request: Request,
) -> Result<StatusCode> {
    write(
        &app,
        actor.human().ok_or_else(Problem::denied)?,
        target_from(target, request, false).await?,
        false,
    )
    .await?;
    Ok(StatusCode::NO_CONTENT)
}

async fn target_from(
    (entity, raw): (String, String),
    request: Request,
    subscribe: bool,
) -> Result<(String, i64)> {
    let legacy = request
        .extensions()
        .get::<crate::legacy::SubscriptionWrite>()
        .is_some();
    let invalid = || {
        if legacy {
            Problem::Request(StatusCode::BAD_REQUEST, 2004, "Invalid model provided.")
        } else {
            Problem::invalid()
        }
    };
    let id = raw.parse::<i64>().map_err(|_| invalid())?;
    if legacy && !matches!(entity.as_str(), "task" | "project") {
        return Err(Problem::Request(
            StatusCode::PRECONDITION_FAILED,
            12001,
            "Unknown subscription entity type.",
        ));
    }
    // Echo binds a JSON object for PUT. Its user and entity fields must
    // never replace the authenticated account or the path's target.
    if legacy
        && subscribe
        && request
            .headers()
            .get(header::CONTENT_TYPE)
            .and_then(|v| v.to_str().ok())
            .and_then(|s| s.split(';').next())
            .is_some_and(|s| s.trim().eq_ignore_ascii_case("application/json"))
    {
        let body = to_bytes(request.into_body(), 2 * 1024 * 1024)
            .await
            .map_err(|_| invalid())?;
        if !body.is_empty()
            && !serde_json::from_slice::<Value>(&body).is_ok_and(|v| v.is_object() || v.is_null())
        {
            return Err(invalid());
        }
    }
    Ok((entity, id))
}

const DUPLICATE: Problem = Problem::Request(
    StatusCode::PRECONDITION_FAILED,
    12002,
    "You're already subscribed.",
);

async fn write(
    app: &Application,
    actor: &crate::Actor,
    (entity, id): (String, i64),
    subscribe: bool,
) -> Result<Value> {
    let kind = match entity.as_str() {
        "project" => 2,
        "task" => 3,
        _ => return Err(Problem::invalid()),
    };
    let mut tx = app.0.auth.begin_authorized(&actor.0).await?;
    let uid = actor.id();
    // Serialise parent/child decisions for this account without preventing
    // unrelated accounts from subscribing, reading or writing.
    sqlx::query("SELECT pg_advisory_xact_lock(0,hashtext('astering.subscription:'||$1::bigint))")
        .bind(uid)
        .execute(&mut *tx)
        .await?;
    let project = if kind == 2 {
        Some(id)
    } else {
        sqlx::query_scalar("SELECT project_id FROM tasks WHERE id=$1 AND deleted_at IS NULL")
            .bind(id)
            .fetch_optional(&mut *tx)
            .await?
    };
    let project = project.unwrap_or_default();
    // Favorites and saved filters have personal .81 subscription rows.
    // They never grant project access or propagate to the tasks they list.
    let virtual_project = kind == 2 && project < 0;
    let filter_owner = if virtual_project && project < -1 {
        sqlx::query_scalar::<_, i64>("SELECT owner_id FROM saved_filters WHERE id=$1 FOR SHARE")
            .bind(crate::filters::from_project(ProjectId(project))?)
            .fetch_optional(&mut *tx)
            .await?
    } else {
        None
    };
    let mut readable = if virtual_project {
        project == -1 || filter_owner == Some(uid)
    } else {
        Access::load(&mut tx, actor)
            .await?
            .permission(ProjectId(project))
            .is_ok()
    };
    if readable && !virtual_project {
        sqlx::query(
            "SELECT id FROM projects WHERE id IN (SELECT ancestor_id FROM project_ancestors
            WHERE project_id=$1) ORDER BY id FOR SHARE",
        )
        .bind(project)
        .execute(&mut *tx)
        .await?;
        if kind == 3 {
            let current: Option<i64> = sqlx::query_scalar(
                "SELECT project_id FROM tasks WHERE id=$1 AND deleted_at IS NULL FOR SHARE",
            )
            .bind(id)
            .fetch_optional(&mut *tx)
            .await?;
            if current != Some(project) {
                return Err(Problem::conflict());
            }
        }
        readable = Access::load(&mut tx, actor)
            .await?
            .permission(ProjectId(project))
            .is_ok();
    }
    let own = direct(&mut tx, uid, kind, id, true).await?;
    if !readable && (subscribe || own.is_none()) {
        if virtual_project {
            if filter_owner.is_none() {
                return Err(Problem::Request(
                    StatusCode::NOT_FOUND,
                    11001,
                    "This saved filter does not exist.",
                ));
            }
            return Err(Problem::denied());
        }
        if kind == 3 && project == 0 {
            return Err(Problem::no_task());
        }
        if kind == 2
            && !sqlx::query_scalar::<_, bool>("SELECT EXISTS(SELECT FROM projects WHERE id=$1)")
                .bind(project)
                .fetch_one(&mut *tx)
                .await?
        {
            return Err(Problem::Request(
                StatusCode::NOT_FOUND,
                3001,
                "This project does not exist.",
            ));
        }
        return Err(Problem::denied());
    }
    // Exclude the current project row when asking what deletion would reveal.
    let inherited = readable
        && !virtual_project
        && sqlx::query_scalar::<_, bool>(
            "SELECT NOT s.muted FROM project_ancestors a
        JOIN subscriptions s ON s.entity_type=2 AND s.entity_id=a.ancestor_id AND s.user_id=$1
        WHERE a.project_id=$2 AND a.depth>=$3 ORDER BY a.depth LIMIT 1",
        )
        .bind(uid)
        .bind(project)
        .bind(i32::from(kind == 2))
        .fetch_optional(&mut *tx)
        .await?
        .unwrap_or(false);
    if subscribe && own.as_ref().map_or(inherited, |s| !s.muted) {
        return Err(DUPLICATE);
    }
    if !subscribe && own.as_ref().map_or(!inherited, |s| s.muted) {
        return Err(Problem::denied());
    }
    let value = if subscribe || inherited {
        let record=sqlx::query_as::<_,Subscription>("INSERT INTO subscriptions(user_id,entity_type,entity_id,muted,created)
            VALUES($1,$2,$3,$4,clock_timestamp() AT TIME ZONE 'UTC')
            ON CONFLICT(user_id,entity_type,entity_id) DO UPDATE SET muted=EXCLUDED.muted,created=EXCLUDED.created
            RETURNING id,entity_id,muted,created")
            .bind(uid).bind(kind).bind(id).bind(!subscribe).fetch_one(&mut *tx).await?;
        record.payload(&entity)
    } else {
        sqlx::query(
            "DELETE FROM subscriptions WHERE user_id=$1 AND entity_type=$2 AND entity_id=$3",
        )
        .bind(uid)
        .bind(kind)
        .bind(id)
        .execute(&mut *tx)
        .await?;
        Value::Null
    };
    tx.commit().await?;
    Ok(value)
}
