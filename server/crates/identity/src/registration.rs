//! .81 local registration. A user and the two independent view sets (Inbox
//! and My Open Tasks) either commit together or do not exist at all.
use crate::{
    Api, AuthError,
    recovery::{self, Kind},
};
use axum::{
    Json,
    extract::{State, rejection::JsonRejection},
    http::StatusCode,
    response::Response,
};
use chrono::{NaiveDateTime, Utc};
use serde::Deserialize;
use serde_json::{Value, json};
use sqlx::PgConnection;

const NAME_EXISTS: AuthError = AuthError::new(
    StatusCode::BAD_REQUEST,
    1001,
    "A user with this username already exists.",
);
const NOT_FOUND: AuthError = AuthError::new(StatusCode::NOT_FOUND, 0, "Not Found");

// Language identifiers from pkg/i18n/lang in .81.
const LANGUAGES: &[&str] = &[
    "", "ar-SA", "bg-BG", "ca-ES", "cs-CZ", "da-DK", "de-DE", "de-swiss", "el-GR", "en", "eo-UY",
    "es-ES", "fa-IR", "fi-FI", "fr-FR", "he-IL", "hr-HR", "hu-HU", "it-IT", "ja-JP", "ko-KR",
    "lt-LT", "nl-NL", "no-NO", "pl-PL", "pt-BR", "pt-PT", "ro-RO", "ru-RU", "sk-SK", "sl-SI",
    "sr-CS", "sv-SE", "th-TH", "tr-TR", "uk-UA", "vi-VN", "zh-CN", "zh-TW",
];

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Register {
    username: String,
    password: String,
    email: String,
    #[serde(default)]
    language: String,
    invite_token: Option<String>,
    #[serde(rename = "$schema")]
    _schema: Option<String>,
}

fn validate_name(name: &str) -> Result<(), AuthError> {
    if !(3..=250).contains(&name.chars().count())
        || name.contains(|c: char| c.is_control() || c.is_whitespace())
        || name.contains([',', '@', '/', '\\', ':'])
        || name.contains('.')
            && name.rsplit_once('.').is_some_and(|(_, tld)| {
                tld.len() >= 2 && tld.bytes().all(|b| b.is_ascii_alphabetic())
            })
    {
        return Err(AuthError::VALIDATION);
    }
    if name.starts_with("bot-")
        || name
            .strip_prefix("link-share-")
            .is_some_and(|n| !n.is_empty() && n.bytes().all(|b| b.is_ascii_digit()))
    {
        return Err(AuthError::new(
            StatusCode::BAD_REQUEST,
            1026,
            "This username is reserved and cannot be used.",
        ));
    }
    Ok(())
}

pub(super) async fn register(
    State(api): State<Api>,
    input: Result<Json<Register>, JsonRejection>,
) -> Result<Response, AuthError> {
    if !api.config.registration_enabled
        && (api.legacy
            || input.as_ref().is_err()
            || input.as_ref().is_ok_and(|form| form.invite_token.is_none()))
    {
        return Err(NOT_FOUND);
    }
    let Register {
        username,
        password,
        email,
        language,
        invite_token,
        ..
    } = input?.0;
    // A licensed invite must be claimed by the invitation service. Never
    // convert a supplied invitation to a public signup behind the user's back.
    if invite_token.is_some() {
        return Err(AuthError::new(
            StatusCode::NOT_FOUND,
            2005,
            "This invite link is invalid or expired.",
        ));
    }
    validate_name(&username)?;
    recovery::validate_email(&email)?;
    if !LANGUAGES.contains(&language.as_str()) {
        return Err(AuthError::VALIDATION);
    }
    let hash = api.password_hash(password).await?;
    let mut tx = api.pool.begin().await?;
    let existing: bool =
        sqlx::query_scalar("SELECT EXISTS(SELECT FROM users WHERE username=$1 OR email=$1)")
            .bind(&username)
            .fetch_one(&mut *tx)
            .await?;
    if existing {
        return Err(NAME_EXISTS);
    }
    recovery::reserve_email(&mut tx, &email).await?;
    let created = Utc::now().naive_utc();
    let pending = api.config.mailer_enabled;
    let id: i64 = sqlx::query_scalar(
        "INSERT INTO users (username,email,name,password,issuer,subject,status,is_admin,
         pending_email,avatar_provider,avatar_file_id,email_reminders_enabled,discoverable_by_name,
         discoverable_by_email,overdue_tasks_reminders_enabled,overdue_tasks_reminders_time,
         bot_owner_id,week_start,language,timezone,export_file_id,created,updated)
         VALUES ($1,$2,'',$3,'local','',$4,false,'','initials',0,false,false,false,true,'9:00',
          0,0,$5,$6,0,$7,$7) RETURNING id",
    )
    .bind(&username)
    .bind(&email)
    .bind(hash.as_str())
    .bind(i32::from(pending))
    .bind(language)
    .bind(&api.config.timezone)
    .bind(created)
    .fetch_one(&mut *tx)
    .await
    .map_err(|e| {
        if e.as_database_error()
            .is_some_and(|e| e.is_unique_violation())
        {
            NAME_EXISTS
        } else {
            AuthError::INTERNAL
        }
    })?;
    let notice = if pending {
        Some(
            api.email_token(&mut tx, id, &email, Kind::Confirm, true)
                .await?,
        )
    } else {
        None
    };
    provision(&mut tx, id, &username, created).await?;
    tx.commit().await?;
    if let Some(notice) = notice {
        notice.send();
    }
    let mut response=api.response("User",json!({
        "id":id,"username":username,"name":"","created":created.and_utc(),"updated":created.and_utc()
    }));
    if !api.legacy {
        *response.status_mut() = StatusCode::CREATED;
    }
    Ok(response)
}

