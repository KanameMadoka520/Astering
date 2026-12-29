use crate::object::NamedJson;
pub(crate) mod agent;
pub(super) mod revision;
use super::{
    MISSING_TEAM, READ_ACCESS, cleanup, member_ids, person, project_tx, public_teams, user,
};
use crate::{
    Application, Problem, Result,
    access::{AccountActor, Activity, ProjectId, Subject},
    query::{Page, stamp},
};
use axum::{
    Json,
    extract::{Path, RawQuery, State},
    http::{HeaderMap, StatusCode},
    response::{IntoResponse, Response},
};
use chrono::{NaiveDateTime, Utc};
use revision::Roster;
use serde::Deserialize;
use serde_json::{Value, json};
use sqlx::{PgConnection, Row};

const USER_EXISTS: Problem = Problem::Request(
    StatusCode::CONFLICT,
    7002,
    "This user already has access to this project.",
);
const TEAM_EXISTS: Problem =
    Problem::Request(StatusCode::CONFLICT, 6004, "This team already has access.");
const NO_USER: Problem = Problem::Request(
    StatusCode::FORBIDDEN,
    7003,
    "This user does not have access to the project.",
);
const NO_TEAM: Problem = Problem::Request(
    StatusCode::FORBIDDEN,
    6007,
    "This team does not have access to the project.",
);

