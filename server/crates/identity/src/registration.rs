//! .81 local registration. A user and the two independent view sets (Inbox
//! and My Open Tasks) either commit together or do not exist at all.
use crate::{
    Api, AuthError, invites,
    recovery::{self, Kind},
};
use astering_partial::object::NamedJson;
use axum::{
    extract::{State, rejection::JsonRejection},
    http::StatusCode,
    response::Response,
};
use chrono::{NaiveDateTime, Utc};
use serde::Deserialize;
use serde_json::{Value, json};
use sqlx::PgConnection;

pub(super) const NAME_EXISTS: AuthError = AuthError::new(
    StatusCode::BAD_REQUEST,
    1001,
    "A user with this username already exists.",
);
const NOT_FOUND: AuthError = AuthError::UNLISTED;
const RESERVED: AuthError = AuthError::new(
    StatusCode::BAD_REQUEST,
    1026,
    "This username is reserved and cannot be used.",
);
const INVALID_REGISTRATION: AuthError = AuthError::new(
    StatusCode::UNPROCESSABLE_ENTITY,
    2002,
    "Invalid registration details.",
);

// Language identifiers from pkg/i18n/lang in .81.
pub(super) const LANGUAGES: &[&str] = &[
    "", "ar-SA", "bg-BG", "ca-ES", "cs-CZ", "da-DK", "de-DE", "de-swiss", "el-GR", "en", "eo-UY",
    "es-ES", "fa-IR", "fi-FI", "fr-FR", "he-IL", "hr-HR", "hu-HU", "it-IT", "ja-JP", "ko-KR",
    "lt-LT", "nl-NL", "no-NO", "pl-PL", "pt-BR", "pt-PT", "ro-RO", "ru-RU", "sk-SK", "sl-SI",
    "sr-CS", "sv-SE", "th-TH", "tr-TR", "uk-UA", "vi-VN", "zh-CN", "zh-TW",
];

#[derive(Deserialize, Default)]
#[serde(default, deny_unknown_fields)]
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

pub(super) fn validate_name(name: &str) -> Result<(), AuthError> {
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
        return Err(RESERVED);
    }
    Ok(())
}

pub(super) async fn register(
    State(api): State<Api>,
    input: Result<NamedJson<Register>, JsonRejection>,
) -> Result<Response, AuthError> {
    if !api.config.registration_enabled
        && (api.legacy
            || input.as_ref().is_err()
            || input
                .as_ref()
                .is_ok_and(|form| form.0.invite_token.is_none()))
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
    let invite = invites::digest(&api, invite_token.as_deref())?;
    if username.is_empty() || password.is_empty() || email.is_empty() {
        return Err(AuthError::REQUIRED);
    }
    // .81 v2 reports schema length errors separately from domain validation.
    // In particular a password can be <= 72 characters but exceed 72 bytes.
    // Keep provisioning, invitations and v1 on their existing error paths.
    let domain = !api.legacy
        && invite.is_none()
        && (3..=250).contains(&username.chars().count())
        && (8..=72).contains(&password.chars().count())
        && email.chars().count() <= 250;
    let local = Local::prepare(&api, &username, password, &email, &language)
        .await
        .map_err(|error| {
            if domain
                && (error == AuthError::VALIDATION
                    || (error == RESERVED && username.starts_with("link-share-")))
            {
                INVALID_REGISTRATION
            } else {
                error
            }
        })?;
    let mut tx = api.pool.begin().await?;
    let claim = match invite {
        Some(hash) => Some(invites::claim(&mut tx, &hash).await?),
        None => None,
    };
    let (id, created, notice) = local
        .insert(&api, &mut tx, claim.as_ref().is_some_and(|c| c.skip))
        .await?;
    let memberships = if let Some(claim) = claim {
        let teams = claim.assign(&mut tx, id, created).await?;
        api.defaults().after_grants(&mut tx, id).await?;
        // Never complete an invited signup after local entitlement revocation.
        invites::digest(&api, invite_token.as_deref())?;
        teams
    } else {
        Vec::new()
    };
    tx.commit().await?;
    api.record_account_created(id);
    for team in memberships {
        api.record_invitation_membership(id, team);
    }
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

// Public registration, invited signup and authorized provisioning all
// create an ordinary account first. No role-setting field enters this type.
pub(super) struct Local<'a> {
    username: &'a str,
    email: &'a str,
    language: &'a str,
    hash: zeroize::Zeroizing<String>,
}
impl<'a> Local<'a> {
    pub(super) async fn prepare(
        api: &Api,
        username: &'a str,
        password: String,
        email: &'a str,
        language: &'a str,
    ) -> Result<Self, AuthError> {
        validate_name(username)?;
        recovery::validate_email(email)?;
        if !LANGUAGES.contains(&language) {
            return Err(AuthError::VALIDATION);
        }
        let hash = api.password_hash(password).await?;
        Ok(Self {
            username,
            email,
            language,
            hash,
        })
    }

    pub(super) async fn insert(
        self,
        api: &Api,
        db: &mut PgConnection,
        skip: bool,
    ) -> Result<(i64, NaiveDateTime, Option<recovery::Pending>), AuthError> {
        let Self {
            username,
            email,
            language,
            hash,
        } = self;
        let existing: bool =
            sqlx::query_scalar("SELECT EXISTS(SELECT FROM users WHERE username=$1 OR email=$1)")
                .bind(username)
                .fetch_one(&mut *db)
                .await?;
        if existing {
            return Err(NAME_EXISTS);
        }
        recovery::reserve_email(db, email).await?;
        let created = Utc::now().naive_utc();
        let pending = api.mailer_enabled().await? && !skip;
        let id = crate::defaults::NewAccount {
            username,
            email,
            name: "",
            password: hash.as_str(),
            issuer: "local",
            subject: "",
            pending,
            language,
            created,
        }
        .create(api, db)
        .await?;
        let notice = if pending {
            Some(api.email_token(db, id, email, Kind::Confirm, true).await?)
        } else {
            None
        };
        provision(db, id, username, created).await?;
        Ok((id, created, notice))
    }
}

fn filter(query: &str) -> Value {
    json!({"s":"","sort_by":null,"order_by":null,"filter":query,"filter_include_nulls":false})
}

pub(super) async fn provision(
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
        astering_project_core::initial_views(db, id, uid, list_filter, at).await?;
    }
    Ok(())
}
