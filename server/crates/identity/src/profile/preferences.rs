//! Profile writes are scoped to the current human session. A row lock precedes
//! the read/merge step, so concurrent PATCH requests do not lose unrelated keys.
use super::{Api, AuthError, Settings};
use crate::Principal;
use astering_partial::object::NamedJson;
use axum::{
    Json,
    extract::{FromRequest, Request, State},
    http::{HeaderMap, Method, StatusCode},
    response::{IntoResponse, Response},
};
use chrono::Utc;
use serde_json::{Value, json};
use sqlx::{PgConnection, Postgres, Transaction};

const UNWRITABLE: AuthError = AuthError::new(
    StatusCode::BAD_REQUEST,
    3017,
    "The default project must be a project you can write to.",
);
const BAD_ZONE: AuthError = AuthError::new(
    StatusCode::BAD_REQUEST,
    1025,
    "Invalid timezone. Please select a valid timezone from the list.",
);
const BAD_MODEL: AuthError =
    AuthError::new(StatusCode::BAD_REQUEST, 2004, "Invalid model provided.");
const BAD_TIME: AuthError = AuthError::new(
    StatusCode::UNPROCESSABLE_ENTITY,
    2002,
    "Struct is invalid. Invalid Data",
);
const BAD_AVATAR: AuthError = AuthError::new(
    StatusCode::PRECONDITION_FAILED,
    1018,
    "Invalid avatar provider setting. See docs for valid types.",
);

async fn zones(api: &Api) -> Result<&Vec<String>, AuthError> {
    // Match the database's timezone vocabulary used by task/calendar queries.
    Ok(api
        .zones
        .get_or_try_init(|| async {
            sqlx::query_scalar(
                "SELECT name FROM pg_catalog.pg_timezone_names
            WHERE name NOT LIKE 'posix/%' AND name NOT LIKE 'right/%'
              AND name NOT IN ('localtime','posixrules') ORDER BY name COLLATE \"C\"",
            )
            .fetch_all(&api.pool)
            .await
        })
        .await?)
}

pub(crate) async fn timezones(
    State(api): State<Api>,
    headers: HeaderMap,
) -> Result<Response, AuthError> {
    api.authenticate(&headers).await?;
    Ok(Json(zones(&api).await?).into_response())
}

async fn lock(
    api: &Api,
    principal: &Principal,
) -> Result<Transaction<'static, Postgres>, AuthError> {
    let mut tx = api.pool.begin().await?;
    sqlx::query("SELECT id FROM users WHERE id=$1 FOR UPDATE")
        .bind(principal.user_id.get())
        .execute(&mut *tx)
        .await?;
    principal.revalidate(&mut tx).await?;
    Ok(tx)
}

pub(crate) async fn writable(db: &mut PgConnection, uid: i64, id: i64) -> Result<bool, AuthError> {
    if id <= 0 {
        return Ok(false);
    }
    const CHECK: &str = const_str::concat!(
        "SELECT EXISTS(SELECT FROM (",
        astering_project_core::GRANTS,
        ") AS access(project_id,permission)
        WHERE project_id=$2 AND permission IN(1,2))"
    );
    // Do not take locks on a foreign user's projects based on an untrusted ID.
    if !sqlx::query_scalar::<_, bool>(CHECK)
        .bind(uid)
        .bind(id)
        .fetch_one(&mut *db)
        .await?
    {
        return Ok(false);
    }
    let ancestors: Vec<(i64, bool)> = sqlx::query_as(
        "SELECT id,is_archived FROM projects WHERE id IN
         (SELECT ancestor_id FROM project_ancestors WHERE project_id=$1) ORDER BY id FOR SHARE",
    )
    .bind(id)
    .fetch_all(&mut *db)
    .await?;
    if ancestors.iter().any(|(_, archived)| *archived) || !ancestors.iter().any(|(p, _)| *p == id) {
        return Ok(false);
    }
    Ok(sqlx::query_scalar(CHECK)
        .bind(uid)
        .bind(id)
        .fetch_one(db)
        .await?)
}

