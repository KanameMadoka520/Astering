use crate::{
    Actor, Application, Problem, Result,
    access::{AccountActor, Activity, ProjectId, SharedActor, Subject, ViewId},
    query::{Page, stamp},
};
use axum::{
    Json, Router,
    extract::{Path, RawQuery, State},
    response::{IntoResponse, Response},
    routing::get,
};
use serde_json::{Value, json};
use sqlx::{PgConnection, Row};

pub(crate) mod agent;
mod announcement;
mod duplicate;
pub(crate) mod edit;
mod eraser;
pub(crate) mod favorites;
mod history;
mod layouts;
pub(crate) use layouts::{ArchiveView, archive_view};
pub(crate) mod order;
mod timeline;
mod tree;

// HTTP optional filters arrive as strings. The agent calls the same readers
// with typed JSON values and must not turn a numeric project scope into None.
fn optional_filter<'de, D, T>(d: D) -> std::result::Result<Option<T>, D::Error>
where
    D: serde::Deserializer<'de>,
    T: serde::de::DeserializeOwned + std::str::FromStr,
{
    use serde::Deserialize;
    match Value::deserialize(d)? {
        Value::Null => Ok(None),
        Value::String(s) if s.is_empty() => Ok(None),
        Value::String(s) => s
            .parse()
            .map(Some)
            .map_err(|_| serde::de::Error::custom("invalid filter")),
        other => serde_json::from_value(other)
            .map(Some)
            .map_err(serde::de::Error::custom),
    }
}

// .81 uses Go's ParseBool forms and ignores empty optional parameters.
fn flag(value: &str) -> Option<bool> {
    match value {
        "true" | "True" | "TRUE" | "t" | "T" | "1" => Some(true),
        "" | "false" | "False" | "FALSE" | "f" | "F" | "0" => Some(false),
        _ => None,
    }
}

pub fn routes() -> Router<Application> {
    Router::new()
        .merge(order::routes())
        .route(
            "/projects/{project}/duplicate",
            axum::routing::post(duplicate::copy),
        )
        .route("/projects", get(list).post(edit::create))
        .route(
            "/projects/{project}",
            get(read)
                .patch(edit::patch)
                .put(edit::replace)
                .delete(eraser::remove),
        )
        .route(
            "/projects/{project}/announcement",
            get(announcement::read)
                .put(announcement::put)
                .patch(announcement::patch),
        )
        .route("/projects/{project}/deletion-preview", get(eraser::preview))
        .route("/projects/history", get(history::read))
        .route("/projects/timeline", get(timeline::read))
        .route(
            "/projects/{project}/completion",
            axum::routing::post(edit::complete),
        )
        .route(
            "/projects/{project}/views",
            get(views).post(layouts::create),
        )
        .route(
            "/projects/{project}/views/{view}",
            get(view)
                .put(layouts::put)
                .patch(layouts::patch)
                .delete(layouts::delete),
        )
}

const PROJECTS: &str = r#"
SELECT p.id,p.title,coalesce(p.description,'') description,
 coalesce(p.identifier,'') identifier,coalesce(p.hex_color,'') hex_color,p.owner_id,
 coalesce(p.parent_project_id,0) parent_project_id,p.is_archived,p.is_completed,p.completed_at,
 coalesce(p.position,0) AS position,coalesce(p.background_blur_hash,'') blur,
 coalesce(p.background_file_id,0) AS file_id,
 CASE WHEN p.background_file_id>0 THEN COALESCE(
   (SELECT jsonb_build_object('id',s.id,'unsplash_id',s.unsplash_id,'author',s.author,'author_name',s.author_name)
    FROM unsplash_photos s WHERE s.file_id=p.background_file_id ORDER BY s.id LIMIT 1),
   '{"Type":"upload"}'::jsonb) END background,
 p.created,p.updated, u.username,coalesce(u.name,'') owner_name,u.created AS owner_created,u.updated AS owner_updated,
 EXISTS(SELECT 1 FROM favorites WHERE user_id=$1 AND entity_id=p.id AND kind=2) AS favorite
FROM projects p JOIN users u ON p.owner_id=u.id
WHERE p.id=ANY($2) AND ($3 OR NOT p.is_archived)
 AND ($4='' OR p.title ILIKE '%' || $4 || '%')
