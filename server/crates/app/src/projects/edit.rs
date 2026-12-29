use super::*;
use crate::mutations::{clean, color_valid};
use crate::object::NamedJson;
use axum::http::StatusCode;
use serde::Deserialize;

#[derive(Default, Deserialize, PartialEq)]
#[serde(default, deny_unknown_fields)]
pub(super) struct Fields {
    title: String,
    description: String,
    identifier: String,
    hex_color: String,
    is_archived: bool,
    is_favorite: bool,
    parent_project_id: Option<i64>,
    position: f64,
}

impl Fields {
    // .81 clients can send a read response back to PUT. Server-owned fields
    // never take part in the write, including the identity and completion.
    fn from_request(mut value: Value) -> Result<Self> {
        let body = value.as_object_mut().ok_or_else(Problem::invalid)?;
        for key in [
            "$schema",
            "id",
            "owner",
            "max_permission",
            "subscription",
            "views",
            "created",
            "updated",
            "is_completed",
            "completed_at",
            "background_information",
            "background_blur_hash",
        ] {
            body.remove(key);
        }
        serde_json::from_value(value).map_err(|_| Problem::invalid())
    }

    pub(super) async fn validate(&mut self) -> Result<()> {
        self.identifier = self.identifier.to_uppercase();
        self.hex_color = self
            .hex_color
            .strip_prefix('#')
            .unwrap_or(&self.hex_color)
            .to_string();
        if self.title.chars().count() > 250
            || self.title.contains('\0')
            || self.identifier.chars().count() > 10
            || self.identifier.contains('\0')
            || self.hex_color.chars().count() > 7
            || !self.position.is_finite()
        {
            return Err(Problem::invalid());
        }
        if self.title.trim().is_empty() || !color_valid(&self.hex_color) {
            return Err(Problem::Request(
                StatusCode::UNPROCESSABLE_ENTITY,
                2002,
                "Enter a project title and a valid color.",
            ));
        }
        if self.parent_project_id.is_some_and(|id| id < 0) {
            return Err(Problem::Request(
                StatusCode::PRECONDITION_FAILED,
                3009,
                "Invalid parent project.",
            ));
        }
        self.description = clean(std::mem::take(&mut self.description)).await?;
        Ok(())
    }
}

