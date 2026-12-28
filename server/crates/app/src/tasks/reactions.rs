//! Reaction targets are typed by the registered route. For comments, always
//! resolve the owning task on the server and check it again after row locks.
use super::*;

use crate::legacy::ReactionWrite;
use axum::{Extension, http::StatusCode, routing::post};

#[derive(Clone, Copy, PartialEq)]
pub(super) enum Kind {
    Task = 0,
    Comment = 1,
}

pub(super) fn routes() -> Router<Application> {
    let mut routes = Router::new();
    for (kind, path) in [
        (Kind::Task, "/tasks/{task}/reactions"),
        (Kind::Comment, "/comments/{comment}/reactions"),
    ] {
        if kind == Kind::Comment && !crate::features::comments() {
            continue;
        }
        routes = routes.merge(
            Router::new()
                .route(path, get(read).post(create))
                .route(&format!("{path}/delete"), post(remove))
                .layer(Extension(kind)),
        );
    }
    routes
}

async fn task(db: &mut PgConnection, kind: Kind, id: i64) -> Result<TaskId> {
    match kind {
        Kind::Task => Ok(TaskId(id)),
        Kind::Comment => sqlx::query_scalar("SELECT task_id FROM task_comments WHERE id=$1")
            .bind(id)
            .fetch_optional(db)
            .await?
            .ok_or_else(discussion::missing),
    }
}
/// IDs have already passed the containing task projection's ACL.
pub(super) async fn batch(
    db: &mut PgConnection,
    kind: Kind,
    ids: &[i64],
) -> Result<BTreeMap<i64, Value>> {
    let mut result: BTreeMap<i64, Value> = BTreeMap::new();
    if ids.is_empty() {
        return Ok(result);
    }
    let rows = sqlx::query(
        "SELECT r.entity_id,r.value,u.id author_id,u.username,u.name,
           u.created author_created,u.updated author_updated FROM reactions r
           JOIN users u ON u.id=r.user_id WHERE r.entity_kind=$1 AND r.entity_id=ANY($2)
           ORDER BY r.entity_id,r.created,r.id",
    )
    .bind(kind as i64)
    .bind(ids)
    .fetch_all(db)
    .await?;
    for r in rows {
        let users = result
            .entry(r.try_get("entity_id")?)
            .or_insert_with(|| json!({}));
        append(users, r.try_get::<&str, _>("value")?, user(&r)?);
    }
    Ok(result)
}
async fn read(
    State(app): State<Application>,
    actor: SharedActor,
    Extension(kind): Extension<Kind>,
    Path(id): Path<i64>,
) -> Result<Json<Value>> {
    let (mut tx, scope) = app.snapshot(&actor).await?;
    let owner = task(&mut tx, kind, id).await?;
    scope.permission(project_id(&mut tx, owner).await?)?;
    let mut rows = batch(&mut tx, kind, &[id]).await?;
    tx.commit().await?;
    Ok(Json(rows.remove(&id).unwrap_or_else(|| json!({}))))
}
// Old clients sometimes send a complete reaction, including computed fields.
// Validate those fields but never trust or echo a supplied author or timestamp.
pub(super) fn timestamp(v: &Value) -> bool {
    v.is_null()
        || v.as_str()
            .is_some_and(|s| chrono::DateTime::parse_from_rfc3339(s).is_ok())
}

pub(super) fn author(v: &Value, legacy: bool) -> bool {
    v.is_null()
        || v.as_object().is_some_and(|fields| {
            fields
                .iter()
                .all(|(name, value)| match name.to_ascii_lowercase().as_str() {
                    "id" | "bot_owner_id" => value.is_null() || value.is_i64(),
                    "username" | "name" | "email" => value.is_null() || value.is_string(),
                    "created" | "updated" => timestamp(value),
                    _ => legacy,
                })
        })
}