// RFC 7396. An object merges recursively, null removes a key, arrays replace.
fn merge(target: &mut Value, patch: Value) {
    match patch {
        Value::Object(part) => {
            if !target.is_object() {
                *target = json!({})
            }
            let Some(object) = target.as_object_mut() else {
                return;
            };
            for (key, value) in part {
                if value.is_null() {
                    object.remove(&key);
                } else {
                    merge(object.entry(key).or_insert(Value::Null), value)
                }
            }
        }
        value => *target = value,
    }
}

pub(crate) fn avatar_provider(provider: &str) -> bool {
    matches!(
        provider,
        "default" | "gravatar" | "initials" | "upload" | "marble" | "ldap" | "openid"
    )
}

pub(crate) fn reminder(value: &str) -> bool {
    let Some((hours, minutes)) = value.split_once(':') else {
        return false;
    };
    (1..=2).contains(&hours.len())
        && minutes.len() == 2
        && hours
            .bytes()
            .chain(minutes.bytes())
            .all(|b| b.is_ascii_digit())
        && hours.parse::<u8>().is_ok_and(|v| v < 24)
        && minutes.parse::<u8>().is_ok_and(|v| v < 60)
}

// Keep PUT and the legacy POST strict JSON. Return extraction failures
// only after checking the caller so unauthenticated requests remain 401.
pub(crate) struct Input(Result<Value, AuthError>);

impl<S: Send + Sync> FromRequest<S> for Input {
    type Rejection = std::convert::Infallible;
    async fn from_request(req: Request, state: &S) -> Result<Self, Self::Rejection> {
        let data = if req.method() == Method::PATCH {
            astering_partial::Document::<64>::from_request(req, state)
                .await
                .map(|p| p.0)
                .map_err(|e| AuthError::new(e.0, 0, "Invalid partial update."))
        } else {
            let legacy = req.method() == Method::POST;
            NamedJson::<Value>::from_request(req, state)
                .await
                .map(|p| p.0)
                .map_err(|error| {
                    if legacy && error.status() == StatusCode::UNPROCESSABLE_ENTITY {
                        BAD_MODEL
                    } else {
                        error.into()
                    }
                })
        };
        Ok(Self(data))
    }
}
fn body(input: Input) -> Result<Value, AuthError> {
    let mut body = input.0?;
    if let Some(fields) = body.as_object_mut() {
        fields.remove("$schema");
    }
    Ok(body)
}

fn apply(mut current: Value, patch: Value) -> Result<Value, AuthError> {
    if patch.is_array() {
        let keys = current
            .as_object()
            .ok_or(AuthError::VALIDATION)?
            .keys()
            .cloned()
            .collect::<Vec<_>>();
        let allow = |path: &str| {
            // Only frontend_settings contains user-defined subkeys. Never
            // copy an issuer-managed link into a caller-controlled field.
            path.starts_with("/frontend_settings/")
                || keys.iter().any(|k| {
                    k != "extra_settings_links" && path.strip_prefix('/') == Some(k.as_str())
                })
        };
        astering_partial::apply_settings(current, patch, 1024 * 1024, allow)
            .map_err(|_| AuthError::VALIDATION)
    } else {
        merge(&mut current, patch);
        Ok(current)
    }
}

fn settings_document(input: Input, method: &Method) -> Result<Value, AuthError> {
    let mut request = body(input)?;
    // The .81 provider supplies a map or null on reads. A client may echo
    // either, but must never persist it or smuggle invalid data past validation.
    if let Some(fields) = request.as_object_mut()
        && let Some(links) = fields.remove("extra_settings_links")
        && !links.is_null()
        && !links.is_object()
    {
        return Err(if *method == Method::POST {
            BAD_MODEL
        } else {
            AuthError::VALIDATION
        });
    }
    Ok(request)
}