/// Two archives can name the same projects in opposite parent/child order.
/// Reserve their distinct keys in the lock manager's order before writing
/// either tree. Keep the per-insert existence check in a fresh statement.
pub(crate) async fn reserve_import_codes(
    db: &mut PgConnection,
    projects: &[crate::imports::sources::Project],
) -> Result<()> {
    let codes = projects
        .iter()
        .filter(|p| !p.identifier.is_empty())
        .map(|p| p.identifier.to_uppercase())
        .collect::<Vec<_>>();
    if codes.len() < 2 {
        return Ok(());
    }
    if codes
        .iter()
        .any(|c| c.contains('\0') || c.chars().count() > 10)
    {
        return Err(Problem::invalid());
    }
    sqlx::query("SELECT pg_advisory_xact_lock(153, code) FROM
        (SELECT DISTINCT hashtext(name) AS code FROM unnest($1::text[]) AS u(name) ORDER BY code) ordered")
        .bind(codes).execute(db).await?;
    Ok(())
}

async fn identifier(conn: &mut PgConnection, value: &str, id: i64) -> Result<()> {
    if value.is_empty() {
        return Ok(());
    }
    // .81 allows multiple empty codes. Serialize only conflicting non-empty codes.
    sqlx::query("SELECT pg_advisory_xact_lock(153,hashtext($1))")
        .bind(value)
        .execute(&mut *conn)
        .await?;
    if sqlx::query_scalar::<_, bool>(
        "SELECT exists(SELECT 1 FROM projects WHERE identifier=$1 AND id<>$2)",
    )
    .bind(value)
    .bind(id)
    .fetch_one(conn)
    .await?
    {
        return Err(Problem::Request(
            StatusCode::BAD_REQUEST,
            3007,
            "A project with this identifier already exists.",
        ));
    }
    Ok(())
}
async fn favorite(
    conn: &mut PgConnection,
    id: ProjectId,
    actor: &dyn Subject,
    enabled: bool,
) -> Result<()> {
    let sql = if enabled {
        "INSERT INTO favorites(entity_id,user_id,kind) VALUES($1,$2,2) ON CONFLICT DO NOTHING"
    } else {
        "DELETE FROM favorites WHERE entity_id=$1 AND user_id=$2 AND kind=2"
    };
    sqlx::query(sql)
        .bind(id)
        .bind(actor.id())
        .execute(conn)
        .await?;
    Ok(())
}
pub(super) async fn response(
    app: &Application,
    actor: &dyn Subject,
    id: ProjectId,
) -> Result<Json<Value>> {
    let Json(mut data) = projects(app, actor, Some(id), Page::parse(None, 1)?).await?;
    data["max_permission"] = Value::Null;
    Ok(app.envelope("Project", data))
}
pub(super) async fn init_tree(
    db: &mut PgConnection,
    id: ProjectId,
    parent: Option<i64>,
) -> Result<()> {
    sqlx::query("WITH roots AS (
        INSERT INTO project_ancestors(ancestor_id,project_id,depth)
        SELECT $1::bigint,$1,0 UNION ALL SELECT ancestor_id,$1,depth+1 FROM project_ancestors WHERE project_id=$2),
        counters AS (INSERT INTO project_task_counters(project_id,last_index) VALUES ($1,0))
        UPDATE projects SET position=id*65536.0 WHERE id=$1 AND position=0")
        .bind(id).bind(parent).execute(db).await?;
    Ok(())
}
pub(super) async fn create(
    State(app): State<Application>,
    actor: AccountActor,
    crate::markup::Payload(value): crate::markup::Payload<Value>,
) -> Result<(StatusCode, Json<Value>)> {
    let mut f = Fields::from_request(value)?;
    f.validate().await?;
    let parent = f.parent_project_id.filter(|id| *id > 0);
    let mut tx = match parent {
        Some(id) => app.write(&actor, ProjectId(id)).await?,
        None => actor.begin(&app).await?,
    };
    let id = insert(&mut tx, &actor, f, parent).await?;
    actor.revalidate(&mut tx).await?;
    tx.commit().await?;
    audit_created(&app, &actor, id);
    Ok((StatusCode::CREATED, response(&app, &actor, id).await?))
}

/// Import jobs may name only a parent created earlier in this same
/// transaction. They never accept an existing database ID from an export.
pub(crate) async fn imported(
    db: &mut PgConnection,
    actor: &dyn Subject,
    project: &mut crate::imports::sources::Project,
    parent: Option<i64>,
    reserved_project: Option<i64>,
) -> Result<ProjectId> {
    let mut fields = Fields {
        title: std::mem::take(&mut project.title),
        identifier: std::mem::take(&mut project.identifier),
        position: project.position,
        description: std::mem::take(&mut project.description),
        hex_color: std::mem::take(&mut project.hex_color),
        is_archived: project.archived,
        is_favorite: project.favorite,
        ..Fields::default()
    };
    fields.validate().await?;
    // The target may be the instance that issued the backup. Only the
    // imported copy drops a conflicting abbreviation, never its owner.
    match identifier(db, &fields.identifier, 0).await {
        Err(Problem::Request(StatusCode::BAD_REQUEST, 3007, _)) => fields.identifier.clear(),
        other => other?,
    }
    let id = insert_checked(
        db,
        actor,
        fields,
        parent,
        !project.has_views(),
        reserved_project,
    )
    .await?;
    if project.created.is_some() || project.updated.is_some() || project.completed {
        // Never invent a historical completion date for a flag-only export.
        sqlx::query(
            "WITH restored AS (
            UPDATE projects SET created=coalesce($2,created),updated=coalesce($3,updated),
                is_completed=$4,completed_at=CASE WHEN $4 THEN $5::timestamp END
                WHERE id=$1 RETURNING id,completed_at)
            INSERT INTO project_lifecycle_events(project_id,kind,occurred_at)
            SELECT id,'completed',completed_at FROM restored WHERE completed_at IS NOT NULL",
        )
        .bind(id)
        .bind(project.created.map(|d| d.naive_utc()))
        .bind(project.updated.map(|d| d.naive_utc()))
        .bind(project.completed)
        .bind(project.completed_at.map(|d| d.naive_utc()))
        .execute(db)
        .await?;
    }
    Ok(id)
}