ORDER BY p.position,p.id LIMIT $5 OFFSET $6"#;

pub(crate) async fn fetch_views(db: &mut PgConnection, ids: &[i64]) -> Result<Vec<Value>> {
    sqlx::query("SELECT * FROM project_views WHERE project_id=ANY($1) ORDER BY project_id,position,id")
    .bind(ids).fetch_all(db).await?.iter().map(|r|{
        let kind=match r.try_get::<i32,_>("view_kind")? {
            0=>"list",1=>"gantt",2=>"table",3=>"kanban",_=>return Err(Problem::unsupported())
        };
        let mode=match r.try_get::<Option<i32>,_>("bucket_configuration_mode")?.unwrap_or_default() {
            0=>"none",1=>"manual",2=>"filter",_=>return Err(Problem::unsupported())
        };
        Ok(json!({
            "id":r.try_get::<i64,_>("id")?, "project_id":r.try_get::<i64,_>("project_id")?,
            "title":r.try_get::<String,_>("title")?,"position":r.try_get::<Option<f64>,_>("position")?.unwrap_or_default(),
            "view_kind":kind,"bucket_configuration_mode":mode,
            "filter":r.try_get::<Option<Value>,_>("filter")?,
            "bucket_configuration":r.try_get::<Option<Value>,_>("bucket_configuration")?,
            "default_bucket_id":r.try_get::<Option<i64>,_>("default_bucket_id")?.unwrap_or_default(),
            "done_bucket_id":r.try_get::<Option<i64>,_>("done_bucket_id")?.unwrap_or_default(),
            "created":stamp(r.try_get("created")?), "updated":stamp(r.try_get("updated")?)
        }))
    }).collect()
}

async fn list(
    headers: axum::http::HeaderMap,
    State(app): State<Application>,
    actor: SharedActor,
    RawQuery(q): RawQuery,
) -> Result<Json<Value>> {
    let page = Page::parse(q.as_deref(), app.0.page_max)?;
    if !matches!(page.get("expand"), "" | "permissions") {
        return Err(Problem::invalid());
    }
    // .81 attaches all virtual projects to every page. New clients can
    // request a bounded stream, as internal tool consumers already do.
    let bounded = headers
        .get("x-astering-catalog")
        .is_some_and(|v| v == "paged");
    Ok(projection(&app, &actor, None, page, bounded).await?.0)
}
async fn read(
    State(app): State<Application>,
    actor: SharedActor,
    Path(pid): Path<ProjectId>,
    headers: axum::http::HeaderMap,
) -> Result<Response> {
    let (body, tag) = projection(&app, &actor, Some(pid), Page::parse(None, 1)?, true).await?;
    let mut res = crate::query::conditional(&headers, body)?;
    if let Some(tag) = tag {
        app.0.drive.expose_background_tag(res.headers_mut(), tag)?;
    }
    Ok(res)
}

pub(crate) async fn background_response(
    app: &Application,
    actor: &dyn Subject,
    id: ProjectId,
) -> Result<Response> {
    let (body, tag) = projection(app, actor, Some(id), Page::parse(None, 1)?, true).await?;
    project_response(app, app.envelope("Project", body.0), tag)
}

fn project_response(app: &Application, body: Json<Value>, tag: Option<String>) -> Result<Response> {
    let mut response = body.into_response();
    if let Some(tag) = tag {
        app.0
            .drive
            .expose_background_tag(response.headers_mut(), tag)?;
    }
    Ok(response)
}

pub async fn projects(
    app: &Application,
    actor: &dyn Subject,
    target: Option<ProjectId>,
    page: Page,
) -> Result<Json<Value>> {
    Ok(projection(app, actor, target, page, true).await?.0)
}

