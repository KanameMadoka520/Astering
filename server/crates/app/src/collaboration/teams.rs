use super::grants::revision::Roster;
use super::{
    MISSING_TEAM, READ_ACCESS, cleanup, lock_scope, member_ids, person, public_teams, user,
};
use crate::object::NamedJson;
use crate::{
    Application, Problem, Result,
    access::{AccountActor, Activity, ProjectId, Subject, Tx},
    query::{Page, stamp},
};
use axum::{
    Json,
    extract::{Path, RawQuery, State},
    http::{HeaderMap, StatusCode, header},
    response::{IntoResponse, Response},
};
use chrono::Utc;
use serde::Deserialize;
use serde_json::{Value, json};
use sqlx::{PgConnection, Row};
use std::collections::BTreeMap;

const ONLY_ADMIN: Problem = Problem::Request(
    StatusCode::BAD_REQUEST,
    6011,
    "A team must keep at least one administrator. Make another member an administrator first.",
);
const ONLY_MEMBER: Problem = Problem::Request(
    StatusCode::BAD_REQUEST,
    6006,
    "You cannot delete the last member of a team.",
);
const EXTERNAL: Problem = Problem::Request(
    StatusCode::PRECONDITION_FAILED,
    6010,
    "Users cannot be removed from an external team.",
);

async fn role(db: &mut PgConnection, id: i64, actor: &AccountActor) -> Result<bool> {
    sqlx::query_scalar(
        "SELECT COALESCE(admin,false) FROM team_members WHERE user_id=$1 AND team_id=$2",
    )
    .bind(actor.id())
    .bind(id)
    .fetch_optional(db)
    .await?
    .ok_or_else(Problem::denied)
}

async fn projects(db: &mut PgConnection, id: i64) -> Result<Vec<i64>> {
    Ok(sqlx::query_scalar(
        "SELECT project_id FROM team_projects WHERE team_id=$1 ORDER BY project_id",
    )
    .bind(id)
    .fetch_all(db)
    .await?)
}

struct Edit {
    tx: Tx,
    roots: Vec<i64>,
    external: bool,
    admin: bool,
}

async fn edit(app: &Application, actor: &AccountActor, id: i64, allow_self: bool) -> Result<Edit> {
    let mut tx = actor.begin(app).await?;
    if !role(&mut tx, id, actor).await? && !allow_self {
        return Err(Problem::denied());
    }
    let roots = projects(&mut tx, id).await?;
    lock_scope(&mut tx, &roots).await?;
    let external: bool =
        sqlx::query_scalar("SELECT COALESCE(external_id,'')<>'' FROM teams WHERE id=$1 FOR UPDATE")
            .bind(id)
            .fetch_optional(&mut *tx)
            .await?
            .ok_or(MISSING_TEAM)?;
    // Never acquire new project locks after taking the team lock. A share
    // created concurrently must be included on retry in the right lock order.
    if roots != projects(&mut tx, id).await? {
        return Err(Problem::conflict());
    }
    let admin = role(&mut tx, id, actor).await?;
    if !admin && !allow_self {
        return Err(Problem::denied());
    }
    actor.revalidate(&mut tx).await?;
    Ok(Edit {
        tx,
        roots,
        external,
        admin,
    })
}