/// A bot may create projects for its human owner. It does not own the result,
/// and acquires access only through this explicit, revocable project grant.
/// Both users and the key were locked and checked in this transaction.
#[derive(Clone, Copy)]
pub(super) struct Creator {
    pub owner: i64,
    pub bot: Option<i64>,
}
impl Creator {
    pub(super) fn from_actor(actor: &dyn Subject) -> Self {
        if let crate::access::SubjectRef::Key(key) = actor.subject()
            && let Some(owner) = key.bot_owner_id()
        {
            return Self {
                owner,
                bot: Some(key.owner()),
            };
        }
        Self {
            owner: actor.id(),
            bot: None,
        }
    }

    pub(super) async fn grant(self, db: &mut PgConnection, project: ProjectId) -> Result<()> {
        if let Some(bot) = self.bot {
            sqlx::query(
                "INSERT INTO users_projects(project_id,user_id,permission,created,updated)
                  VALUES($1,$2,2,now(),now())",
            )
            .bind(project)
            .bind(bot)
            .execute(db)
            .await?;
        }
        Ok(())
    }
}

pub(super) fn audit_created(app: &Application, actor: &dyn Subject, id: ProjectId) {
    if let Some(user) = Creator::from_actor(actor).bot {
        app.audit(
            actor,
            Activity::SharedWithUser {
                project: id.0,
                user,
            },
        );
    }
    app.audit(actor, Activity::ProjectCreated(id.0));
}

pub(super) async fn insert(
    db: &mut PgConnection,
    actor: &dyn Subject,
    f: Fields,
    parent: Option<i64>,
) -> Result<ProjectId> {
    identifier(db, &f.identifier, 0).await?;
    insert_checked(db, actor, f, parent, true, None).await
}

async fn insert_checked(
    db: &mut PgConnection,
    actor: &dyn Subject,
    f: Fields,
    parent: Option<i64>,
    seed_views: bool,
    reserved_project: Option<i64>,
) -> Result<ProjectId> {
    let creator = Creator::from_actor(actor);
    let (id,at)=sqlx::query_as::<_,(ProjectId,chrono::NaiveDateTime)>("INSERT INTO projects(title,owner_id,description,identifier,hex_color,
         background_file_id,background_blur_hash,position,parent_project_id,is_archived,created,updated,id)
         VALUES ($1,$2,$3,$4,$5,0,'',$6,$7,$8,now(),now(),coalesce($9,nextval(pg_get_serial_sequence('projects','id')))) RETURNING id,created")
         .bind(f.title).bind(creator.owner).bind(f.description).bind(f.identifier).bind(f.hex_color)
         .bind(f.position).bind(parent).bind(f.is_archived).bind(reserved_project).fetch_one(&mut *db).await?;
    creator.grant(db, id).await?;
    init_tree(db, id, parent).await?;
    if parent.is_some() {
        crate::notifications::project(db, actor, id).await?;
    }
    if f.is_favorite {
        favorite(db, id, actor, true).await?;
    }
    if f.is_archived {
        sqlx::query("INSERT INTO project_lifecycle_events(project_id,kind,occurred_at) VALUES($1,'archived',now())")
            .bind(id).execute(&mut *db).await?;
    }
    if seed_views {
        let list = json!({"s":"","sort_by":null,"order_by":null,"filter":"done = false","filter_include_nulls":false});
        astering_project_core::initial_views(db, id.0, actor.id(), Some(list), at).await?;
    }
    Ok(id)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Completion {
    #[serde(default)]
    completed: bool,
}

pub(super) async fn complete(
    State(app): State<Application>,
    actor: AccountActor,
    Path(id): Path<ProjectId>,
    NamedJson(req): NamedJson<Completion>,
) -> Result<(StatusCode, Json<Value>)> {
    if id.0 < 1 {
        return Err(Problem::invalid());
    }
    let mut tx = completion_lock(&app, &actor, id).await?;
    complete_in(&mut tx, id, req.completed).await?;
    tx.commit().await?;
    Ok((StatusCode::CREATED, response(&app, &actor, id).await?))
}

pub(super) async fn completion_lock(
    app: &Application,
    actor: &AccountActor,
    id: ProjectId,
) -> Result<crate::access::Tx> {
    let mut tx = actor.begin(app).await?;
    for pass in 0..2 {
        if crate::access::Access::load(&mut tx, actor)
            .await?
            .permission(id)?
            != 2
        {
            return Err(Problem::denied());
        }
        if pass == 0 {
            sqlx::query("SELECT id FROM projects WHERE id IN (SELECT ancestor_id FROM project_ancestors WHERE project_id=$1) ORDER BY id FOR UPDATE")
               .bind(id).execute(&mut *tx).await?;
        }
    }
    actor.revalidate(&mut tx).await?;
    Ok(tx)
}
pub(super) async fn complete_in(
    db: &mut PgConnection,
    id: ProjectId,
    completed: bool,
) -> Result<()> {
    sqlx::query(
        "WITH changed AS (
       UPDATE projects SET is_completed=$2,completed_at=CASE WHEN $2 THEN now() END,updated=now()
       WHERE id=$1 AND is_completed<>$2 RETURNING id)
       INSERT INTO project_lifecycle_events(project_id,kind,occurred_at)
       SELECT id,CASE WHEN $2 THEN 'completed' ELSE 'reopened' END,now() FROM changed",
    )
    .bind(id)
    .bind(completed)
    .execute(db)
    .await?;
    Ok(())
}

