use super::*;
use crate::mutations::{Op, clean, color_valid};
use crate::object::NamedJson;
use axum::http::StatusCode;
use serde::Deserialize;

#[derive(Default, Deserialize)]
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
    pub(super) async fn validate(&mut self) -> Result<()> {
        self.identifier = self.identifier.to_uppercase();
        self.hex_color = self
            .hex_color
            .strip_prefix('#')
            .unwrap_or(&self.hex_color)
            .to_string();
        if self.title.trim().is_empty()
            || self.title.chars().count() > 250
            || self.title.contains('\0')
            || self.identifier.chars().count() > 10
            || self.identifier.contains('\0')
            || !color_valid(&self.hex_color)
            || !self.position.is_finite()
        {
            return Err(Problem::invalid());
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
    data.as_object_mut()
        .ok_or_else(Problem::invalid)?
        .remove("max_permission");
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
    crate::markup::Payload(mut f): crate::markup::Payload<Fields>,
) -> Result<(StatusCode, Json<Value>)> {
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
    title: String,
    description: String,
    hex_color: String,
    is_archived: bool,
    parent: Option<i64>,
) -> Result<ProjectId> {
    let mut fields = Fields {
        title,
        description,
        hex_color,
        is_archived,
        ..Fields::default()
    };
    fields.validate().await?;
    insert(db, actor, fields, parent).await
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
    let creator = Creator::from_actor(actor);
    let (id,at)=sqlx::query_as::<_,(ProjectId,chrono::NaiveDateTime)>("INSERT INTO projects(title,owner_id,description,identifier,hex_color,
         background_file_id,background_blur_hash,position,parent_project_id,is_archived,created,updated)
         VALUES ($1,$2,$3,$4,$5,0,'',$6,$7,$8,now(),now()) RETURNING id,created")
         .bind(f.title).bind(creator.owner).bind(f.description).bind(f.identifier).bind(f.hex_color)
         .bind(f.position).bind(parent).bind(f.is_archived).fetch_one(&mut *db).await?;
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
    let list = json!({"s":"","sort_by":null,"order_by":null,"filter":"done = false","filter_include_nulls":false});
    astering_project_core::initial_views(db, id.0, actor.id(), Some(list), at).await?;
    Ok(id)
}

#[derive(Deserialize)]
pub(super) struct Completion {
    completed: bool,
}

pub(super) async fn complete(
    State(app): State<Application>,
    actor: AccountActor,
    Path(id): Path<ProjectId>,
    NamedJson(req): NamedJson<Completion>,
) -> Result<(StatusCode, Json<Value>)> {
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
    crate::partial::Edits(ops): crate::partial::Edits,
) -> Result<Json<Value>> {
    if ops.is_empty() || ops.len() > 32 {
        return Err(Problem::invalid());
    }
    if let [op] = ops.as_slice()
        && op.path == "/is_favorite"
        && matches!(op.op.as_str(), "add" | "replace")
    {
        let mut tx = actor.begin(&app).await?;
        crate::access::Access::load(&mut tx, &actor)
            .await?
            .permission(id)?;
        favorite(
            &mut tx,
            id,
            &actor,
            op.value.as_bool().ok_or_else(Problem::invalid)?,
        )
        .await?;
        tx.commit().await?;
        return response(&app, &actor, id).await;
    }
    update(&app, &actor, id, None, ops).await
}

pub(super) async fn replace(
    State(app): State<Application>,
    actor: AccountActor,
    Path(id): Path<ProjectId>,
    crate::markup::Payload(fields): crate::markup::Payload<Fields>,
) -> Result<Json<Value>> {
    update(&app, &actor, id, Some(fields), Vec::new()).await
}

async fn update(
    app: &Application,
    actor: &AccountActor,
    id: ProjectId,
    fields: Option<Fields>,
    ops: Vec<Op>,
) -> Result<Json<Value>> {
    let target = fields
        .as_ref()
        .and_then(|f| f.parent_project_id)
        .or_else(|| {
            ops.iter()
                .rev()
                .find(|op| op.path == "/parent_project_id" && op.op != "test")
                .and_then(|op| op.value.as_i64())
        });
    let changes_tree = fields.is_some()
        || ops.iter().any(|op| {
            matches!(op.path.as_str(), "/is_archived" | "/parent_project_id") && op.op != "test"
        });
    let mut tx = if changes_tree {
        tree::lock(app, actor, id, target.unwrap_or_default()).await?
    } else {
        app.write(actor, id).await?
    };
    if let Some(text) = crate::mutations::description_edit(&ops)
        && sqlx::query_scalar::<_, bool>(
            "SELECT coalesce(description,'')=$2 FROM projects WHERE id=$1",
        )
        .bind(id)
        .bind(text)
        .fetch_one(&mut *tx)
        .await?
    {
        return Err(Problem::unchanged());
    }
    update_in(&mut tx, actor, id, fields, ops, changes_tree).await?;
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
    let mut ops = Vec::new();
    for (field, value) in args.as_object().ok_or_else(Problem::invalid)? {
        if field == "id" {
            continue;
        }
        if !matches!(
            field.as_str(),
            "title" | "identifier" | "description" | "hex_color" | "is_favorite"
        ) {
            return Err(Problem::denied());
        }
        ops.push(Op {
            op: "replace".into(),
            path: format!("/{field}"),
            value: value.clone(),
        });
    }
    if ops.is_empty() {
        return Err(Problem::invalid());
    }
    update_in(db, actor, id, None, ops, false).await
}
async fn update_in(
    db: &mut PgConnection,
    actor: &dyn Subject,
    id: ProjectId,
    fields: Option<Fields>,
    ops: Vec<Op>,
    changes_tree: bool,
) -> Result<()> {
    let row=sqlx::query("SELECT to_jsonb(p) AS doc,EXISTS(SELECT 1 FROM favorites WHERE entity_id=p.id AND kind=2 AND user_id=$2) AS star
        FROM projects p WHERE id=$1").bind(id).bind(actor.id()).fetch_one(&mut *db).await?;
    let doc: Value = row.try_get("doc")?;
    let parent = doc["parent_project_id"].as_i64().unwrap_or(0);
    let mut form = json!({"title":doc["title"],"hex_color":doc["hex_color"].as_str().unwrap_or_default(),
        "identifier":doc["identifier"].as_str().unwrap_or_default(),"position":doc["position"].as_f64().unwrap_or_default(),
        "description":doc["description"].as_str().unwrap_or_default(),"parent_project_id":parent,
        "is_archived":doc["is_archived"],"is_favorite":row.try_get::<bool,_>("star")?});
    let mut description = false;
    for op in ops {
        let key = op.path.strip_prefix('/').ok_or_else(Problem::invalid)?;
        let slot = form.get_mut(key).ok_or_else(Problem::unsupported)?;
        match op.op.as_str() {
            "test" if *slot != op.value => return Err(Problem::conflict()),
            "test" => continue,
            "add" | "replace" => {
                *slot = op.value;
                description |= key == "description";
            }
            _ => return Err(Problem::unsupported()),
        }
    }
    let mut f = match fields {
        Some(fields) => {
            description = !fields.description.is_empty();
            fields
        }
        None => serde_json::from_value(form).map_err(|_| Problem::invalid())?,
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