fn filter(query: &str) -> Value {
    json!({"s":"","sort_by":null,"order_by":null,"filter":query,"filter_include_nulls":false})
}

async fn provision(
    db: &mut PgConnection,
    uid: i64,
    name: &str,
    at: NaiveDateTime,
) -> Result<(), AuthError> {
    let project: i64 = sqlx::query_scalar(
        "INSERT INTO projects(title,owner_id,description,identifier,hex_color,
         background_file_id,background_blur_hash,position,created,updated)
         VALUES ('Inbox',$1,'','','',0,'',65536,$2,$2) RETURNING id",
    )
    .bind(uid)
    .bind(at)
    .fetch_one(&mut *db)
    .await?;
    sqlx::query(
        "WITH roots AS (INSERT INTO project_ancestors (ancestor_id,project_id,depth) VALUES ($1,$1,0)),
         counters AS (INSERT INTO project_task_counters(project_id,last_index) VALUES ($1,0))
         UPDATE users SET default_project_id=$1 WHERE id=$2"
    ).bind(project).bind(uid).execute(&mut *db).await?;
    let saved: i64 = sqlx::query_scalar(
        "INSERT INTO saved_filters(title,filters,description,owner_id,is_favorite,created,updated)
         VALUES ('My Open Tasks',$1,'',$2,false,$3,$3) RETURNING id",
    )
    .bind(filter(&format!("done = false && assignees = {name}")))
    .bind(uid)
    .bind(at)
    .fetch_one(&mut *db)
    .await?;
    // The .81 saved-filter convention reserves -1 for favorites.
    for (id, list_filter) in [(project, Some(filter("done = false"))), (-1 - saved, None)] {
        let board:i64=sqlx::query_scalar(
            "WITH views AS (
                INSERT INTO project_views(project_id,view_kind,title,filter,position,
                    bucket_configuration_mode,bucket_configuration,default_bucket_id,done_bucket_id,created,updated)
                VALUES ($1,0,'List',$2,100,0,'null',0,0,$3,$3),($1,1,'Gantt',NULL,200,0,'null',0,0,$3,$3),
                       ($1,2,'Table',NULL,300,0,'null',0,0,$3,$3),($1,3,'Kanban',NULL,400,1,'null',0,0,$3,$3)
                RETURNING id,view_kind)
             SELECT id FROM views WHERE view_kind=3")
            .bind(id).bind(list_filter).bind(at).fetch_one(&mut *db).await?;
        sqlx::query(
            "WITH lanes AS (
                INSERT INTO buckets(project_view_id,title,position,created_by_id,created,updated)
                VALUES ($1,'To-Do',100,$2,$3,$3),($1,'Doing',200,$2,$3,$3),($1,'Done',300,$2,$3,$3)
                RETURNING id,position)
             UPDATE project_views SET default_bucket_id=(SELECT id FROM lanes WHERE position=100),
                    done_bucket_id=(SELECT id FROM lanes WHERE position=300) WHERE id=$1",
        )
        .bind(board)
        .bind(uid)
        .bind(at)
        .execute(&mut *db)
        .await?;
    }
    Ok(())
}
