//! Saved filters are private projections over the caller's current projects.
//! The negative project number is a view key only. It never grants access to
//! a task and is never inserted into the real project permission map.
use crate::{
    Application, Problem, Result,
    access::{Access, AccountActor, ProjectId, Subject, ViewId},
    query::{Page, conditional, stamp},
    tasks::{self, filter},
};
use axum::{
    Json, Router,
    extract::{Path, State},
    http::{HeaderMap, StatusCode},
    response::Response,
    routing::{get, post},
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sqlx::{PgConnection, Postgres, QueryBuilder, Row};
mod placement;

pub fn routes() -> Router<Application> {
    Router::new().route("/filters", post(create)).route(
        "/filters/{filter}",
        get(read).put(put).patch(patch).delete(remove),
    )
}

fn missing() -> Problem {
    Problem::Request(
        StatusCode::NOT_FOUND,
        11001,
        "This saved filter does not exist.",
    )
}
pub(crate) fn from_project(p: ProjectId) -> Result<i64> {
    if p.0 >= -1 {
        return Err(missing());
    }
    Ok(-(p.0 + 1))
}
fn virtual_id(id: i64) -> Result<i64> {
    if id <= 0 {
        return Err(missing());
    }
    Ok(-id - 1)
}

#[derive(Default, Serialize, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub(crate) struct Rule {
    s: String,
    sort_by: Option<Vec<String>>,
    order_by: Option<Vec<String>>,
    pub(crate) filter: String,
    filter_include_nulls: bool,
}
impl Rule {
    pub(crate) fn defaults(&self, page: &mut Page) {
        if !page.params.contains_key("sort_by") {
            if let Some(keys) = &self.sort_by {
                page.params.insert("sort_by".into(), keys.clone());
            }
            if let Some(order) = &self.order_by {
                page.params
                    .entry("order_by".into())
                    .or_insert_with(|| order.clone());
            }
        }
    }
    pub(crate) fn apply(
        &self,
        q: &mut QueryBuilder<'static, Postgres>,
        view: Option<ViewId>,
        zone: &str,
    ) -> Result<()> {
        filter::search(q, &self.s);
        filter::add(
            q,
            &self.filter,
            self.filter_include_nulls,
            view.map(|v| v.0),
            zone,
        )
    }
}
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Fields {
    title: String,
    #[serde(default)]
    description: String,
    #[serde(deserialize_with = "crate::object::named")]
    filters: Rule,
    #[serde(default)]
    is_favorite: bool,
}
impl Fields {
    async fn parse(mut body: Value) -> Result<Self> {
        let obj = body.as_object_mut().ok_or_else(Problem::invalid)?;
        for field in [
            "$schema",
            "id",
            "created",
            "updated",
            "owner",
            "max_permission",
        ] {
            obj.remove(field);
        }
        let mut f: Fields = serde_json::from_value(body).map_err(|_| {
            Problem::Request(
                StatusCode::UNPROCESSABLE_ENTITY,
                2002,
                "Invalid filter fields.",
            )
        })?;
        if f.title.trim().is_empty()
            || f.title.chars().count() > 250
            || f.title.contains('\0')
            || f.filters.s.len() > 4096
            || f.filters.s.contains('\0')
        {
            return Err(Problem::invalid());
        }
        let mut page = Page::parse(None, 1)?;
        f.filters.defaults(&mut page);
        filter::sort(&page, true)?;
        let mut validation = QueryBuilder::new("SELECT 1 WHERE true");
        f.filters
            .apply(&mut validation, Some(ViewId(1)), "UTC")
            .map_err(|_| {
                Problem::Request(
                    StatusCode::BAD_REQUEST,
                    4016,
                    "Invalid saved filter expression.",
                )
            })?;
        f.description = crate::mutations::clean(f.description).await?;
        Ok(f)
    }
}