fn validate(next: &Settings) -> Result<(), AuthError> {
    // .81 stores language in varchar(50). The limit counts characters.
    if !(0..=6).contains(&next.week_start)
        || next.language.chars().count() > 50
        || next.name.contains('\0')
        || next.language.contains('\0')
    {
        return Err(AuthError::VALIDATION);
    }
    if !reminder(&next.overdue_tasks_reminders_time) {
        return Err(BAD_TIME);
    }
    Ok(())
}

// Apply legacy choices under the account lock. A second device can add a
// previously missing view but must never overwrite that view's saved fields.
fn import_missing(current: &Value, incoming: Value) -> Result<Value, AuthError> {
    const FIELD: &str = "astering_cloud_v1";
    let input = incoming
        .as_object()
        .filter(|v| {
            !v.is_empty()
                && v.keys()
                    .all(|k| matches!(k.as_str(), "language" | "frontend_settings"))
        })
        .ok_or(AuthError::VALIDATION)?;
    let mut result = json!({});
    if let Some(lang) = input.get("language") {
        let lang = lang
            .as_str()
            .filter(|v| {
                !v.is_empty()
                    && v.len() <= 50
                    && v.bytes()
                        .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
            })
            .ok_or(AuthError::VALIDATION)?;
        if current["language"].as_str().is_none_or(str::is_empty) {
            result["language"] = json!(lang);
        }
    }
    let Some(frontend) = input.get("frontend_settings") else {
        return Ok(result);
    };
    let ui = frontend
        .as_object()
        .filter(|v| !v.is_empty() && v.keys().all(|k| k == FIELD || k == "color_schema"))
        .ok_or(AuthError::VALIDATION)?;
    if let Some(theme) = ui.get("color_schema") {
        if !matches!(
            theme.as_str(),
            Some("auto" | "light" | "dark" | "starlight")
        ) {
            return Err(AuthError::VALIDATION);
        }
        if current["frontend_settings"]["color_schema"].is_null() {
            result["frontend_settings"]["color_schema"] = theme.clone();
        }
    }
    let Some(incoming) = ui.get(FIELD) else {
        return Ok(result);
    };
    let incoming = incoming.as_object().ok_or(AuthError::VALIDATION)?;
    let saved = &current["frontend_settings"][FIELD];
    let mut additions = serde_json::Map::new();
    for (name, value) in incoming {
        if value.is_null() {
            continue;
        }
        match (saved.get(name), value) {
            (None, _) => {
                additions.insert(name.clone(), value.clone());
            }
            (Some(Value::Object(before)), Value::Object(part)) => {
                let mut missing = part.clone();
                missing.retain(|key, field| !before.contains_key(key) && !field.is_null());
                if !missing.is_empty() {
                    additions.insert(name.clone(), Value::Object(missing));
                }
            }
            _ => {}
        }
    }
    if !additions.is_empty() {
        result["frontend_settings"][FIELD] = Value::Object(additions);
    }
    Ok(result)
}