fn reaction(body: Option<Json<Value>>, legacy: bool, add: bool) -> Result<String> {
    let malformed = || {
        if legacy {
            Problem::Request(StatusCode::BAD_REQUEST, 2004, "Invalid reaction.")
        } else {
            Problem::invalid()
        }
    };
    let fields = match body {
        Some(Json(Value::Object(fields))) => fields,
        None if legacy => Default::default(),
        None => {
            return Err(Problem::Request(
                StatusCode::BAD_REQUEST,
                0,
                "Missing reaction.",
            ));
        }
        _ => return Err(malformed()),
    };
    let mut text = None;
    for (name, value) in fields {
        match name.to_ascii_lowercase().as_str() {
            "value" if text.is_none() => {
                text = Some(match value {
                    Value::String(s) => s,
                    Value::Null => String::new(),
                    _ => return Err(malformed()),
                })
            }
            "value" => return Err(malformed()),
            "created" if !timestamp(&value) => return Err(malformed()),
            "user" if !author(&value, legacy) => return Err(malformed()),
            "created" | "user" | "$schema" => {}
            _ if legacy => {}
            _ => return Err(malformed()),
        }
    }
    let text = text.unwrap_or_default();
    if text.is_empty() && (add || !legacy) {
        let status = if legacy {
            StatusCode::PRECONDITION_FAILED
        } else {
            StatusCode::UNPROCESSABLE_ENTITY
        };
        return Err(Problem::Request(
            status,
            2002,
            "A reaction value is required.",
        ));
    }
    if text.contains('\0') || text.chars().count() > 20 {
        return Err(Problem::invalid());
    }
    Ok(text)
}
async fn change(
    app: Application,
    actor: SharedActor,
    kind: Kind,
    id: i64,
    value: &str,
    add: bool,
) -> Result<Option<chrono::NaiveDateTime>> {
    let actor = actor.require_account()?;
    let target = task(&mut *app.0.pool.acquire().await?, kind, id).await?;
    let (mut tx, _) = mutations::begin_task(&app, &actor, target, None).await?;
    if task(&mut tx, kind, id).await? != target {
        return Err(Problem::conflict());
    }
    let mut at = None;
    if add {
        at=sqlx::query_scalar("INSERT INTO reactions(user_id,entity_id,entity_kind,value,created)
            SELECT $1,$2,$3,$4,clock_timestamp()
            WHERE NOT EXISTS(SELECT 1 FROM reactions WHERE user_id=$1 AND entity_id=$2 AND entity_kind=$3 AND value=$4)
            RETURNING created")
            .bind(actor.id()).bind(id).bind(kind as i64).bind(value).fetch_optional(&mut *tx).await?;
    } else {
        sqlx::query("DELETE FROM reactions WHERE user_id=$1 AND entity_id=$2 AND entity_kind=$3 AND value=$4")
            .bind(actor.id()).bind(id).bind(kind as i64).bind(value).execute(&mut *tx).await?;
    }
    tx.commit().await?;
    Ok(at)
}
async fn create(
    State(app): State<Application>,
    actor: SharedActor,
    Extension(kind): Extension<Kind>,
    Path(id): Path<i64>,
    legacy: Option<Extension<ReactionWrite>>,
    body: Option<Json<Value>>,
) -> Result<(StatusCode, Json<Value>)> {
    let value = reaction(body, legacy.is_some(), true)?;
    let at = change(app, actor, kind, id, &value, true).await?;
    Ok((
        StatusCode::CREATED,
        Json(json!({"value":value,"user":null,"created":stamp(at)})),
    ))
}
async fn remove(
    State(app): State<Application>,
    actor: SharedActor,
    Extension(kind): Extension<Kind>,
    Path(id): Path<i64>,
    legacy: Option<Extension<ReactionWrite>>,
    body: Option<Json<Value>>,
) -> Result<StatusCode> {
    let value = reaction(body, legacy.is_some(), false)?;
    change(app, actor, kind, id, &value, false).await?;
    Ok(StatusCode::OK)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn versioned_reaction_fields_and_lengths() {
        let field = |body: Value, v1, add| reaction(Some(Json(body)), v1, add);
        for add in [false, true] {
            for bad in [
                json!({"value": "a", "extra": 1}),
                json!({"value":"a","user":{"unexpected":1}}),
            ] {
                assert!(field(bad.clone(), false, add).is_err());
                assert_eq!(field(bad, true, add).unwrap(), "a");
            }
            for bad in [
                json!({"value":false}),
                json!({"value":"x","user":2}),
                json!({"value":"x","created":"bad"}),
            ] {
                assert!(matches!(
                    field(bad.clone(), true, add),
                    Err(Problem::Request(StatusCode::BAD_REQUEST, 2004, _))
                ));
                assert!(field(bad, false, add).is_err());
            }
            let valid =
                json!({"Value":"🌘".repeat(20), "user":{"id":12},"created":"2025-01-02T03:04:05Z"});
            assert_eq!(field(valid, false, add).unwrap(), "🌘".repeat(20));
            for v1 in [true, false] {
                assert!(field(json!({"value":"🌘".repeat(21)}), v1, add).is_err());
                assert!(field(json!({"value":"a\0b"}), v1, add).is_err());
            }
        }
        for empty in [json!({}), json!({"value":null}), json!({"value":""})] {
            assert_eq!(field(empty.clone(), true, false).unwrap(), "");
            assert!(matches!(
                field(empty.clone(), true, true),
                Err(Problem::Request(StatusCode::PRECONDITION_FAILED, 2002, _))
            ));
            assert!(matches!(
                field(empty, false, false),
                Err(Problem::Request(StatusCode::UNPROCESSABLE_ENTITY, 2002, _))
            ));
        }
    }
}