async fn projection(
    app: &Application,
    actor: &dyn Subject,
    target: Option<ProjectId>,
    page: Page,
    bounded: bool,
) -> Result<(Json<Value>, Option<String>)> {
    if let Some(id) = target
        && id.0 < -1
    {
        return Ok((crate::filters::project(app, actor, id).await?, None));
    }
    let (mut tx, scope) = app.snapshot(actor).await?;
    if target == Some(ProjectId(-1)) {
        let project = favorites::project(&mut tx, actor, true, true)
            .await?
            .ok_or_else(Problem::denied)?;
        tx.commit().await?;
        return Ok((app.envelope("ProjectReadBody", project), None));
    }
    let ids = match target {
        Some(id) => {
            scope.read_one(id)?;
            vec![id.0]
        }
        None => scope.ids(),
    };
    let archived =
        target.is_some() || flag(page.get("is_archived")).ok_or_else(Problem::invalid)?;
    let search = page.get("q");
    let rows = sqlx::query(PROJECTS)
        .bind(actor.id())
        .bind(&ids)
        .bind(archived)
        .bind(search)
        .bind(page.size)
        .bind(page.offset)
        .fetch_all(&mut *tx)
        .await?;
    let mut total: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM projects WHERE id=ANY($1) AND ($2 OR NOT is_archived)
        AND ($3='' OR title ILIKE '%' || $3 || '%')",
    )
    .bind(&ids)
    .bind(archived)
    .bind(search)
    .fetch_one(&mut *tx)
    .await?;
    let mut projects = Vec::new();
    let mut tag = None;
    let mut page_ids = Vec::new();
    for r in rows {
        let id = r.try_get::<i64, _>("id")?;
        page_ids.push(id);
        if target.is_some() && app.0.drive.backgrounds_enabled() {
            tag = Some(
                app.0
                    .drive
                    .background_tag(id, r.try_get("file_id")?, r.try_get("blur")?),
            );
        }
        projects.push(json!({
            "id":id,"title":r.try_get::<String,_>("title")?,"description":r.try_get::<String,_>("description")?,
            "identifier":r.try_get::<String,_>("identifier")?,"hex_color":r.try_get::<String,_>("hex_color")?,
            "parent_project_id":r.try_get::<i64,_>("parent_project_id")?,
            "owner":{"id":r.try_get::<i64,_>("owner_id")?,"username":r.try_get::<String,_>("username")?,
             "name":r.try_get::<String,_>("owner_name")?,"created":stamp(r.try_get("owner_created")?),"updated":stamp(r.try_get("owner_updated")?)},
            "is_archived":r.try_get::<bool,_>("is_archived")?,"is_completed":r.try_get::<bool,_>("is_completed")?,
            "completed_at":stamp(r.try_get("completed_at")?), "background_information":r.try_get::<Option<Value>,_>("background")?,
            "background_blur_hash":r.try_get::<String,_>("blur")?,"is_favorite":r.try_get::<bool,_>("favorite")?,
            "position":r.try_get::<f64,_>("position")?,
            "created":stamp(r.try_get("created")?), "updated":stamp(r.try_get("updated")?)
        }));
    }
    let mut favorite = None;
    if target.is_none() && actor.human().is_some() {
        if !bounded || page.number == 1 {
            favorite = favorites::project(&mut tx, actor, false, page.has("expand", "permissions"))
                .await?;
        }
        // Filter projections follow real projects in the same page stream.
        // Count them even when a page happens to be full of real projects.
        let skip = if bounded {
            (page.offset - total).max(0)
        } else {
            0
        };
        let room = bounded.then_some(page.size - projects.len() as i64);
        if bounded {
            total += sqlx::query_scalar::<_, i64>(
                "SELECT count(*) FROM saved_filters WHERE owner_id=$1
            AND ($2='' OR title ILIKE '%' || $2 || '%')",
            )
            .bind(actor.id())
            .bind(search)
            .fetch_one(&mut *tx)
            .await?;
        }
        let filters=sqlx::query("SELECT -f.id-1 AS id, f.title, f.created, f.updated,coalesce(f.description,'') description,f.is_favorite,u.username,coalesce(u.name,'') AS name
           FROM saved_filters f JOIN users u ON f.owner_id=u.id WHERE f.owner_id=$1
           AND ($2='' OR f.title ILIKE '%' || $2 || '%') ORDER BY f.id LIMIT $3 OFFSET $4")
           .bind(actor.id()).bind(search).bind(room).bind(skip).fetch_all(&mut *tx).await?;
        for r in filters {
            let id = r.try_get::<i64, _>("id")?;
            page_ids.push(id);
            projects.push(json!({"id":id,"title":r.try_get::<String,_>("title")?,"description":r.try_get::<String,_>("description")?,
             "identifier":"","hex_color":"","parent_project_id":0,"is_archived":false,"is_completed":false,
             "background_information":null,"background_blur_hash":"","position":0,"completed_at":stamp(None),
             "created":stamp(r.try_get("created")?),"updated":stamp(r.try_get("updated")?),"is_favorite":r.try_get::<bool,_>("is_favorite")?,
             "owner":{"id":actor.id(),"username":r.try_get::<String,_>("username")?,"name":r.try_get::<String,_>("name")?,"created":stamp(None),"updated":stamp(None)}}));
        }
    }
    let mut all_views = std::collections::BTreeMap::<i64, Vec<Value>>::new();
    for v in fetch_views(&mut tx, &page_ids).await? {
        all_views
            .entry(v["project_id"].as_i64().ok_or_else(Problem::invalid)?)
            .or_default()
            .push(v);
    }
    let mut subscriptions =
        crate::notifications::subscriptions::projects(&mut tx, actor.id(), &page_ids).await?;
    tx.commit().await?;
    for (item, id) in projects.iter_mut().zip(page_ids) {
        if let Some(sub) = subscriptions.remove(&id) {
            item["subscription"] = sub;
        }
        item["views"] = all_views.remove(&id).unwrap_or_default().into();
        item["max_permission"] = if target.is_some() || page.has("expand", "permissions") {
            if id < 0 {
                2.into()
            } else {
                scope.permission(ProjectId(id))?.into()
            }
        } else {
            Value::Null
        };
    }
    if target.is_some() {
        return Ok((
            app.envelope(
                "ProjectReadBody",
                projects.pop().ok_or_else(Problem::denied)?,
            ),
            tag,
        ));
    }
    if let Some(item) = favorite {
        let index = projects
            .iter()
            .position(|row| row["id"].as_i64().is_some_and(|id| id < 0))
            .unwrap_or(projects.len());
        projects.insert(index, item);
    }
    Ok((
        page.response(app, "PaginatedProject", projects, total),
        None,
    ))
}