// Batch all profile reads. Unreadable private teams are never passed in.
async fn load(db: &mut PgConnection, ids: &[i64]) -> Result<BTreeMap<i64, Value>> {
    let mut result = BTreeMap::new();
    if ids.is_empty() {
        return Ok(result);
    }
    let rows = sqlx::query(
        "SELECT t.id AS team_id,t.name AS team_name,t.description,t.is_public,t.external_id,
           t.created AS team_created,t.updated AS team_updated,
           u.id,u.username,COALESCE(u.name,'') AS name,u.bot_owner_id,u.created,u.updated
         FROM teams t LEFT JOIN users u ON u.id=t.created_by_id WHERE t.id=ANY($1)",
    )
    .bind(ids)
    .fetch_all(&mut *db)
    .await?;
    for row in rows {
        let id: i64 = row.try_get("team_id")?;
        let creator = if row.try_get::<Option<i64>, _>("id")?.is_some() {
            person(&row)?
        } else {
            Value::Null
        };
        result.insert(id,json!({
            "id":id,"name":row.try_get::<String,_>("team_name")?,
            "description":row.try_get::<Option<String>,_>("description")?.unwrap_or_default(),
            "is_public":row.try_get::<bool,_>("is_public")?,
            "external_id":row.try_get::<Option<String>,_>("external_id")?.unwrap_or_default(),
            "created":stamp(row.try_get("team_created")?),"updated":stamp(row.try_get("team_updated")?),
            "created_by":creator,"members":[]
        }));
    }
    let members=sqlx::query(
        "SELECT m.team_id,COALESCE(m.admin,false) AS admin,u.id,u.username,COALESCE(u.name,'') AS name,
           u.bot_owner_id,u.created,u.updated
         FROM team_members m JOIN users u ON u.id=m.user_id WHERE m.team_id=ANY($1) ORDER BY m.id")
        .bind(ids).fetch_all(db).await?;
    for row in members {
        let id: i64 = row.try_get("team_id")?;
        let mut u = person(&row)?;
        u["admin"] = row.try_get::<bool, _>("admin")?.into();
        if let Some(team) = result.get_mut(&id) {
            team["members"]
                .as_array_mut()
                .ok_or_else(Problem::conflict)?
                .push(u)
        }
    }
    Ok(result)
}

async fn one(db: &mut PgConnection, id: i64) -> Result<Value> {
    load(db, &[id]).await?.remove(&id).ok_or(MISSING_TEAM)
}

pub(super) async fn list(
    State(app): State<Application>,
    actor: AccountActor,
    RawQuery(q): RawQuery,
) -> Result<Json<Value>> {
    let page = Page::parse(q.as_deref(), app.0.page_max)?;
    let include_public = public_teams() && page.get("include_public") == "true";
    let (mut tx, _) = app.snapshot(&actor).await?;
    let (keys,total):(Vec<i64>,i64)=sqlx::query_as(
        "WITH candidates AS (
           SELECT id FROM teams t WHERE (EXISTS(SELECT FROM team_members WHERE team_id=t.id AND user_id=$1)
             OR ($2 AND t.is_public)) AND position(lower($3) in lower(t.name))>0)
         SELECT ARRAY(SELECT id FROM candidates ORDER BY id LIMIT $4 OFFSET $5),COUNT(*) FROM candidates")
        .bind(actor.id()).bind(include_public).bind(page.get("q")).bind(page.size).bind(page.offset)
        .fetch_one(&mut *tx).await?;
    // The following batched reads must see the same membership snapshot.
    let items = load(&mut tx, &keys).await?.into_values().collect();
    tx.commit().await?;
    Ok(page.response(&app, "PaginatedTeam", items, total))
}

pub(super) async fn for_project(
    State(app): State<Application>,
    actor: AccountActor,
    Path(p): Path<ProjectId>,
    RawQuery(q): RawQuery,
) -> Result<Json<Value>> {
    let page = Page::parse(q.as_deref(), app.0.page_max)?;
    let (mut tx, scope) = app.snapshot(&actor).await?;
    scope.permission(p).map_err(|_| READ_ACCESS)?;
    let roster = Roster::Teams.relation(page.get("expand") == "grant_revision");
    let rows=sqlx::QueryBuilder::<sqlx::Postgres>::new("WITH candidates AS (SELECT t.id,tp.permission,t.name,tp.revision,
          (($2 AND t.is_public) OR EXISTS(SELECT FROM team_members WHERE team_id=t.id AND user_id=$3)) AS visible
          FROM teams t JOIN ")
        .push(&roster).push(" tp ON tp.team_id=t.id),
        filtered AS (SELECT * FROM candidates WHERE $4='' OR (visible AND position(lower($4) IN lower(name))>0))
        SELECT s.id,s.permission,s.visible,s.revision,c.n FROM (SELECT COUNT(*) AS n FROM filtered)c
        LEFT JOIN (SELECT * FROM filtered ORDER BY id LIMIT $5 OFFSET $6)s ON TRUE").build()
        .bind(p).bind(public_teams()).bind(actor.id()).bind(page.get("q")).bind(page.size).bind(page.offset)
        .fetch_all(&mut *tx).await?;
    let mut grants = Vec::new();
    let mut total = 0;
    let mut visible = Vec::new();
    for row in rows {
        total = row.try_get("n")?;
        if let Some(id) = row.try_get::<Option<i64>, _>("id")? {
            if row.try_get::<bool, _>("visible")? {
                visible.push(id)
            }
            let revision = row
                .try_get::<Option<&str>, _>("revision")?
                .map(|s| Roster::Teams.tag(p, id, s));
            grants.push((id, row.try_get::<i64, _>("permission")?, revision));
        }
    }
    let mut details = load(&mut tx, &visible).await?;
    tx.commit().await?;
    let items = grants
        .into_iter()
        .map(|(id, permission, revision)| {
            let mut team = details.remove(&id).unwrap_or_else(|| {
                json!({
            "id":id,"name":"","description":"","external_id":"","created_by":null,"members":null,
            "created":stamp(None),"updated":stamp(None),"is_public":false})
            });
            team["permission"] = permission.into();
            if let Some(tag) = revision {
                team["grant_revision"] = tag.into();
            }
            team
        })
        .collect();
    Ok(page.response(&app, "PaginatedTeamWithPermission", items, total))
}

pub(super) async fn read(
    State(app): State<Application>,
    actor: AccountActor,
    Path(id): Path<i64>,
    headers: HeaderMap,
) -> Result<Response> {
    let (mut tx, _) = app.snapshot(&actor).await?;
    let admin = role(&mut tx, id, &actor).await.map_err(Problem::on_read)?;
    let response = representation(&app, &mut tx, id, admin, &headers).await?;
    tx.commit().await?;
    Ok(response)
}

async fn representation(
    app: &Application,
    db: &mut PgConnection,
    id: i64,
    admin: bool,
    headers: &HeaderMap,
) -> Result<Response> {
    let mut team = one(db, id).await?;
    team["max_permission"] = if admin { 2 } else { 0 }.into();
    crate::query::conditional(headers, app.envelope("TeamReadBody", team))
}

// Called after edit() has locked the team and revalidated the caller.
async fn require_current(
    app: &Application,
    db: &mut PgConnection,
    id: i64,
    admin: bool,
    headers: &HeaderMap,
) -> Result<()> {
    if headers.contains_key(header::IF_MATCH) {
        let response = representation(app, db, id, admin, headers).await?;
        if response.status() == StatusCode::PRECONDITION_FAILED {
            return Err(Problem::Request(
                StatusCode::PRECONDITION_FAILED,
                0,
                "The team has changed. Check its current details before retrying.",
            ));
        }
    }
    Ok(())
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Team {
    // Clients may PUT the full result of GET. These fields never reach SQL.
    #[serde(rename = "$schema")]
    _schema: Option<String>,
    #[serde(rename = "id")]
    _id: Option<i64>,
    #[serde(rename = "external_id")]
    _external_id: Option<String>,
    #[serde(rename = "created_by")]
    _creator: Option<serde_json::Map<String, Value>>,
    #[serde(rename = "members")]
    _members: Option<Vec<serde_json::Map<String, Value>>>,
    #[serde(rename = "created")]
    _created: Option<chrono::DateTime<Utc>>,
    #[serde(rename = "updated")]
    _updated: Option<chrono::DateTime<Utc>>,
    max_permission: Option<i64>,
    name: Option<String>,
    description: Option<String>,
    is_public: Option<bool>,
}
fn validate(team: &Team) -> Result<()> {
    if team.name.is_none()
        || team
            .name
            .as_ref()
            .is_some_and(|s| s.trim().is_empty() || s.chars().count() > 250)
    {
        return Err(Problem::invalid());
    }
    Ok(())
}
pub(super) async fn create(
    State(app): State<Application>,
    actor: AccountActor,
    crate::markup::Payload(body): crate::markup::Payload<Team>,
) -> Result<Response> {
    if body.max_permission.is_some() {
        return Err(Problem::invalid());
    }
    validate(&body)?;
    let description = crate::mutations::clean(body.description.unwrap_or_default()).await?;
    let mut tx = actor.begin(&app).await?;
    let now = Utc::now().naive_utc();
    let id:i64=sqlx::query_scalar("INSERT INTO teams(name,description,is_public,created_by_id,created,updated,external_id,issuer)
        VALUES($1,$2,$3,$4,$5,$5,'','') RETURNING id")
        .bind(body.name).bind(description).bind(body.is_public.unwrap_or(false)).bind(actor.id()).bind(now)
        .fetch_one(&mut *tx).await?;
    sqlx::query("INSERT INTO team_members(team_id,user_id,admin,created) VALUES($1,$2,true,$3)")
        .bind(id)
        .bind(actor.id())
        .bind(now)
        .execute(&mut *tx)
        .await?;
    let result = one(&mut tx, id).await?;
    actor.revalidate(&mut tx).await?;
    tx.commit().await?;
    app.audit(&actor, Activity::TeamCreated(id));
    Ok((StatusCode::CREATED, Json(result)).into_response())
}
pub(super) async fn replace(
    State(app): State<Application>,
    actor: AccountActor,
    Path(id): Path<i64>,
    headers: HeaderMap,
    crate::markup::Payload(body): crate::markup::Payload<Team>,
) -> Result<Json<Value>> {
    update(&app, &actor, id, &headers, TeamEdit::Put(body)).await
}
pub(super) async fn patch(
    State(app): State<Application>,
    actor: AccountActor,
    Path(id): Path<i64>,
    headers: HeaderMap,
    crate::markup::Patch(body): crate::markup::Patch,
) -> Result<Json<Value>> {
    update(&app, &actor, id, &headers, TeamEdit::Patch(body)).await
}
enum TeamEdit {
    Put(Team),
    Patch(Value),
}
async fn update(
    app: &Application,
    actor: &AccountActor,
    id: i64,
    headers: &HeaderMap,
    edit_request: TeamEdit,
) -> Result<Json<Value>> {
    let Edit { mut tx, .. } = edit(app, actor, id, false).await?;
    require_current(app, &mut tx, id, true, headers).await?;
    let team = match edit_request {
        TeamEdit::Put(team) => team,
        TeamEdit::Patch(doc) => {
            let (name, description, is_public): (String, String, bool) = sqlx::query_as(
                "SELECT name,coalesce(description,''),is_public FROM teams WHERE id=$1",
            )
            .bind(id)
            .fetch_one(&mut *tx)
            .await?;
            let projection = json!({"name":name,"description":description,"is_public":is_public});
            let fields = crate::partial::scalar(projection, doc)?;
            let mut team: Team = serde_json::from_value(fields).map_err(|_| Problem::invalid())?;
            team.description.get_or_insert_with(String::new);
            team
        }
    };
    validate(&team)?;
    let description = match team.description {
        Some(text) => Some(crate::mutations::clean(text).await?),
        None => None,
    };
    sqlx::query(
        "UPDATE teams SET name=COALESCE($2,name),description=COALESCE($3,description),
        is_public=COALESCE($4,is_public),updated=$5 WHERE id=$1",
    )
    .bind(id)
    .bind(team.name)
    .bind(description)
    .bind(team.is_public.unwrap_or(false))
    .bind(Utc::now().naive_utc())
    .execute(&mut *tx)
    .await?;
    let value = one(&mut tx, id).await?;
    actor.revalidate(&mut tx).await?;
    tx.commit().await?;
    Ok(Json(value))
}

pub(super) async fn remove(
    State(app): State<Application>,
    actor: AccountActor,
    Path(id): Path<i64>,
    headers: HeaderMap,
) -> Result<StatusCode> {
    let Edit { mut tx, roots, .. } = edit(&app, &actor, id, false).await?;
    require_current(&app, &mut tx, id, true, &headers).await?;
    let members = member_ids(&mut tx, id).await?;
    let spaces: Vec<i64> =
        sqlx::query_scalar("SELECT id FROM compass_spaces WHERE team_id=$1 ORDER BY id FOR UPDATE")
            .bind(id)
            .fetch_all(&mut *tx)
            .await?;
    if !spaces.is_empty() {
        sqlx::query("DELETE FROM compass_revisions WHERE entry_id IN (SELECT id FROM compass_entries WHERE space_id=ANY($1))")
            .bind(&spaces).execute(&mut *tx).await?;
        for statement in [
            "DELETE FROM compass_entries WHERE space_id=ANY($1)",
            "DELETE FROM compass_entry_media WHERE space_id=ANY($1)",
            "DELETE FROM compass_media WHERE space_id=ANY($1)",
        ] {
            sqlx::query(statement)
                .bind(&spaces)
                .execute(&mut *tx)
                .await?;
        }
        sqlx::query("DELETE FROM compass_spaces WHERE team_id=$1")
            .bind(id)
            .execute(&mut *tx)
            .await?;
    }
    for statement in [
        "DELETE FROM team_members WHERE team_id=$1",
        "DELETE FROM team_projects WHERE team_id=$1",
        "DELETE FROM user_invite_link_teams WHERE team_id=$1",
    ] {
        sqlx::query(statement).bind(id).execute(&mut *tx).await?;
    }
    sqlx::query("DELETE FROM teams WHERE id=$1")
        .bind(id)
        .execute(&mut *tx)
        .await?;
    cleanup(&mut tx, &members, &roots).await?;
    actor.revalidate(&mut tx).await?;
    tx.commit().await?;
    app.audit(&actor, Activity::TeamDeleted(id));
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct NewMember {
    #[serde(rename = "$schema")]
    _schema: Option<String>,
    #[serde(rename = "id")]
    _id: Option<i64>,
    #[serde(rename = "created")]
    _created: Option<chrono::DateTime<Utc>>,
    username: String,
    #[serde(default)]
    admin: bool,
}
pub(super) async fn add(
    State(app): State<Application>,
    actor: AccountActor,
    Path(id): Path<i64>,
    headers: HeaderMap,
    NamedJson(member): NamedJson<NewMember>,
) -> Result<Response> {
    let Edit { mut tx, .. } = edit(&app, &actor, id, false).await?;
    require_current(&app, &mut tx, id, true, &headers).await?;
    if member.username.trim().is_empty() {
        return Err(Problem::invalid());
    }
    let account = user(&mut tx, &member.username).await?;
    account.eligible(actor.id())?;
    let uid = account.id;
    let now = Utc::now().naive_utc();
    let key:i64=sqlx::query_scalar("INSERT INTO team_members(team_id,user_id,admin,created)
        SELECT $1,$2,$3,$4 WHERE NOT EXISTS(SELECT FROM team_members WHERE team_id=$1 AND user_id=$2) RETURNING id")
        .bind(id).bind(uid).bind(member.admin).bind(now).fetch_optional(&mut *tx).await?
        .ok_or(Problem::Request(StatusCode::CONFLICT,6005,"This user is already a member of that team."))?;
    crate::notifications::joined(&mut tx, &actor, id, uid).await?;
    actor.revalidate(&mut tx).await?;
    tx.commit().await?;
    app.audit(
        &actor,
        Activity::MemberAdded {
            team: id,
            user: uid,
        },
    );
    Ok((StatusCode::CREATED,Json(json!({"id":key,"username":member.username,"admin":member.admin,"created":stamp(Some(now))}))).into_response())
}

pub(super) async fn leave(
    State(app): State<Application>,
    actor: AccountActor,
    Path((id, name)): Path<(i64, String)>,
    headers: HeaderMap,
) -> Result<Response> {
    membership(&app, &actor, id, name, &headers, false).await
}
pub(super) async fn toggle(
    State(app): State<Application>,
    actor: AccountActor,
    Path((id, name)): Path<(i64, String)>,
    headers: HeaderMap,
) -> Result<Response> {
    membership(&app, &actor, id, name, &headers, true).await
}

async fn membership(
    app: &Application,
    actor: &AccountActor,
    id: i64,
    name: String,
    headers: &HeaderMap,
    toggle: bool,
) -> Result<Response> {
    let Edit {
        mut tx,
        roots,
        external,
        admin,
    } = edit(app, actor, id, !toggle).await?;
    if !admin
        && !sqlx::query_scalar::<_, bool>(
            "SELECT EXISTS(SELECT FROM users WHERE id=$1 AND username=$2)",
        )
        .bind(actor.id())
        .bind(&name)
        .fetch_one(&mut *tx)
        .await?
    {
        return Err(Problem::denied());
    }
    let account = user(&mut tx, &name).await?;
    let uid = account.id;
    if !admin && uid != actor.id() {
        return Err(Problem::denied());
    }
    if external && !toggle {
        return Err(EXTERNAL);
    }
    // A role update is a toggle. A replay of the same request must not
    // reverse a successful change made by another administrator.
    require_current(app, &mut tx, id, admin, headers).await?;
    let row = sqlx::query(
        "SELECT id,COALESCE(admin,false) AS admin,created FROM team_members
        WHERE team_id=$1 AND user_id=$2 FOR UPDATE",
    )
    .bind(id)
    .bind(uid)
    .fetch_optional(&mut *tx)
    .await?;
    let Some(row) = row else {
        return if toggle {
            Err(Problem::invalid())
        } else {
            Ok(StatusCode::NO_CONTENT.into_response())
        };
    };
    let grant: i64 = row.try_get("id")?;
    let current: bool = row.try_get("admin")?;
    if toggle && !current {
        account.eligible(actor.id())?;
    }
    let (members, admins): (i64, i64) = sqlx::query_as(
        "SELECT count(*),count(*) FILTER(WHERE admin) FROM team_members WHERE team_id=$1",
    )
    .bind(id)
    .fetch_one(&mut *tx)
    .await?;
    if !toggle && members == 1 {
        return Err(ONLY_MEMBER);
    }
    if current && admins <= 1 {
        return Err(ONLY_ADMIN);
    }
    // A disabled account or a bot cannot take over a human administrator's
    // duties. Lock one eligible successor until the role change commits.
    if current && account.active && account.bot_owner == 0 {
        let successor = sqlx::query_scalar::<_, i64>(
            "SELECT u.id FROM team_members m JOIN users u ON u.id=m.user_id
             WHERE m.team_id=$1 AND m.admin AND m.user_id<>$2
               AND u.status=0 AND COALESCE(u.bot_owner_id,0)=0
               AND NULLIF(u.deletion_scheduled_at,TIMESTAMP '0001-01-01') IS NULL
             ORDER BY u.id LIMIT 1 FOR SHARE OF u",
        )
        .bind(id)
        .bind(uid)
        .fetch_optional(&mut *tx)
        .await?;
        if successor.is_none() {
            return Err(ONLY_ADMIN);
        }
    }
    let result = if toggle {
        sqlx::query("UPDATE team_members SET admin=$2 WHERE id=$1")
            .bind(grant)
            .bind(!current)
            .execute(&mut *tx)
            .await?;
        Json(json!({"id":grant,"username":name,"admin":!current,"created":stamp(row.try_get("created")?)})).into_response()
    } else {
        sqlx::query("DELETE FROM team_members WHERE id=$1")
            .bind(grant)
            .execute(&mut *tx)
            .await?;
        cleanup(&mut tx, &[uid], &roots).await?;
        StatusCode::NO_CONTENT.into_response()
    };
    actor.revalidate(&mut tx).await?;
    tx.commit().await?;
    if !toggle {
        app.audit(
            actor,
            Activity::MemberRemoved {
                team: id,
                user: uid,
            },
        );
    }
    Ok(result)
}
