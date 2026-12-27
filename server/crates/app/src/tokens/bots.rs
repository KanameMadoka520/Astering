//! .81 bot users are owned, non-interactive actors. They never inherit their
//! owner's project grants, password, administrative role or browser session.
mod remove;
use super::*;
use crate::{
    mutations::{Op, scalar_patch},
    query::conditional,
};
use axum::{http::HeaderMap, response::Response};

pub(super) fn routes() -> Router<Application> {
    Router::new()
        .route("/user/bots", get(list).post(create))
        .route(
            "/user/bots/{bot}",
            get(read).put(put).patch(patch).delete(remove::delete),
        )
}
const FIELDS: &str = "id,bot_owner_id,username,coalesce(name,'') AS name,status,created,updated";
const DUPLICATE: Problem = Problem::Request(
    StatusCode::BAD_REQUEST,
    1001,
    "A user with this username already exists.",
);
#[derive(sqlx::FromRow)]
struct Bot {
    id: i64,
    bot_owner_id: i64,
    username: String,
    name: String,
    status: i32,
    created: NaiveDateTime,
    updated: NaiveDateTime,
}
impl Bot {
    fn payload(&self) -> Value {
        json!({"status":self.status,"id":self.id,"name":self.name,"username":self.username,
            "bot_owner_id":self.bot_owner_id,"created":stamp(Some(self.created)),"updated":stamp(Some(self.updated))})
    }
}
async fn one(db: &mut PgConnection, uid: i64, id: i64, lock: bool) -> Result<Bot> {
    let suffix = if lock { " FOR UPDATE" } else { "" };
    sqlx::query_as(&format!(
        "SELECT {FIELDS} FROM users WHERE bot_owner_id=$1 AND id=$2{suffix}"
    ))
    .bind(uid)
    .bind(id)
    .fetch_optional(db)
    .await?
    .ok_or(OWNER)
}
async fn list(
    State(app): State<Application>,
    actor: Actor,
    RawQuery(q): RawQuery,
) -> Result<Json<Value>> {
    let page = Page::parse(q.as_deref(), app.0.page_max)?;
    let search = page.get("q");
    if search.len() > 1000 || search.contains('\0') {
        return Err(Problem::invalid());
    }
    let mut tx = app.0.pool.begin().await?;
    sqlx::query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY")
        .execute(&mut *tx)
        .await?;
    const FILTER: &str = " FROM users WHERE bot_owner_id=$1 AND ($2='' OR position($2 IN username)>0 OR position($2 IN name)>0)";
    let n = sqlx::query_scalar(&format!("SELECT count(*){FILTER}"))
        .bind(actor.id())
        .bind(search)
        .fetch_one(&mut *tx)
        .await?;
    let users = sqlx::query_as::<_, Bot>(&format!(
        "SELECT {FIELDS}{FILTER} ORDER BY id LIMIT $3 OFFSET $4"
    ))
    .bind(actor.id())
    .bind(search)
    .bind(page.size)
    .bind(page.offset)
    .fetch_all(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(page.response(
        &app,
        "PaginatedBotUser",
        users.iter().map(Bot::payload).collect(),
        n,
    ))
}
async fn read(
    State(app): State<Application>,
    actor: Actor,
    Path(id): Path<i64>,
    headers: HeaderMap,
) -> Result<Response> {
    let mut db = app.0.pool.acquire().await?;
    representation(&app, &headers, &one(&mut db, actor.id(), id, false).await?)
}

fn representation(app: &Application, headers: &HeaderMap, bot: &Bot) -> Result<Response> {
    let mut data = bot.payload();
    data["max_permission"] = 0.into();
    let mut response = conditional(headers, app.envelope("BotUserReadBody", data))?;
    response.headers_mut().insert(
        axum::http::header::ACCESS_CONTROL_EXPOSE_HEADERS,
        axum::http::HeaderValue::from_static("ETag"),
    );
    Ok(response)
}

fn check_revision(app: &Application, headers: &HeaderMap, bot: &Bot) -> Result<()> {
    if (headers.contains_key(axum::http::header::IF_MATCH)
        || headers.contains_key(axum::http::header::IF_NONE_MATCH))
        && representation(app, headers, bot)?.status() != StatusCode::OK
    {
        return Err(Problem::Request(
            StatusCode::PRECONDITION_FAILED,
            0,
            "The bot changed. Reload and retry.",
        ));
    }
    Ok(())
}

// GET echoes and .81 clients may include read-only fields. They can never
// set id, owner, email, password, issuer or permissions through the payload.
#[derive(Deserialize)]
struct Change {
    username: Option<String>,
    #[serde(default)]
    name: String,
    status: Option<i32>,
}
impl Change {
    fn validate(&self) -> Result<()> {
        if self.name.contains('\0') || !matches!(self.status, None | Some(0 | 2)) {
            return Err(Problem::invalid());
        }
        let Some(username) = self.username.as_deref() else {
            return Ok(());
        };
        if username.is_empty()
            || username.chars().count() > 250
            || username.contains(char::is_control)
        {
            return Err(Problem::invalid());
        }
        if username.contains(' ') {
            return Err(Problem::Request(
                StatusCode::PRECONDITION_FAILED,
                1022,
                "Username must not contain spaces.",
            ));
        }
        if !username.starts_with("bot-") {
            return Err(Problem::Request(
                StatusCode::BAD_REQUEST,
                1034,
                "Bot usernames must start with bot-.",
            ));
        }
        Ok(())
    }
}
fn collision(err: sqlx::Error) -> Problem {
    if err
        .as_database_error()
        .is_some_and(|e| e.is_unique_violation())
    {
        DUPLICATE
    } else {
        err.into()
    }
}
async fn available(db: &mut PgConnection, username: &str) -> Result<()> {
    // Match account registration's advisory namespace. A bot cannot mask a
    // real account's email login even when both requests arrive together.
    sqlx::query("SELECT pg_advisory_xact_lock(34715,hashtext($1))")
        .bind(username)
        .execute(&mut *db)
        .await?;
    let used: bool =
        sqlx::query_scalar("SELECT EXISTS(SELECT FROM users WHERE username=$1 OR email=$1)")
            .bind(username)
            .fetch_one(db)
            .await?;
    if used { Err(DUPLICATE) } else { Ok(()) }
}

async fn create(
    State(app): State<Application>,
    actor: Actor,
    Json(req): Json<Change>,
) -> Result<(StatusCode, Json<Value>)> {
    req.validate()?;
    let username = req.username.ok_or_else(Problem::invalid)?;
    let mut tx = app.0.auth.begin_authorized(&actor.0).await?;
    available(&mut tx, &username).await?;
    let defaults = app.0.auth.defaults();
    let avatar = defaults.visible_avatar(&mut tx).await?;
    let bot = sqlx::query_as::<_, Bot>(&format!(
        "INSERT INTO users(
            bot_owner_id,username,name,status,password,email,is_admin,issuer,avatar_provider,
            avatar_file_id,email_reminders_enabled,discoverable_by_name,discoverable_by_email,
            overdue_tasks_reminders_enabled,overdue_tasks_reminders_time,default_project_id,
            week_start,timezone,language,created,updated)
        VALUES($1,$2,$3,0,'','',false,'local',$6,$7,false,false,false,false,$8,0,$9,$4,$10,$5,$5)
        RETURNING {FIELDS}"
    ))
    .bind(actor.id())
    .bind(username)
    .bind(req.name)
    .bind(app.0.auth.enrollment_zone())
    .bind(Utc::now().naive_utc())
    .bind(&defaults.avatar_provider)
    .bind(avatar)
    .bind(&defaults.overdue_tasks_reminders_time)
    .bind(defaults.week_start)
    .bind(&defaults.language)
    .fetch_one(&mut *tx)
    .await
    .map_err(collision)?;
    tx.commit().await?;
    app.0.auth.record_account_created(bot.id);
    Ok((StatusCode::CREATED, Json(bot.payload())))
}