pub(super) async fn patch(
    State(app): State<Application>,
    actor: AccountActor,
    Path(id): Path<ProjectId>,
    crate::markup::Patch(changes): crate::markup::Patch,
) -> Result<Json<Value>> {
    update(&app, &actor, id, Change::Patch(changes)).await
}

pub(super) async fn replace(
    State(app): State<Application>,
    actor: AccountActor,
    Path(id): Path<ProjectId>,
    crate::markup::Payload(value): crate::markup::Payload<Value>,
) -> Result<Json<Value>> {
    update(
        &app,
        &actor,
        id,
        Change::Replace(Fields::from_request(value)?),
    )
    .await
}

enum Change {
    Replace(Fields),
    Patch(Value),
    Agent(Value),
}

impl Change {
    // All hierarchy changes must declare their destination before taking locks.
    // Moving or copying an arbitrary field into the tree would bypass that plan.
    fn tree_target(&self) -> Result<Option<i64>> {
        let changes = match self {
            Self::Replace(fields) => return Ok(Some(fields.parent_project_id.unwrap_or_default())),
            Self::Agent(_) => return Ok(None),
            Self::Patch(value) => value,
        };
        if let Some(fields) = changes.as_object() {
            if let Some(parent) = fields.get("parent_project_id") {
                return Ok(Some(parent.as_i64().unwrap_or_default()));
            }
            return Ok(fields.contains_key("is_archived").then_some(0));
        }
        let mut target = None;
        for op in changes.as_array().ok_or_else(Problem::invalid)? {
            if op["op"] == "test" {
                continue;
            }
            let tree = |key: &str| {
                matches!(
                    op[key].as_str(),
                    Some("/parent_project_id" | "/is_archived")
                )
            };
            if matches!(op["op"].as_str(), Some("move" | "copy")) && (tree("path") || tree("from"))
            {
                return Err(Problem::invalid());
            }
            if op["path"] == "/parent_project_id" {
                target = Some(op["value"].as_i64().unwrap_or_default());
            } else if op["path"] == "/is_archived" && target.is_none() {
                target = Some(0);
            }
        }
        Ok(target)
    }
}

async fn update(
    app: &Application,
    actor: &AccountActor,
    id: ProjectId,
    changes: Change,
) -> Result<Json<Value>> {
    let target = changes.tree_target()?;
    let mut tx = match target {
        Some(parent) => tree::lock(app, actor, id, parent).await?,
        None => app.write(actor, id).await?,
    };
    update_in(&mut tx, actor, id, changes, target.is_some()).await?;
    tx.commit().await?;
    app.audit(actor, Activity::ProjectUpdated(id.0));
    response(app, actor, id).await
}

pub(super) async fn patch_in(
    db: &mut PgConnection,
    actor: &Actor,
    id: ProjectId,
    args: &Value,
) -> Result<()> {
    let mut fields = args.as_object().ok_or_else(Problem::invalid)?.clone();
    fields.remove("id");
    if fields.is_empty() {
        return Err(Problem::invalid());
    }
    if fields.keys().any(|key| {
        !matches!(
            key.as_str(),
            "title" | "identifier" | "description" | "hex_color" | "is_favorite"
        )
    }) {
        return Err(Problem::denied());
    }
    update_in(db, actor, id, Change::Agent(Value::Object(fields)), false).await
}

