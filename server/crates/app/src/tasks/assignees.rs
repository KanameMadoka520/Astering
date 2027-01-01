//! Assignment does not grant access. Check recipients under the same ordered
//! project and task locks as writes and permission revocation.
use super::*;
use crate::access::TaskEvent;
use crate::object::NamedJson;
use axum::{http::StatusCode, routing::delete};
use serde::Deserialize;
use std::collections::BTreeSet;

pub(super) fn routes() -> Router<Application> {
    Router::new()
        .route("/tasks/{task}/assignees", get(list).post(add))
        .route("/tasks/{task}/assignees/bulk", put(replace))
        .route("/tasks/{task}/assignees/{user}", delete(remove))
}

async fn list(
    State(app): State<Application>,
    actor: SharedActor,
    Path(id): Path<TaskId>,
    RawQuery(q): RawQuery,
) -> Result<Json<Value>> {
    let page = Page::parse(q.as_deref(), app.0.page_max)?;
    let query = page.get("q");
    if query.contains('\0') {
        return Err(Problem::invalid());
    }
    let (mut tx, scope) = app.snapshot(&actor).await?;
    scope.permission(project_id(&mut tx, id).await?)?;
    const FILTER: &str = "FROM task_assignees a JOIN users u ON u.id=a.user_id WHERE a.task_id=$1
          AND ($2='' OR position(lower($2) in lower(u.username))>0)";
    let total = sqlx::query_scalar(const_str::concat!("SELECT count(*) ", FILTER))
        .bind(id)
        .bind(query)
        .fetch_one(&mut *tx)
        .await?;
    let items = sqlx::query(const_str::concat!(
        "SELECT u.id author_id,u.username,u.name,u.created author_created,
             u.updated author_updated ",
        FILTER,
        " ORDER BY a.id LIMIT $3 OFFSET $4"
    ))
    .bind(id)
    .bind(query)
    .bind(page.size)
    .bind(page.offset)
    .fetch_all(&mut *tx)
    .await?
    .iter()
    .map(user)
    .collect::<Result<Vec<_>>>()?;
    tx.commit().await?;
    Ok(page.response(&app, "PaginatedUser", items, total))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Addition {
    #[serde(default)]
    user_id: i64,
    #[serde(rename = "created")]
    _created: Option<chrono::DateTime<chrono::Utc>>,
    #[serde(rename = "$schema")]
    _schema: Option<String>,
}

// Full public profiles can be sent back by an SDK. Only id is authoritative.
// Never reflect a submitted name or address into a grant or response.
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Member {
    #[serde(default)]
    id: i64,
    #[serde(rename = "username")]
    _username: Option<String>,
    #[serde(rename = "name")]
    _name: Option<String>,
    #[serde(rename = "email")]
    _email: Option<String>,
    #[serde(rename = "bot_owner_id")]
    _bot_owner_id: Option<i64>,
    #[serde(rename = "created")]
    _created: Option<chrono::DateTime<chrono::Utc>>,
    #[serde(rename = "updated")]
    _updated: Option<chrono::DateTime<chrono::Utc>>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Group {
    #[serde(deserialize_with = "crate::object::array")]
    assignees: Vec<Member>,
    #[serde(rename = "$schema")]
    _schema: Option<String>,
}

fn already_assigned() -> Problem {
    Problem::Request(
        StatusCode::BAD_REQUEST,
        4021,
        "This user is already assigned to that task.",
    )
}

// Both assignment and candidate discovery use the same inherited grants.
const PROJECT_MEMBERS: &str = "WITH inherited AS (
    SELECT ancestor_id AS project_id FROM project_ancestors WHERE project_id=$1
), members AS (
    SELECT owner_id AS user_id FROM projects p JOIN inherited i ON i.project_id=p.id
    UNION SELECT user_id FROM users_projects JOIN inherited USING(project_id)
        WHERE permission BETWEEN 0 AND 2
    UNION SELECT tm.user_id FROM team_projects tp JOIN inherited USING(project_id)
        JOIN team_members tm USING(team_id) WHERE tp.permission BETWEEN 0 AND 2
) ";

pub(crate) async fn candidate_scope(
    app: &Application,
    actor: &dyn Subject,
    task: TaskId,
) -> Result<(crate::access::Tx, ProjectId)> {
    let (mut tx, scope) = app.snapshot(actor).await?;
    let project = project_id(&mut tx, task).await?;
    if scope.permission(project)? < 1 {
        return Err(Problem::denied());
    }
    Ok((tx, project))
}

pub(crate) async fn candidates(
    app: &Application,
    actor: &dyn Subject,
    task: TaskId,
    expected: ProjectId,
    query: &str,
) -> Result<Value> {
    let query = query.trim();
    let (query, exact) = query
        .strip_prefix('@')
        .map_or((query, false), |name| (name, true));
    if query.trim().is_empty() || query.chars().count() > 120 || query.contains('\0') {
        return Err(Problem::invalid());
    }
    let (mut tx, project) = candidate_scope(app, actor, task).await?;
    if project != expected {
        return Err(Problem::denied());
    }
    const LIMIT: usize = 20;
    let mut items = sqlx::query_as::<_, (i64, String, String, bool)>(const_str::concat!(
        PROJECT_MEMBERS,
        "SELECT u.id,coalesce(u.name,''),u.username,
            EXISTS(SELECT 1 FROM task_assignees a WHERE a.task_id=$2 AND a.user_id=u.id)
         FROM members m JOIN users u ON u.id=m.user_id
         WHERE u.id>0 AND coalesce(u.status,0) IN (0,1)
           AND CASE WHEN $4 THEN lower(u.username)=lower($3)
                    ELSE position(lower($3) in lower(u.username))>0
                         OR position(lower($3) in lower(u.name))>0 END
         ORDER BY (lower(u.username)=lower($3)) DESC,lower(u.username),u.id LIMIT $5"
    ))
    .bind(project)
    .bind(task)
    .bind(query)
    .bind(exact)
    .bind((LIMIT + 1) as i64)
    .fetch_all(&mut *tx)
    .await?;
    let has_more = items.len() > LIMIT;
    items.truncate(LIMIT);
    let items = items.into_iter().map(|(id, name, username, assigned)| {
        json!({"id":id,"name":name,"username":username,"assigned":assigned})
    }).collect::<Vec<_>>();
    Ok(json!({"task_id":task.0,"project_id":project.0,"items":items,"has_more":has_more}))
}

pub(crate) async fn validate(db: &mut PgConnection, p: ProjectId, people: &[i64]) -> Result<()> {
    if people.is_empty() {
        return Ok(());
    }
    let rows = sqlx::query_as::<_, (i64, i64)>(
        "SELECT id,coalesce(status,0)::bigint FROM users
    WHERE id=ANY($1) AND id>0 ORDER BY id FOR SHARE",
    )
    .bind(people)
    .fetch_all(&mut *db)
    .await?;
    if rows.len() != people.len() {
        return Err(Problem::Request(
            StatusCode::NOT_FOUND,
            1005,
            "The user does not exist.",
        ));
    }
    // Access is checked for the target project and all its ancestors in one
    // round trip. A reader may receive work but cannot change the assignment.
    let can_read: bool = sqlx::query_scalar(const_str::concat!(
        PROJECT_MEMBERS,
        "SELECT count(*)=cardinality($2::bigint[]) FROM members WHERE user_id=ANY($2)"
    ))
    .bind(p)
    .bind(people)
    .fetch_one(db)
    .await?;
    if !can_read {
        return Err(Problem::Request(
            StatusCode::FORBIDDEN,
            7003,
            "This user does not have access to the project.",
        ));
    }
    for (_, status) in rows {
        match status {
            0 | 1 => {}
            2 => {
                return Err(Problem::Request(
                    StatusCode::PRECONDITION_FAILED,
                    1020,
                    "This account is disabled. Check your emails or ask your administrator.",
                ));
            }
            3 => {
                return Err(Problem::Request(
                    StatusCode::PRECONDITION_FAILED,
                    1040,
                    "This account is locked due to too many failed login attempts. You can reset your password to unlock it.",
                ));
            }
            _ => return Err(Problem::denied()),
        }
    }
    Ok(())
}

pub(crate) async fn assign(
    db: &mut PgConnection,
    p: ProjectId,
    id: TaskId,
    actor: &dyn Subject,
    requested: &[i64],
    replace: bool,
) -> Result<Vec<TaskEvent>> {
    let changes = assign_during_edit(db, p, id, actor, requested, replace).await?;
    if !changes.is_empty() {
        mutations::sync_task_links(db, id).await?;
    }
    Ok(changes)
}

/// A full task update already changes both timestamps and emits its own event.
pub(crate) async fn assign_during_edit(
    db: &mut PgConnection,
    p: ProjectId,
    id: TaskId,
    actor: &dyn Subject,
    requested: &[i64],
    replace: bool,
) -> Result<Vec<TaskEvent>> {
    let old = sqlx::query_scalar::<_, i64>("SELECT user_id FROM task_assignees WHERE task_id=$1")
        .bind(id)
        .fetch_all(&mut *db)
        .await?
        .into_iter()
        .collect::<BTreeSet<_>>();
    let mut adding = Vec::new();
    let mut unseen = BTreeSet::new();
    for &uid in requested {
        if replace && old.contains(&uid) {
            continue;
        }
        if old.contains(&uid) || !unseen.insert(uid) {
            return Err(already_assigned());
        }
        adding.push(uid);
    }
    validate(db, p, &adding).await?;
    let mut changes = Vec::new();
    if replace {
        let removed=sqlx::query_scalar::<_,i64>("DELETE FROM task_assignees WHERE task_id=$1 AND NOT(user_id=ANY($2)) RETURNING user_id")
            .bind(id)
            .bind(requested)
            .fetch_all(&mut *db)
            .await?;
        changes.extend(
            removed
                .into_iter()
                .map(|user| TaskEvent::Unassigned { task: id.0, user }),
        );
    }
    if !adding.is_empty() {
        sqlx::query(
            "INSERT INTO task_assignees(task_id,user_id,created)
        SELECT $1,id,clock_timestamp() FROM unnest($2::bigint[]) AS usr(id)",
        )
        .bind(id)
        .bind(&adding)
        .execute(&mut *db)
        .await?;
        crate::notifications::subscriptions::implicit(db, id, p, &adding).await?;
        crate::notifications::events::assigned(db, actor, p, id, &adding).await?;
    }
    changes.extend(
        adding
            .into_iter()
            .map(|user| TaskEvent::Assigned { task: id.0, user }),
    );
    Ok(changes)
}
async fn add(
    State(app): State<Application>,
    actor: SharedActor,
    Path(id): Path<TaskId>,
    NamedJson(data): NamedJson<Addition>,
) -> Result<(StatusCode, Json<Value>)> {
    let (mut tx, p) = mutations::begin_task(&app, &actor, id, None).await?;
    let changes = assign(&mut tx, p, id, &actor, &[data.user_id], false).await?;
    tx.commit().await?;
    audit(&app, &actor, id, changes);
    Ok((
        StatusCode::CREATED,
        Json(json!({"user_id":data.user_id,"created":stamp(None)})),
    ))
}
async fn replace(
    State(app): State<Application>,
    actor: SharedActor,
    Path(id): Path<TaskId>,
    NamedJson(data): NamedJson<Group>,
) -> Result<Json<Value>> {
    let people = data.assignees.into_iter().map(|u| u.id).collect::<Vec<_>>();
    let (mut tx, p) = mutations::begin_task(&app, &actor, id, None).await?;
    let changes = assign(&mut tx, p, id, &actor, &people, true).await?;
    tx.commit().await?;
    audit(&app, &actor, id, changes);
    let rows=people.into_iter().map(|uid|json!({"id":uid,"name":"","username":"","created":stamp(None),"updated":stamp(None)})).collect::<Vec<_>>();
    Ok(Json(json!({"assignees":rows})))
}
async fn remove(
    State(app): State<Application>,
    actor: SharedActor,
    Path((id, uid)): Path<(TaskId, i64)>,
) -> Result<StatusCode> {
    if uid <= 0 {
        return Err(Problem::invalid());
    }
    let (mut tx, _) = mutations::begin_task(&app, &actor, id, None).await?;
    let changes = remove_in(&mut tx, id, uid).await?;
    tx.commit().await?;
    audit(&app, &actor, id, changes);
    Ok(StatusCode::NO_CONTENT)
}

pub(crate) async fn remove_in(
    db: &mut PgConnection,
    id: TaskId,
    uid: i64,
) -> Result<Vec<TaskEvent>> {
    let removed = sqlx::query("DELETE FROM task_assignees WHERE task_id=$1 AND user_id=$2")
        .bind(id)
        .bind(uid)
        .execute(&mut *db)
        .await?;
    Ok(if removed.rows_affected() == 0 {
        Vec::new()
    } else {
        mutations::sync_task_links(db, id).await?;
        vec![TaskEvent::Unassigned {
            task: id.0,
            user: uid,
        }]
    })
}

fn audit(app: &Application, actor: &dyn Subject, id: TaskId, changes: Vec<TaskEvent>) {
    if !changes.is_empty() {
        for change in changes {
            app.audit(actor, change);
        }
        app.audit(actor, TaskEvent::Updated(id.0));
    }
}

#[cfg(test)]
mod contract_tests {
    use super::*;

    #[test]
    fn assignment_commands_validate_every_member_before_replacing() {
        let data = json!({"assignees":[{"id":7,"username":"Example"}]});
        assert_eq!(
            serde_json::from_value::<Group>(data).unwrap().assignees[0].id,
            7
        );
        for data in [
            json!({"assignees":[{"id":7,"unknown":true}]}),
            json!({"assignees":[[7]]}),
            json!({"assignees":null}),
            json!({"assignees":[],"unknown":true}),
            json!({}),
        ] {
            assert!(serde_json::from_value::<Group>(data).is_err());
        }
        assert!(serde_json::from_value::<Addition>(json!({"user_id":7,"task_id":8})).is_err());
    }
}
