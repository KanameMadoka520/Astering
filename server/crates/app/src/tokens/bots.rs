//! .81 bot users are owned, non-interactive actors. They never inherit their
//! owner's project grants, password, administrative role or browser session.
use crate::object::NamedJson;
mod remove;
use super::*;
use crate::query::conditional;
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
    const SELECT_ONE: &str = const_str::concat!(
        "SELECT ",
        FIELDS,
        " FROM users WHERE bot_owner_id=$1 AND id=$2"
    );
    sqlx::query_as(if lock {
        const_str::concat!(SELECT_ONE, " FOR UPDATE")
    } else {
        SELECT_ONE
    })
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
    let n = sqlx::query_scalar(const_str::concat!("SELECT count(*)", FILTER))
        .bind(actor.id())
        .bind(search)
        .fetch_one(&mut *tx)
        .await?;
    let users = sqlx::query_as::<_, Bot>(const_str::concat!(
        "SELECT ",
        FIELDS,
        FILTER,
        " ORDER BY id LIMIT $3 OFFSET $4"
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
#[serde(deny_unknown_fields)]
struct Change {
    username: Option<String>,
    #[serde(default)]
    name: String,
    status: Option<i32>,
    #[serde(rename = "id")]
    _id: Option<i64>,
    #[serde(rename = "bot_owner_id")]
    _owner: Option<i64>,
    #[serde(rename = "max_permission")]
    _permission: Option<i32>,
    #[serde(rename = "email")]
    _email: Option<String>,
    #[serde(rename = "created")]
    _created: Option<String>,
    #[serde(rename = "updated")]
    _updated: Option<String>,
    #[serde(rename = "$schema")]
    _schema: Option<serde::de::IgnoredAny>,
    // Old provisioning clients can send these on creation only. Never
    // persist, use or return either value.
    #[serde(rename = "password")]
    _password: Option<serde::de::IgnoredAny>,
    #[serde(rename = "is_admin")]
    _admin: Option<serde::de::IgnoredAny>,
}
impl Change {
    fn validate(&self, current: Option<&str>) -> Result<()> {
        if self.name.contains('\0') || !matches!(self.status, None | Some(0 | 2)) {
            return Err(Problem::invalid());
        }
        let Some(username) = self.username.as_deref() else {
            return Ok(());
        };
        // The .81 validator caps new usernames at 250 UTF-8 bytes.
        // Do not block unrelated edits to an existing longer username.
        if Some(username) == current {
            return Ok(());
        }
        if username.is_empty() || username.contains(char::is_control) {
            return Err(Problem::invalid());
        }
        if username.len() > 250 {
            return Err(Problem::Request(
                StatusCode::UNPROCESSABLE_ENTITY,
                2002,
                "Struct is invalid. Invalid Data",
            ));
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
    NamedJson(req): NamedJson<Change>,
) -> Result<(StatusCode, Json<Value>)> {
    req.validate(None)?;
    let username = req.username.ok_or_else(Problem::invalid)?;
    let mut tx = app.0.auth.begin_authorized(&actor.0).await?;
    available(&mut tx, &username).await?;
    let defaults = app.0.auth.defaults();
    let avatar = defaults.visible_avatar(&mut tx).await?;
    let bot = sqlx::query_as::<_, Bot>(const_str::concat!(
        "INSERT INTO users(
            bot_owner_id,username,name,status,password,email,is_admin,issuer,avatar_provider,
            avatar_file_id,email_reminders_enabled,discoverable_by_name,discoverable_by_email,
            overdue_tasks_reminders_enabled,overdue_tasks_reminders_time,default_project_id,
            week_start,timezone,language,created,updated)
        VALUES($1,$2,$3,0,'','',false,'local',$6,$7,false,false,false,false,$8,0,$9,$4,$10,$5,$5)
        RETURNING ",
        FIELDS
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
    NamedJson(body): NamedJson<Value>,
) -> Result<Json<Value>> {
    save(app, actor, id, headers, body, false).await
}
async fn patch(
    State(app): State<Application>,
    actor: Actor,
    Path(id): Path<i64>,
    headers: HeaderMap,
    crate::partial::Document(body): crate::partial::Document,
) -> Result<Json<Value>> {
    save(app, actor, id, headers, body, true).await
}
fn partial(bot: &Bot, body: Value) -> Result<Value> {
    let mut editable = json!({"name":bot.name,"username":bot.username,"status":bot.status});
    match body {
        Value::Array(_) => crate::partial::scalar(editable, body),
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
fn change(before: &Bot, body: Value, patch: bool) -> Result<Change> {
    let body = if patch { partial(before, body)? } else { body };
    if body.get("password").is_some() || body.get("is_admin").is_some() {
        return Err(Problem::invalid());
    }
    let req: Change = serde_json::from_value(body).map_err(|_| Problem::invalid())?;
    req.validate(Some(&before.username))?;
    // PUT must never silently reactivate a suspended actor.
    let status = req.status.ok_or_else(Problem::invalid)?;
    if patch
        && status == before.status
        && req.name == before.name
        && req
            .username
            .as_deref()
            .is_none_or(|name| name == before.username)
    {
        return Err(Problem::unchanged());
    }
    Ok(req)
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
    let req = change(&before, body, patch)?;
    let status = req.status.ok_or_else(Problem::invalid)?;
    let username = req.username.as_deref().unwrap_or(&before.username);
    if username != before.username {
        available(&mut tx, username).await?;
    }
    let bot = sqlx::query_as::<_, Bot>(const_str::concat!(
        "UPDATE users SET username=$3,name=$4,status=$5,
        updated=clock_timestamp() AT TIME ZONE 'UTC' WHERE id=$1 AND bot_owner_id=$2 RETURNING ",
        FIELDS
    ))
    .bind(id)
    .bind(actor.id())
    .bind(username)
    .bind(req.name)
    .bind(status)
    .fetch_one(&mut *tx)
    .await
    .map_err(collision)?;
    tx.commit().await?;
    app.0
        .auth
        .record_bot_status(&actor.0, bot.id, before.status, bot.status);
    Ok(Json(bot.payload()))
}

#[cfg(test)]
mod tests {
    use super::*;
    fn disabled() -> Bot {
        let now = Utc::now().naive_utc();
        Bot {
            id: 1,
            bot_owner_id: 2,
            status: 2,
            username: "bot-x".into(),
            name: "Before".into(),
            created: now,
            updated: now,
        }
    }

    #[test]
    fn unchanged_patch_includes_merge_and_json_ops() {
        let bot = disabled();
        for patch in [
            json!({}),
            json!({"status":2}),
            json!({"username":"bot-x", "name":"Before"}),
            json!([{"op":"replace","path":"/status","value":2}]),
        ] {
            assert!(matches!(
                change(&bot, patch, true),
                Err(Problem::Request(StatusCode::NOT_MODIFIED, ..))
            ));
        }
        assert!(change(&bot, json!({"status":2,"name":"Before"}), false).is_ok());
        assert!(change(&bot, json!({"name":"Before"}), false).is_err());
    }

    #[test]
    fn replacement_echo_and_unknown_fields() {
        let bot = disabled();
        let mut echo = bot.payload();
        echo["max_permission"] = 0.into();
        echo["$schema"] = "schema".into();
        assert!(change(&bot, echo, false).is_ok());
        for field in ["bogus", "issuer", "password", "is_admin"] {
            let value = json!({field:true,"status":0});
            assert!(change(&bot, value, false).is_err());
        }
        assert!(
            serde_json::from_value::<Change>(json!({"username":"bot-x","bogus":true})).is_err()
        );
        assert!(
            serde_json::from_value::<Change>(
                json!({"username":"bot-x","password":"ignored","is_admin":true})
            )
            .is_ok()
        );
    }

    #[test]
    fn username_byte_limit_applies_to_new_names_only() {
        let mut bot = disabled();
        let limit = format!("bot-{}", "雪".repeat(82));
        let longer = format!("{limit}x");
        assert!(change(&bot, json!({"username":limit}), true).is_ok());
        assert!(change(&bot, json!({"username":longer}), true).is_err());
        bot.username = longer;
        assert!(change(&bot, json!({"name":"rename"}), true).is_ok());
        assert!(change(&bot, json!({"username":bot.username,"status":0}), false).is_ok());
    }

    #[test]
    fn disabled_status_and_read_only_fields() {
        let bot = disabled();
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