pub(crate) async fn settings(
    State(api): State<Api>,
    method: Method,
    headers: HeaderMap,
    input: Input,
) -> Result<Response, AuthError> {
    let principal = api.authenticate(&headers).await?;
    let uid = principal.user_id.get();
    let mut request = settings_document(input, &method)?;
    let mut seed_headers = headers.get_all("x-astering-preferences-seed").iter();
    let seed = match (seed_headers.next(), seed_headers.next()) {
        (None, None) => false,
        (Some(item), None) if method == Method::PATCH && item == "1" => true,
        _ => return Err(AuthError::VALIDATION),
    };
    let zones = zones(&api).await?;
    let mut tx = lock(&api, &principal).await?;
    let original:Settings=sqlx::query_as(
        "SELECT COALESCE(name,'') AS name,COALESCE(email_reminders_enabled,false) AS email_reminders_enabled,
         COALESCE(discoverable_by_name,false) AS discoverable_by_name,
         COALESCE(discoverable_by_email,false) AS discoverable_by_email,
         COALESCE(overdue_tasks_reminders_enabled,false) AS overdue_tasks_reminders_enabled,
         overdue_tasks_reminders_time,COALESCE(default_project_id,0) AS default_project_id,
         COALESCE(week_start,0) AS week_start,COALESCE(language,'') AS language,
         COALESCE(NULLIF(timezone,''),$2) AS timezone,frontend_settings,extra_settings_links
         FROM users WHERE id=$1")
        .bind(uid).bind(&api.config.timezone).fetch_one(&mut *tx).await?;
    let old_default = original.default_project_id;
    if method == Method::PATCH {
        let original = json!(original);
        if seed {
            request = import_missing(&original, request)?;
        }
        request = apply(original.clone(), request)?;
        if request == original {
            return Ok(StatusCode::NOT_MODIFIED.into_response());
        }
    }
    // A replacement may omit a legacy name absent from the selector. In a
    // merged PATCH, absence instead means the caller explicitly removed it.
    let omitted = method != Method::PATCH && request.get("timezone").is_none();
    let next: Settings = serde_json::from_value(request).map_err(|_| AuthError::VALIDATION)?;
    let timezone = if next.timezone == original.timezone
        || (omitted && zones.binary_search(&original.timezone).is_err())
    {
        // Preserve the locked row verbatim, including an inherited NULL/empty
        // value or a Go-only name such as Local. Never grant it to another row.
        None
    } else {
        let value = if next.timezone.is_empty() {
            &api.config.timezone
        } else {
            &next.timezone
        };
        if zones.binary_search(value).is_err() {
            return Err(BAD_ZONE);
        }
        Some(value)
    };
    validate(&next)?;
    if next.default_project_id != 0
        && next.default_project_id != old_default
        && !writable(&mut tx, uid, next.default_project_id).await?
    {
        return Err(UNWRITABLE);
    }
    // The .81 column is JSON. SQLx binds a Value as JSONB by default,
    // which rejects escaped NULs in otherwise valid JSON strings and keys.
    let frontend = next.frontend_settings.as_ref().map(Value::to_string);
    sqlx::query("UPDATE users SET name=$2,email_reminders_enabled=$3,discoverable_by_name=$4,
        discoverable_by_email=$5,overdue_tasks_reminders_enabled=$6,overdue_tasks_reminders_time=$7,
        default_project_id=$8,week_start=$9,language=$10,timezone=COALESCE($11,timezone),frontend_settings=$12::text::json,updated=$13
        WHERE id=$1")
        .bind(uid).bind(next.name).bind(next.email_reminders_enabled).bind(next.discoverable_by_name)
        .bind(next.discoverable_by_email).bind(next.overdue_tasks_reminders_enabled)
        .bind(next.overdue_tasks_reminders_time).bind(next.default_project_id).bind(next.week_start)
        .bind(next.language).bind(timezone).bind(frontend).bind(Utc::now().naive_utc())
        .execute(&mut *tx).await?;
    sqlx::query("SELECT pg_notify('astering_live_v1','u:' || $1::bigint::text)")
        .bind(uid)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    Ok(api.response(
        "UserActionMessageBody",
        json!({"message":"The settings were updated successfully."}),
    ))
}

// The old provider is a string with an empty zero value. A replacement
// without it, or a PATCH removing it, selects the local placeholder. The
// uploaded file remains owned by the account and can be selected again.
fn avatar_value(request: &Value, legacy: bool) -> Result<&str, AuthError> {
    let invalid = if legacy {
        BAD_MODEL
    } else {
        AuthError::VALIDATION
    };
    let fields = request.as_object().ok_or(invalid)?;
    if !legacy && fields.keys().any(|k| k != "avatar_provider") {
        return Err(AuthError::VALIDATION);
    }
    match fields.get("avatar_provider") {
        None | Some(Value::Null) => Ok(""),
        Some(Value::String(s)) if s.is_empty() || avatar_provider(s) => Ok(s),
        Some(Value::String(_)) => Err(BAD_AVATAR),
        _ => Err(invalid),
    }
}

pub(crate) async fn avatar(
    State(api): State<Api>,
    method: Method,
    headers: HeaderMap,
    input: Input,
) -> Result<Response, AuthError> {
    let principal = api.authenticate(&headers).await?;
    let mut request = body(input)?;
    let mut tx = lock(&api, &principal).await?;
    if method == Method::PATCH {
        // Check the patch itself before merge removes any unknown null keys.
        if request
            .as_object()
            .is_some_and(|o| o.keys().any(|k| k != "avatar_provider"))
        {
            return Err(AuthError::VALIDATION);
        }
        let old: String =
            sqlx::query_scalar("SELECT coalesce(avatar_provider,'') FROM users WHERE id=$1")
                .bind(principal.user_id.get())
                .fetch_one(&mut *tx)
                .await?;
        let original = json!({"avatar_provider":old});
        request = apply(original.clone(), request)?;
        if request == original {
            return Ok(StatusCode::NOT_MODIFIED.into_response());
        }
    }
    let provider = avatar_value(&request, api.legacy)?;
    sqlx::query("UPDATE users SET avatar_provider=$2,updated=$3 WHERE id=$1")
        .bind(principal.user_id.get())
        .bind(provider)
        .bind(Utc::now().naive_utc())
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    if api.legacy {
        return Ok(Json(json!({"message":"Avatar was changed successfully."})).into_response());
    }
    Ok(api.response(
        "UserAvatarProviderBody",
        json!({"avatar_provider":provider}),
    ))
}

#[cfg(test)]
mod tests {
    #[test]
    fn legacy_clients_cannot_overwrite_saved_choices_or_other_settings() {
        use super::{import_missing, json};
        let profile = json!({"frontend_settings":{"astering_cloud_v1":{
            "arona":{"expand":false},"views":{"4":{"role":"saved"}},"layout":"grid"}}});
        let incoming = json!({"frontend_settings":{"astering_cloud_v1":{
            "arona":{"expand":true,"intermediate":true},
            "views":{"4":{"role":"stale","other":true},"8":{"mode":"cards"}},
            "layout":"list","first":true}}});
        assert_eq!(
            import_missing(&profile, incoming).unwrap(),
            json!({"frontend_settings":{
            "astering_cloud_v1":{"arona":{"intermediate":true},"views":{"8":{"mode":"cards"}},"first":true}}})
        );
        assert_eq!(
            import_missing(&profile, profile.clone()).unwrap(),
            json!({})
        );
        assert!(import_missing(&profile, json!({"name":"unrelated"})).is_err());
        assert!(
            import_missing(
                &profile,
                json!({"frontend_settings":{"astering_cloud_v1":{},"color_schema":"unknown"}})
            )
            .is_err()
        );
    }

    #[test]
    fn initial_appearance_uses_only_unset_account_fields() {
        let incoming = json!({"language":"zh-CN","frontend_settings":{"color_schema":"dark","astering_cloud_v1":{"calendar":"month"}}});
        assert_eq!(
            import_missing(&json!({}), incoming.clone()).unwrap(),
            incoming
        );
        let current = json!({"language":"en","frontend_settings":{"color_schema":"auto"}});
        assert_eq!(
            import_missing(&current, incoming).unwrap(),
            json!({"frontend_settings":{"astering_cloud_v1":{"calendar":"month"}}})
        );
        for invalid in [
            json!({"language":null}),
            json!({"frontend_settings":{"weekly":[]}}),
            json!({"frontend_settings":{"color_schema":"light","date_display":"day"}}),
        ] {
            assert!(import_missing(&current, invalid).is_err());
        }
    }
    use super::*;
    #[test]
    fn avatar_resets_only_the_provider_and_checks_types() {
        for legacy in [true, false] {
            for body in [
                json!({}),
                json!({"avatar_provider":null}),
                json!({"avatar_provider":""}),
            ] {
                assert_eq!(avatar_value(&body, legacy).unwrap(), "");
            }
            assert_eq!(
                avatar_value(&json!({"avatar_provider":"unknown"}), legacy),
                Err(BAD_AVATAR)
            );
            for body in [
                json!(["upload"]),
                json!({"avatar_provider":4}),
                json!({"avatar_provider":false}),
            ] {
                assert_eq!(
                    avatar_value(&body, legacy),
                    Err(if legacy {
                        BAD_MODEL
                    } else {
                        AuthError::VALIDATION
                    })
                );
            }
        }
        let body = json!({"avatar_provider":"marble", "avatar_file_id":42});
        assert_eq!(avatar_value(&body, true).unwrap(), "marble");
        assert_eq!(avatar_value(&body, false), Err(AuthError::VALIDATION));
    }

    async fn document(method: Method, value: Value) -> Result<Value, AuthError> {
        let request = Request::builder()
            .method(method.clone())
            .header("content-type", "application/json")
            .body(axum::body::Body::from(value.to_string()))
            .unwrap();
        let input = Input::from_request(request, &()).await.unwrap();
        settings_document(input, &method)
    }

    #[tokio::test]
    async fn replacement_requires_a_named_object_on_both_versions() {
        for method in [Method::POST, Method::PUT] {
            for bad in [
                json!([]),
                json!(false),
                Value::Null,
                json!(["changed", true, false, true, false, "10:00"]),
                json!([
                    "changed",
                    true,
                    false,
                    true,
                    false,
                    "10:00",
                    0,
                    1,
                    "en",
                    "GMT",
                    {},
                    null
                ]),
            ] {
                let err = document(method.clone(), bad).await.unwrap_err();
                if method == Method::POST {
                    assert_eq!(err, BAD_MODEL);
                } else {
                    assert_eq!(err.status, StatusCode::UNPROCESSABLE_ENTITY);
                }
            }
        }
        let operations = json!([{"op":"replace","path":"/name","value":"雪"}]);
        assert_eq!(
            document(Method::PATCH, operations.clone()).await.unwrap(),
            operations
        );
    }

    #[tokio::test]
    async fn provider_links_are_shape_checked_and_never_accepted_as_edits() {
        for method in [Method::POST, Method::PUT, Method::PATCH] {
            for links in [json!(false), json!("invalid"), json!([]), json!(1)] {
                let value = json!({"name":"changed","extra_settings_links":links});
                assert!(document(method.clone(), value).await.is_err());
            }
            for links in [Value::Null, json!({"provider":"ignored"})] {
                let value = json!({"frontend_settings":[1,2],"extra_settings_links":links});
                assert_eq!(
                    document(method.clone(), value).await.unwrap(),
                    json!({"frontend_settings":[1,2]})
                );
            }
        }
    }

    #[test]
    fn language_length_matches_the_legacy_column() {
        let mut prefs = Settings {
            language: "雪".repeat(50),
            overdue_tasks_reminders_time: "09:00".into(),
            ..Default::default()
        };
        assert!(validate(&prefs).is_ok());
        prefs.language.push('a');
        assert_eq!(validate(&prefs), Err(AuthError::VALIDATION));
    }

    #[test]
    fn nested_patch_and_optional_key_removal() {
        let mut value = json!({"prefs":{"a":1,"b":2},"list":[1,2],"keep":true});
        merge(&mut value, json!({"prefs":{"a":null,"c":3},"list":[4]}));
        assert_eq!(value, json!({"prefs":{"b":2,"c":3},"list":[4],"keep":true}));
    }
    #[test]
    fn validates_legacy_clocks() {
        for value in ["9:00", "09:00", "00:00", "23:59"] {
            assert!(reminder(value))
        }
        for value in ["24:00", "-1:00", "01:60", "9:9", "9:000", "+1:00", "8am"] {
            assert!(!reminder(value))
        }
    }
}