pub(super) async fn users(
    State(app): State<Application>,
    actor: AccountActor,
    Path(p): Path<ProjectId>,
    RawQuery(q): RawQuery,
) -> Result<Json<Value>> {
    let page = Page::parse(q.as_deref(), app.0.page_max)?;
    let (mut tx, scope) = app.snapshot(&actor).await?;
    scope.permission(p).map_err(|_| READ_ACCESS)?;
    let search = page.get("q");
    let roster = Roster::Users.relation(page.get("expand") == "grant_revision");
    let rows=sqlx::QueryBuilder::<sqlx::Postgres>::new("SELECT u.id,COALESCE(u.name,'') AS name,u.username,u.created,u.updated,u.bot_owner_id,p.permission,p.revision
        FROM ")
        .push(&roster).push(" p JOIN users u ON u.id=p.user_id
        WHERE position(lower($2) in lower(u.username))>0 ORDER BY u.id LIMIT $3 OFFSET $4").build()
        .bind(p).bind(search).bind(page.size).bind(page.offset).fetch_all(&mut *tx).await?;
    let total: i64 = sqlx::QueryBuilder::<sqlx::Postgres>::new("SELECT COUNT(*) FROM ")
        .push(&roster)
        .push(
            " p JOIN users u ON u.id=p.user_id
        WHERE position(lower($2) in lower(u.username))>0",
        )
        .build_query_scalar()
        .bind(p)
        .bind(search)
        .fetch_one(&mut *tx)
        .await?;
    tx.commit().await?;
    let items = rows
        .iter()
        .map(|row| {
            let mut u = person(row)?;
            if let Some(state) = row.try_get::<Option<&str>, _>("revision")? {
                u["grant_revision"] = Roster::Users.tag(p, row.try_get("id")?, state).into();
            }
            u["permission"] = row.try_get::<i64, _>("permission")?.into();
            Ok(u)
        })
        .collect::<Result<Vec<_>>>()?;
    Ok(page.response(&app, "PaginatedUserWithPermission", items, total))
}

pub(super) async fn search(
    State(app): State<Application>,
    actor: AccountActor,
    RawQuery(q): RawQuery,
) -> Result<Json<Value>> {
    directory(&app, &actor, None, q).await
}

pub(super) async fn project_search(
    State(app): State<Application>,
    actor: AccountActor,
    Path(p): Path<ProjectId>,
    RawQuery(q): RawQuery,
) -> Result<Json<Value>> {
    directory(&app, &actor, Some(p), q).await
}

pub(crate) fn restrict_directory() -> bool {
    crate::config::read("SERVICE_ENABLEOPENIDTEAMUSERSEARCH")
        .is_some_and(|v| v.eq_ignore_ascii_case("true"))
}
async fn directory(
    app: &Application,
    actor: &AccountActor,
    project: Option<ProjectId>,
    q: Option<String>,
) -> Result<Json<Value>> {
    let page = Page::parse(q.as_deref(), app.0.page_max)?;
    let terms = page
        .get("q")
        .replace('%', "")
        .split(',')
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_owned)
        .collect::<Vec<_>>();
    let (mut tx, scope) = app.snapshot(actor).await?;
    let admin = project.map(|id| scope.read_one(id)).transpose()? == Some(2);
    let common_only = restrict_directory();
    let items=sqlx::query(
        "WITH memberships AS (
            SELECT tm.user_id,bool_or(COALESCE(t.external_id,'')<>'') AS external
            FROM team_members mine JOIN team_members tm USING(team_id) JOIN teams t ON t.id=tm.team_id
            WHERE mine.user_id=$1 GROUP BY tm.user_id
         ), ancestors AS (SELECT ancestor_id AS id FROM project_ancestors WHERE project_id=$2),
         participants AS (
            SELECT owner_id uid FROM projects JOIN ancestors USING(id)
            UNION SELECT user_id FROM users_projects up JOIN ancestors a ON a.id=up.project_id
            UNION SELECT tm.user_id FROM team_projects tp JOIN ancestors a ON a.id=tp.project_id
              JOIN team_members tm USING(team_id) JOIN teams t ON t.id=tm.team_id
              WHERE $4 OR ($5 AND t.is_public) OR EXISTS(SELECT FROM team_members x
                WHERE x.team_id=tm.team_id AND x.user_id=$1)
         )
         SELECT u.id,COALESCE(u.name,'') AS name,u.username,u.created,u.updated,u.bot_owner_id
         FROM users u LEFT JOIN memberships m ON m.user_id=u.id
         WHERE u.status=0 AND NULLIF(u.deletion_scheduled_at,TIMESTAMP '0001-01-01') IS NULL
           AND (COALESCE(u.bot_owner_id,0)=0 OR u.bot_owner_id=$1)
           AND (NOT $6 OR m.user_id IS NOT NULL OR u.bot_owner_id=$1)
           AND ($2 IS NULL OR u.id IN(SELECT uid FROM participants))
           AND (($2 IS NOT NULL AND cardinality($3::text[])=0)
             OR EXISTS(SELECT FROM unnest($3::text[]) terms(q)
                WHERE lower(u.username)=lower(q)
                  OR (($2 IS NOT NULL OR u.bot_owner_id=$1) AND position(lower(q) in lower(u.username))>0)
                  OR (($2 IS NOT NULL OR u.bot_owner_id=$1 OR u.discoverable_by_name OR m.external)
                      AND position(lower(q) in lower(u.name))>0)
                  OR ((u.discoverable_by_email OR m.external) AND u.email=q)))
         ORDER BY u.id")
        .bind(actor.id()).bind(project.map(|id|id.0)).bind(&terms).bind(admin).bind(public_teams()).bind(common_only)
        .fetch_all(&mut *tx).await?.iter().map(person).collect::<Result<Vec<_>>>()?;
    tx.commit().await?;
    Ok(app.envelope(
        "PaginatedUser",
        json!({"page":1,"per_page":items.len(),"total":items.len(),
        "total_pages":usize::from(!items.is_empty()),"items":items}),
    ))
}

// Keep the two wire shapes distinct even for PUT, where the path is
// authoritative. An accidental mix of team and user grants must fail closed.
#[derive(Deserialize, Default)]
#[serde(default, deny_unknown_fields)]
pub(super) struct UserGrant {
    username: String,
    permission: i64,
    #[serde(rename = "$schema")]
    _schema: Option<String>,
    #[serde(rename = "id")]
    _id: Option<i64>,
    #[serde(rename = "created")]
    _created: Option<chrono::DateTime<Utc>>,
    #[serde(rename = "updated")]
    _updated: Option<chrono::DateTime<Utc>>,
}

#[derive(Deserialize, Default)]
#[serde(default, deny_unknown_fields)]
pub(super) struct TeamGrant {
    team_id: i64,
    permission: i64,
    #[serde(rename = "$schema")]
    _schema: Option<String>,
    #[serde(rename = "id")]
    _id: Option<i64>,
    #[serde(rename = "created")]
    _created: Option<chrono::DateTime<Utc>>,
    #[serde(rename = "updated")]
    _updated: Option<chrono::DateTime<Utc>>,
}

enum Recipient {
    User(String),
    Team(i64),
}
enum Change {
    Grant(i64),
    Update(i64),
    Revoke,
}

pub(super) async fn share_user(
    State(app): State<Application>,
    actor: AccountActor,
    Path(p): Path<ProjectId>,
    NamedJson(body): NamedJson<UserGrant>,
) -> Result<Response> {
    change(
        &app,
        &actor,
        p,
        Recipient::User(body.username),
        Change::Grant(body.permission),
        None,
    )
    .await
}
pub(super) async fn share_team(
    State(app): State<Application>,
    actor: AccountActor,
    Path(p): Path<ProjectId>,
    NamedJson(body): NamedJson<TeamGrant>,
) -> Result<Response> {
    change(
        &app,
        &actor,
        p,
        Recipient::Team(body.team_id),
        Change::Grant(body.permission),
        None,
    )
    .await
}
// Axum resolves literal paths before checking the HTTP method. For PUT
// and DELETE the last segment is a valid account name, even on this path.
pub(super) async fn update_search_user(
    app: State<Application>,
    actor: AccountActor,
    Path(p): Path<ProjectId>,
    headers: HeaderMap,
    input: NamedJson<UserGrant>,
) -> Result<Response> {
    update_user(app, actor, Path((p, "search".into())), headers, input).await
}

pub(super) async fn remove_search_user(
    app: State<Application>,
    actor: AccountActor,
    Path(p): Path<ProjectId>,
    headers: HeaderMap,
) -> Result<Response> {
    remove_user(app, actor, Path((p, "search".into())), headers).await
}

pub(super) async fn update_user(
    State(app): State<Application>,
    actor: AccountActor,
    Path((p, name)): Path<(ProjectId, String)>,
    headers: HeaderMap,
    NamedJson(body): NamedJson<UserGrant>,
) -> Result<Response> {
    change(
        &app,
        &actor,
        p,
        Recipient::User(name),
        Change::Update(body.permission),
        Some(&headers),
    )
    .await
}
pub(super) async fn update_team(
    State(app): State<Application>,
    actor: AccountActor,
    Path((p, id)): Path<(ProjectId, i64)>,
    headers: HeaderMap,
    NamedJson(body): NamedJson<TeamGrant>,
) -> Result<Response> {
    change(
        &app,
        &actor,
        p,
        Recipient::Team(id),
        Change::Update(body.permission),
        Some(&headers),
    )
    .await
}
pub(super) async fn remove_user(
    State(app): State<Application>,
    actor: AccountActor,
    Path((p, name)): Path<(ProjectId, String)>,
    headers: HeaderMap,
) -> Result<Response> {
    change(
        &app,
        &actor,
        p,
        Recipient::User(name),
        Change::Revoke,
        Some(&headers),
    )
    .await
}
pub(super) async fn remove_team(
    State(app): State<Application>,
    actor: AccountActor,
    Path((p, id)): Path<(ProjectId, i64)>,
    headers: HeaderMap,
) -> Result<Response> {
    change(
        &app,
        &actor,
        p,
        Recipient::Team(id),
        Change::Revoke,
        Some(&headers),
    )
    .await
}

async fn allowed_team(db: &mut PgConnection, id: i64, uid: i64, create: bool) -> Result<()> {
    let visible: bool = sqlx::query_scalar(
        "SELECT (is_public AND $2) OR EXISTS(
        SELECT FROM team_members WHERE user_id=$3 AND team_id=$1) FROM teams WHERE id=$1 FOR SHARE",
    )
    .bind(id)
    .bind(public_teams())
    .bind(uid)
    .fetch_optional(db)
    .await?
    .ok_or(MISSING_TEAM)?;
    if create && !visible {
        return Err(Problem::denied());
    }
    Ok(())
}