async fn put(
    State(app): State<Application>,
    actor: Actor,
    Path(id): Path<i64>,
    headers: HeaderMap,
    Json(body): Json<Value>,
) -> Result<Json<Value>> {
    save(app, actor, id, headers, body, false).await
}
async fn patch(
    State(app): State<Application>,
    actor: Actor,
    Path(id): Path<i64>,
    headers: HeaderMap,
    Json(body): Json<Value>,
) -> Result<Json<Value>> {
    save(app, actor, id, headers, body, true).await
}
fn partial(bot: &Bot, body: Value) -> Result<Value> {
    let mut editable = json!({"name":bot.name,"username":bot.username,"status":bot.status});
    match body {
        Value::Array(_) => {
            let ops: Vec<Op> = serde_json::from_value(body).map_err(|_| Problem::invalid())?;
            scalar_patch(editable, ops)
        }
        Value::Object(map) => {
            for (key, value) in map {
                let field = editable.get_mut(&key).ok_or_else(Problem::invalid)?;
                *field = if key == "name" && value.is_null() {
                    Value::String(String::new())
                } else {
                    value
                };
            }
            Ok(editable)
        }
        _ => Err(Problem::invalid()),
    }
}
async fn save(
    app: Application,
    actor: Actor,
    id: i64,
    headers: HeaderMap,
    body: Value,
    patch: bool,
) -> Result<Json<Value>> {
    let mut tx = app.0.auth.begin_authorized(&actor.0).await?;
    let before = one(&mut tx, actor.id(), id, true).await?;
    check_revision(&app, &headers, &before)?;
    let body = if patch { partial(&before, body)? } else { body };
    let req: Change = serde_json::from_value(body).map_err(|_| Problem::invalid())?;
    req.validate()?;
    // PUT must never silently reactivate a suspended actor.
    let status = req.status.ok_or_else(Problem::invalid)?;
    let username = req.username.as_deref().unwrap_or(&before.username);
    if username != before.username {
        available(&mut tx, username).await?;
    }
    let bot=sqlx::query_as::<_,Bot>(&format!("UPDATE users SET username=$3,name=$4,status=$5,
        updated=clock_timestamp() AT TIME ZONE 'UTC' WHERE id=$1 AND bot_owner_id=$2 RETURNING {FIELDS}"))
        .bind(id).bind(actor.id()).bind(username).bind(req.name).bind(status)
        .fetch_one(&mut *tx).await.map_err(collision)?;
    tx.commit().await?;
    app.0
        .auth
        .record_bot_status(&actor.0, bot.id, before.status, bot.status);
    Ok(Json(bot.payload()))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn disabled_status_and_read_only_fields() {
        let now = Utc::now().naive_utc();
        let bot = Bot {
            id: 1,
            bot_owner_id: 2,
            status: 2,
            username: "bot-x".into(),
            name: "Before".into(),
            created: now,
            updated: now,
        };
        assert_eq!(partial(&bot, json!({"name":"New"})).unwrap()["status"], 2);
        for key in [
            "id",
            "bot_owner_id",
            "email",
            "password",
            "is_admin",
            "issuer",
        ] {
            assert!(partial(&bot, json!({key:1})).is_err());
            assert!(
                partial(
                    &bot,
                    json!([{"op":"replace","path":format!("/{key}"),"value":1}])
                )
                .is_err()
            );
        }
    }
}