fn apply_patch(form: Value, mut changes: Value, id: ProjectId, updated: String) -> Result<Fields> {
    // GET clients use the id and timestamp as optimistic preconditions.
    // Check them under the same lock but never expose them as writable fields.
    if let Some(ops) = changes.as_array_mut() {
        for op in ops.iter() {
            if op["op"] == "test"
                && ((op["path"] == "/id" && op["value"] != id.0)
                    || (op["path"] == "/updated" && op["value"] != updated))
            {
                return Err(Problem::conflict());
            }
        }
        ops.retain(|op| {
            op["op"] != "test" || !matches!(op["path"].as_str(), Some("/id" | "/updated"))
        });
    }
    let next = crate::partial::scalar(form.clone(), changes)?;
    let fields = serde_json::from_value::<Fields>(next).map_err(|_| Problem::invalid())?;
    // A JSON integer position and the corresponding floating-point value
    // represent the same rank. Neither warrants a write or an audit event.
    if fields == serde_json::from_value::<Fields>(form).map_err(|_| Problem::invalid())? {
        return Err(Problem::unchanged());
    }
    Ok(fields)
}

async fn update_in(
    db: &mut PgConnection,
    actor: &dyn Subject,
    id: ProjectId,
    changes: Change,
    changes_tree: bool,
) -> Result<()> {
    let row=sqlx::query("SELECT to_jsonb(p) AS doc,p.updated,EXISTS(SELECT 1 FROM favorites WHERE entity_id=p.id AND kind=2 AND user_id=$2) AS star
        FROM projects p WHERE id=$1").bind(id).bind(actor.id()).fetch_one(&mut *db).await?;
    let doc: Value = row.try_get("doc")?;
    let parent = doc["parent_project_id"].as_i64().unwrap_or(0);
    let mut form = json!({"title":doc["title"],"hex_color":doc["hex_color"].as_str().unwrap_or_default(),
        "identifier":doc["identifier"].as_str().unwrap_or_default(),"position":doc["position"].as_f64().unwrap_or_default(),
        "description":doc["description"].as_str().unwrap_or_default(),"parent_project_id":parent,
        "is_archived":doc["is_archived"],"is_favorite":row.try_get::<bool,_>("star")?});
    let (mut f, description) = match changes {
        Change::Replace(fields) => {
            let description = !fields.description.is_empty();
            (fields, description)
        }
        Change::Patch(ops) => {
            let fields = apply_patch(form, ops, id, stamp(row.try_get("updated")?))?;
            let description =
                !fields.description.is_empty() && fields.description != doc["description"];
            (fields, description)
        }
        Change::Agent(values) => {
            let values = values.as_object().ok_or_else(Problem::invalid)?;
            for (key, value) in values {
                form[key] = value.clone();
            }
            (
                serde_json::from_value(form).map_err(|_| Problem::invalid())?,
                values.contains_key("description"),
            )
        }
    };
    if !description {
        f.description.clear()
    }
    f.validate().await?;
    if changes_tree {
        tree::apply(
            db,
            actor,
            id,
            (parent, f.parent_project_id.unwrap_or(parent)),
            (
                doc["is_archived"].as_bool().ok_or_else(Problem::invalid)?,
                f.is_archived,
            ),
        )
        .await?;
    }
    identifier(db, &f.identifier, id.0).await?;
    favorite(db, id, actor, f.is_favorite).await?;
    sqlx::query("UPDATE projects SET title=$2,identifier=$3,hex_color=$4,description=coalesce($5,description),position=$6,
        updated=now() WHERE id=$1").bind(id).bind(f.title).bind(f.identifier).bind(f.hex_color)
        .bind(description.then_some(f.description)).bind(f.position).execute(&mut *db).await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn protect_tree_during_copy_and_move() {
        for value in [
            json!([{"op":"copy","from":"/position","path":"/parent_project_id"}]),
            json!([{"op":"move","from":"/is_archived","path":"/is_favorite"}]),
        ] {
            assert!(Change::Patch(value).tree_target().is_err());
        }
        let edit = Change::Patch(json!([{"op":"test","path":"/parent_project_id","value":2},
            {"op":"replace","path":"/parent_project_id","value":3}]));
        assert_eq!(edit.tree_target().unwrap(), Some(3));
    }
}