async fn record(db: &mut PgConnection, uid: i64, id: i64, lock: bool) -> Result<Value> {
    let sql="SELECT f.id,f.title,coalesce(f.description,'') description,f.is_favorite,f.filters,
        f.created,f.updated,f.owner_id,u.username,coalesce(u.name,'') name,u.created owner_created,u.updated owner_updated
        FROM saved_filters f JOIN users u ON u.id=f.owner_id WHERE f.id=$1";
    let query = if lock {
        format!("{sql} FOR UPDATE OF f")
    } else {
        sql.to_owned()
    };
    let r = sqlx::query(&query)
        .bind(id)
        .fetch_optional(db)
        .await?
        .ok_or_else(missing)?;
    if r.try_get::<i64, _>("owner_id")? != uid {
        return Err(Problem::denied());
    }
    Ok(
        json!({"id":id, "title":r.try_get::<String,_>("title")?,"description":r.try_get::<String,_>("description")?,
        "filters":r.try_get::<Value,_>("filters")?,"is_favorite":r.try_get::<bool,_>("is_favorite")?,
        "created":stamp(r.try_get("created")?), "updated":stamp(r.try_get("updated")?), "max_permission":2,
        "owner":{"id":uid,"name":r.try_get::<String,_>("name")?,"username":r.try_get::<String,_>("username")?,
        "created":stamp(r.try_get("owner_created")?), "updated":stamp(r.try_get("owner_updated")?)}}),
    )
}
pub(crate) async fn rule(db: &mut PgConnection, actor: &dyn Subject, p: ProjectId) -> Result<Rule> {
    let uid = actor.human().ok_or_else(Problem::denied)?.id();
    owned_rule(db, uid, p).await
}
// A scoped board credential has already passed its own exact route check.
// Keep the non-board reader above limited to interactive users.
pub(crate) async fn owned_rule(db: &mut PgConnection, uid: i64, p: ProjectId) -> Result<Rule> {
    let value = sqlx::query_scalar::<_, Value>(
        "SELECT filters FROM saved_filters WHERE id=$1 AND owner_id=$2",
    )
    .bind(from_project(p)?)
    .bind(uid)
    .fetch_optional(db)
    .await?
    .ok_or_else(Problem::denied)?;
    serde_json::from_value(value).map_err(|_| Problem::invalid())
}
pub(crate) async fn project(
    app: &Application,
    actor: &dyn Subject,
    p: ProjectId,
) -> Result<Json<Value>> {
    let uid = actor.human().ok_or_else(Problem::denied)?.id();
    let (mut tx, _) = app.snapshot(actor).await?;
    let mut item = record(&mut tx, uid, from_project(p)?, false).await?;
    let fields = item.as_object_mut().ok_or_else(Problem::invalid)?;
    fields.remove("filters");
    fields.insert("id".into(), p.0.into());
    fields.insert(
        "views".into(),
        crate::projects::fetch_views(&mut tx, &[p.0]).await?.into(),
    );
    fields.insert("parent_project_id".into(), 0.into());
    fields.insert("is_archived".into(), false.into());
    tx.commit().await?;
    Ok(app.envelope("ProjectReadBody", item))
}

async fn read(
    State(app): State<Application>,
    actor: AccountActor,
    Path(id): Path<i64>,
    headers: HeaderMap,
) -> Result<Response> {
    let (mut tx, _) = app.snapshot(&actor).await?;
    let item = record(&mut tx, actor.id(), id, false).await?;
    tx.commit().await?;
    conditional(&headers, app.envelope("SavedFilterReadBody", item))
}
async fn create(
    State(app): State<Application>,
    actor: AccountActor,
    crate::markup::Payload(body): crate::markup::Payload<Value>,
) -> Result<(StatusCode, Json<Value>)> {
    Ok((StatusCode::CREATED, save(app, actor, None, body).await?))
}
async fn put(
    State(app): State<Application>,
    actor: AccountActor,
    Path(id): Path<i64>,
    crate::markup::Payload(body): crate::markup::Payload<Value>,
) -> Result<Json<Value>> {
    save(app, actor, Some((id, false)), body).await
}
async fn patch(
    State(app): State<Application>,
    actor: AccountActor,
    Path(id): Path<i64>,
    crate::markup::Patch(body): crate::markup::Patch,
) -> Result<Json<Value>> {
    save(app, actor, Some((id, true)), body).await
}
fn patched(mut doc: Value, body: Value) -> Result<Value> {
    if let Some(changes) = body.as_object() {
        if !changes.keys().all(|k| {
            matches!(
                k.as_str(),
                "title" | "description" | "is_favorite" | "filters"
            )
        }) {
            return Err(Problem::invalid());
        }
        let old = doc.clone();
        json_patch::merge(&mut doc, &body);
        if old == doc {
            return Err(Problem::unchanged());
        }
        return Ok(doc);
    }
    let ops = body
        .as_array()
        .filter(|v| !v.is_empty() && v.len() <= 64)
        .ok_or_else(Problem::invalid)?;
    for op in ops {
        let path = op["path"].as_str().ok_or_else(Problem::invalid)?;
        let verb = op["op"].as_str().ok_or_else(Problem::invalid)?;
        // A mutation must never reassign the owner or recursively copy the document.
        if !matches!(verb, "test" | "add" | "remove" | "replace")
            || !(matches!(
                path,
                "/title" | "/description" | "/is_favorite" | "/filters"
            ) || path.starts_with("/filters/")
                || verb == "test" && matches!(path, "/updated" | "/id"))
        {
            return Err(Problem::invalid());
        }
    }
    let changes = json_patch::Patch::deserialize(body).map_err(|_| Problem::invalid())?;
    json_patch::patch(&mut doc, &changes).map_err(|e| {
        if matches!(e.kind, json_patch::PatchErrorKind::TestFailed) {
            Problem::conflict()
        } else {
            Problem::invalid()
        }
    })?;
    Ok(doc)
}
async fn save(
    app: Application,
    actor: AccountActor,
    edit: Option<(i64, bool)>,
    mut body: Value,
) -> Result<Json<Value>> {
    let uid = actor.id();
    let mut tx = actor.begin(&app).await?;
    if let Some((id, patch)) = edit {
        let old = record(&mut tx, uid, id, true).await?;
        actor.revalidate(&mut tx).await?;
        if patch {
            body = patched(old, body)?;
        }
    }
    let id = store(&mut tx, &app, &actor, edit, body).await?;
    let mut data = record(&mut tx, uid, id, false).await?;
    tx.commit().await?;
    data.as_object_mut().unwrap().remove("max_permission");
    data["owner"] = Value::Null;
    Ok(app.envelope("SavedFilter", data))
}