async fn views(
    legacy: Option<axum::Extension<crate::legacy::ViewCollection>>,
    State(app): State<Application>,
    actor: SharedActor,
    Path(p): Path<ProjectId>,
    RawQuery(q): RawQuery,
) -> Result<Json<Value>> {
    let page = Page::parse(q.as_deref(), app.0.page_max)?;
    let (mut tx, scope) = app.snapshot(&actor).await?;
    if p.0 == -1 && actor.human().is_some() {
        // The three built-in views are part of the virtual project. The
        // persisted view collection is empty, as it is in .81.
        tx.commit().await?;
        return Ok(page.response(&app, "PaginatedProjectView", vec![], 0));
    }
    if p.0 < -1 {
        crate::filters::rule(&mut tx, &actor, p).await?;
    } else {
        scope.permission(p)?;
    }
    let items = fetch_views(&mut tx, &[p.0]).await?;
    tx.commit().await?;
    let total = items.len() as i64;
    if legacy.is_some() {
        return Ok(page.response(&app, "PaginatedProjectView", items, total));
    }
    let items = items
        .into_iter()
        .skip(page.offset as usize)
        .take(page.size as usize)
        .collect();
    Ok(page.response(&app, "PaginatedProjectView", items, total))
}

async fn view(
    State(app): State<Application>,
    actor: SharedActor,
    Path((p, v)): Path<(ProjectId, ViewId)>,
) -> Result<Json<Value>> {
    let (mut tx, scope) = app.snapshot(&actor).await?;
    if p.0 == -1 && actor.human().is_some() {
        let mut item = favorites::view(v)?;
        item["max_permission"] = 0.into();
        tx.commit().await?;
        return Ok(app.envelope("ProjectViewReadBody", item));
    }
    let role = if p.0 < -1 {
        crate::filters::rule(&mut tx, &actor, p).await?;
        2
    } else {
        scope.read_one(p)?
    };
    let mut item = fetch_views(&mut tx, &[p.0])
        .await?
        .into_iter()
        .find(|row| row["id"] == v.0)
        .ok_or_else(Problem::no_view)?;
    tx.commit().await?;
    item["max_permission"] = role.into();
    Ok(app.envelope("ProjectViewReadBody", item))
}
