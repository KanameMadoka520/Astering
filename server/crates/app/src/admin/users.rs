use super::*;
use crate::object::NamedJson;

fn authorize_target(actor: &Administrator, user: i64) -> Result<()> {
    if user == actor.id() || crate::operators::protected().contains(&user) {
        return Err(Problem::denied());
    }
    Ok(())
}

async fn projected(
    op: &mut Operation,
    id: i64,
    q: &str,
    size: i64,
    offset: i64,
) -> Result<Vec<Value>> {
    let mut rows: Vec<Value> = sqlx::query_scalar(include_str!("users.sql"))
        .bind(id)
        .bind(q)
        .bind(size)
        .bind(offset)
        .fetch_all(op.connection())
        .await?;
    let protected = crate::operators::protected();
    for row in &mut rows {
        row["is_protected"] = json!(row["id"].as_i64().is_some_and(|id| protected.contains(&id)));
        if let Some(name) = row["issuer"]
            .as_str()
            .and_then(|issuer| op.openid_name(issuer))
        {
            row["auth_provider"] = Value::String(name);
        }
    }
    Ok(rows)
}

pub(super) async fn list(
    Panel(actor): Panel,
    State(app): State<Application>,
    RawQuery(q): RawQuery,
) -> Result<Json<Value>> {
    let page = page(q.as_deref(), &app)?;
    let search = page.get("q");
    let mut op = actor.begin(&[]).await?;
    let total:i64=sqlx::query_scalar(
      "SELECT count(*) FROM users WHERE $1='' OR username ILIKE '%'||$1||'%' OR email ILIKE '%'||$1||'%'")
      .bind(search).fetch_one(op.connection()).await?;
    let items = projected(&mut op, 0, search, page.size, page.offset).await?;
    op.finish(Some(Event::UsersListed)).await?;
    Ok(page.response(&app, "PaginatedAdminUser", items, total))
}

async fn respond(app: &Application, mut op: Operation, user: i64) -> Result<Json<Value>> {
    if user < 1 {
        return Err(Problem::invalid());
    }
    let item = projected(&mut op, user, "", 1, 0)
        .await?
        .pop()
        .ok_or_else(Problem::conflict)?;
    op.finish(None).await?;
    Ok(app.envelope("AdminUser", item))
}

pub(super) async fn create(
    Panel(actor): Panel,
    State(app): State<Application>,
    NamedJson(form): NamedJson<Create>,
) -> Result<(StatusCode, Json<Value>)> {
    let (op, id) = actor.create(form).await?;
    // A preassigned operator ID is reserved for provisioning by the host.
    if crate::operators::protected().contains(&id) {
        return Err(Problem::denied());
    }
    Ok((StatusCode::CREATED, respond(&app, op, id).await?))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Role {
    is_admin: bool,
    #[serde(rename = "$schema")]
    _schema: Option<String>,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Status {
    status: i32,
    #[serde(rename = "$schema")]
    _schema: Option<String>,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Password {
    new_password: String,
    #[serde(rename = "$schema")]
    _schema: Option<String>,
}

pub(super) async fn admin(
    Panel(actor): Panel,
    State(app): State<Application>,
    Path(id): Path<i64>,
    NamedJson(form): NamedJson<Role>,
) -> Result<Json<Value>> {
    authorize_target(&actor, id)?;
    let op = actor
        .change(id, UserChange::Administrator(form.is_admin))
        .await?;
    respond(&app, op, id).await
}
pub(super) async fn status(
    Panel(actor): Panel,
    State(app): State<Application>,
    Path(id): Path<i64>,
    NamedJson(form): NamedJson<Status>,
) -> Result<Json<Value>> {
    authorize_target(&actor, id)?;
    let op = actor.change(id, UserChange::Status(form.status)).await?;
    respond(&app, op, id).await
}
pub(super) async fn password(
    Panel(actor): Panel,
    State(app): State<Application>,
    Path(id): Path<i64>,
    NamedJson(form): NamedJson<Password>,
) -> Result<Json<Value>> {
    authorize_target(&actor, id)?;
    let op = actor
        .change(id, UserChange::Password(form.new_password))
        .await?;
    respond(&app, op, id).await
}
pub(super) async fn reset_mail(
    Panel(actor): Panel,
    State(app): State<Application>,
    Path(id): Path<i64>,
) -> Result<Json<Value>> {
    authorize_target(&actor, id)?;
    let op = actor.change(id, UserChange::ResetMail).await?;
    op.finish(None).await?;
    Ok(app.envelope(
        "MessageBodyBody",
        json!({"message":"A password-reset email was sent."}),
    ))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Choice {
    #[serde(default)]
    mode: String,
}

pub(super) async fn remove(
    Panel(actor): Panel,
    Path(id): Path<i64>,
    Query(choice): Query<Choice>,
) -> Result<StatusCode> {
    authorize_target(&actor, id)?;
    match choice.mode.as_str() {
        "" | "scheduled" => {
            actor
                .change(id, UserChange::RequestDeletion)
                .await?
                .finish(None)
                .await?
        }
        "now" => {
            let mut op = actor.begin(&[id]).await?;
            // Commit the recovery marker and the account row together. No
            // direct filesystem deletion is permitted from this endpoint.
            crate::retirement::retire(op.connection(), id, None).await?;
            op.finish(Some(Event::Delete {
                user: id,
                immediate: true,
            }))
            .await?;
        }
        _ => return Err(Problem::invalid()),
    }
    Ok(StatusCode::NO_CONTENT)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn omitted_fields_never_default_to_active_or_revoked() {
        for value in [
            json!({}),
            json!({"is_admin":null,"status":null}),
            json!({"name":"neutral"}),
        ] {
            assert!(serde_json::from_value::<Role>(value.clone()).is_err());
            assert!(serde_json::from_value::<Status>(value).is_err());
        }
        assert!(
            !serde_json::from_value::<Role>(json!({"is_admin":false}))
                .unwrap()
                .is_admin
        );
        assert_eq!(
            serde_json::from_value::<Status>(json!({"status":0}))
                .unwrap()
                .status,
            0
        );
    }
}