/// Reuse exactly the normal parser, owner and placement logic. The archive
/// may not identify an existing filter to overwrite.
pub(crate) async fn imported(
    db: &mut PgConnection,
    app: &Application,
    actor: &dyn Subject,
    body: Value,
) -> Result<()> {
    store(db, app, actor, None, body).await.map(|_| ())
}
async fn store(
    db: &mut PgConnection,
    app: &Application,
    actor: &dyn Subject,
    edit: Option<(i64, bool)>,
    body: Value,
) -> Result<i64> {
    let uid = actor.id();
    let f = Fields::parse(body).await?;
    let value = json!(f.filters);
    let query = if edit.is_some() {
        "UPDATE saved_filters SET title=$2,description=$3,filters=$4,is_favorite=$5,updated=clock_timestamp()
         WHERE owner_id=$1 AND id=$6 RETURNING id,created"
    } else {
        "INSERT INTO saved_filters(owner_id,title,description,filters,is_favorite,created,updated)
         VALUES($1,$2,$3,$4,$5,now(),now()) RETURNING id,created"
    };
    let mut q = sqlx::query_as::<_, (i64, chrono::NaiveDateTime)>(query)
        .bind(uid)
        .bind(&f.title)
        .bind(&f.description)
        .bind(value)
        .bind(f.is_favorite);
    if let Some((id, _)) = edit {
        q = q.bind(id);
    }
    let (id, created) = q.fetch_one(&mut *db).await?;
    let p = virtual_id(id)?;
    if edit.is_none() {
        astering_project_core::initial_views(db, p, uid, None, created).await?
    }
    let zone = tasks::timezone(db, app, actor, "").await?;
    let access = Access::load(db, actor).await?;
    placement::sync(db, p, &f.filters, &zone, access.ids()).await?;

    Ok(id)
}
async fn remove(
    State(app): State<Application>,
    actor: AccountActor,
    Path(id): Path<i64>,
    headers: HeaderMap,
) -> Result<StatusCode> {
    let mut tx = actor.begin(&app).await?;
    let current = record(&mut tx, actor.id(), id, true).await?;
    if let Some(version) = headers.get("x-astering-filter-updated")
        && version.to_str().ok() != current["updated"].as_str()
    {
        return Err(Problem::conflict());
    }
    placement::remove(&mut tx, virtual_id(id)?).await?;
    sqlx::query("DELETE FROM saved_filters WHERE owner_id=$1 AND id=$2")
        .bind(actor.id())
        .bind(id)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn negative_ids_and_reserved_favorites() {
        for n in [1, 34, i64::MAX] {
            assert_eq!(from_project(ProjectId(virtual_id(n).unwrap())).unwrap(), n);
        }
        for n in [0, -1, 1] {
            assert!(from_project(ProjectId(n)).is_err())
        }
    }
    #[test]
    fn owner_is_immutable_and_old_revision_is_rejected() {
        let doc = json!({"owner":{"id":4},"updated":"v2","filters":{"sort_by":["id"]}});
        assert!(
            patched(
                doc.clone(),
                json!([{"op":"replace","path":"/owner/id","value":2}])
            )
            .is_err()
        );
        assert!(matches!(
            patched(
                doc.clone(),
                json!([{"op":"test","path":"/updated","value":"v1"}])
            ),
            Err(Problem::Request(StatusCode::CONFLICT, ..))
        ));
        let item = patched(
            doc,
            json!([{"op":"add","path":"/filters/sort_by/-","value":"title"}]),
        )
        .unwrap();
        assert_eq!(item["filters"]["sort_by"], json!(["id", "title"]));
    }
}