async fn change(
    app: &Application,
    actor: &AccountActor,
    p: ProjectId,
    recipient: Recipient,
    change: Change,
    headers: Option<&HeaderMap>,
) -> Result<Response> {
    let mut tx = project_tx(app, actor, p).await?;
    let (result, event) = change_in(&mut tx, actor, p, recipient, change, headers).await?;
    actor.revalidate(&mut tx).await?;
    tx.commit().await?;
    if let Some(event) = event {
        app.audit(actor, event);
    }
    Ok(result)
}
async fn change_in(
    db: &mut PgConnection,
    actor: &dyn Subject,
    p: ProjectId,
    recipient: Recipient,
    change: Change,
    headers: Option<&HeaderMap>,
) -> Result<(Response, Option<Activity>)> {
    let permission = match change {
        Change::Grant(level) | Change::Update(level) if !(0..=2).contains(&level) => {
            return Err(Problem::Request(
                StatusCode::BAD_REQUEST,
                9001,
                "The permission is invalid.",
            ));
        }
        Change::Grant(level) | Change::Update(level) => level,
        Change::Revoke => 0,
    };
    let create = matches!(change, Change::Grant(_));

    let (roster, id, duplicate, missing, mut body) = match &recipient {
        Recipient::User(name) => {
            let account = user(db, name).await?;
            let uid = account.id;
            if !matches!(change, Change::Revoke)
                && let Err(unavailable) = account.eligible(actor.id())
            {
                // A former collaborator may retain an old grant. A downgrade
                // remains possible but cannot confer any additional access,
                // even if the historical schema contains duplicate grants.
                if create {
                    return Err(unavailable);
                }
                let levels: Vec<i64> = sqlx::query_scalar(
                    "SELECT permission::bigint FROM users_projects
                     WHERE project_id=$1 AND user_id=$2 ORDER BY id FOR UPDATE",
                )
                .bind(p)
                .bind(uid)
                .fetch_all(&mut *db)
                .await?;
                if levels.is_empty() || levels.iter().any(|&old| permission >= old) {
                    return Err(unavailable);
                }
            }
            let owner: i64 = sqlx::query_scalar("SELECT owner_id FROM projects WHERE id=$1")
                .bind(p)
                .fetch_one(&mut *db)
                .await?;
            if owner == uid && create {
                return Err(USER_EXISTS);
            }
            (
                Roster::Users,
                uid,
                USER_EXISTS,
                NO_USER,
                json!({"username":name}),
            )
        }
        Recipient::Team(team) => {
            allowed_team(db, *team, actor.id(), create).await?;
            (
                Roster::Teams,
                *team,
                TEAM_EXISTS,
                NO_TEAM,
                json!({"team_id":team}),
            )
        }
    };
    if let Some(headers) = headers {
        roster.check(db, p, id, headers).await?;
    }
    let (table, key) = roster.columns();
    let event = create.then_some(match &recipient {
        Recipient::User(_) => Activity::SharedWithUser {
            project: p.0,
            user: id,
        },
        Recipient::Team(_) => Activity::SharedWithTeam {
            project: p.0,
            team: id,
        },
    });
    // Only the two table/key constants above can reach the statement text.
    let condition = format!("project_id=$1 AND {key}=$2");
    let now = Utc::now().naive_utc();
    let result = if matches!(change, Change::Revoke) {
        let deleted = sqlx::QueryBuilder::<sqlx::Postgres>::new("DELETE FROM ")
            .push(table)
            .push(" WHERE ")
            .push(condition)
            .build()
            .bind(p)
            .bind(id)
            .execute(&mut *db)
            .await?;
        if deleted.rows_affected() == 0 {
            return Err(missing);
        }
        let users = match recipient {
            Recipient::User(_) => vec![id],
            Recipient::Team(team) => member_ids(db, team).await?,
        };
        cleanup(db, &users, &[p.0]).await?;
        StatusCode::NO_CONTENT.into_response()
    } else {
        let mut sql = sqlx::QueryBuilder::<sqlx::Postgres>::new("");
        let status = if create {
            sql.push("INSERT INTO ")
                .push(table)
                .push("(project_id,")
                .push(key)
                .push(
                    ",permission,created,updated)
                  SELECT $1,$2,$3,$4,$4 WHERE NOT EXISTS(SELECT FROM ",
                )
                .push(table)
                .push(" WHERE ")
                .push(condition)
                .push(')');
            StatusCode::CREATED
        } else {
            sql.push("UPDATE ").push(table)
                .push(" SET permission=$3,updated=GREATEST($4,updated + INTERVAL '1 microsecond') WHERE ")
                .push(condition);
            StatusCode::OK
        };
        let row: Option<(i64, NaiveDateTime, NaiveDateTime)> = sql
            .push(" RETURNING id,created,updated")
            .build_query_as()
            .bind(p)
            .bind(id)
            .bind(permission)
            .bind(now)
            .fetch_optional(&mut *db)
            .await?;
        let (key, created, updated) = row.ok_or(if create { duplicate } else { missing })?;
        body["id"] = key.into();
        body["permission"] = permission.into();
        body["created"] = stamp(Some(created)).into();
        body["updated"] = stamp(Some(updated)).into();
        (status, Json(body)).into_response()
    };
    sqlx::query("UPDATE projects SET updated=$2 WHERE id=$1")
        .bind(p)
        .bind(now)
        .execute(&mut *db)
        .await?;
    Ok((result, event))
}
