//! Sharing references opaque IDs in encrypted owner settings. A grant is
//! effective only when both the live database row and the binding match.
use super::*;
use axum::{
    extract::{
        Path, Query,
        rejection::{PathRejection, QueryRejection},
    },
    http::StatusCode,
    response::IntoResponse,
    routing::delete,
};
use sqlx::{Postgres, Transaction};
use tokio::runtime::Handle;
const ACTIVE_HUMAN: &str = "SELECT COALESCE(deletion_scheduled_at,TIMESTAMP '0001-01-01')=TIMESTAMP '0001-01-01' FROM users WHERE id=$1";
const SUMMARY: &str = "SELECT source_id,COUNT(*),to_char(MIN(expires_at),'YYYY-MM-DD\"T\"HH24:MI:SS.US\"Z\"') FROM ai_connection_shares
         WHERE owner_id=$1 AND (expires_at IS NULL OR expires_at>now() AT TIME ZONE 'UTC') GROUP BY source_id";
const TARGETS: &str = "WITH people AS (
               SELECT u.id,u.username,COALESCE(u.name,'') AS name,
               u.status=0 AND COALESCE(u.deletion_scheduled_at,TIMESTAMP '0001-01-01')=TIMESTAMP '0001-01-01' AS available,
               g.id AS grant_id,to_char(g.created,'YYYY-MM-DD\"T\"HH24:MI:SS.US\"Z\"') AS created,
               to_char(g.expires_at,'YYYY-MM-DD\"T\"HH24:MI:SS.US\"Z\"') AS expires_at,
               COALESCE(g.expires_at<=now() AT TIME ZONE 'UTC',false) AS expired,
               COALESCE(g.allow_automations,false) AS allow_automations
               FROM users u LEFT JOIN ai_connection_shares g
                   ON g.owner_id=$1 AND g.source_id=$2 AND $2<>'' AND g.recipient_id=u.id
               WHERE u.id<>$1 AND COALESCE(u.bot_owner_id,0)=0
                AND ($3='' OR strpos(lower(u.username),lower($3))>0 OR strpos(lower(u.name),lower($3))>0)
             ), eligible AS (
               SELECT * FROM people WHERE grant_id IS NOT NULL OR (NOT $4 AND available)
             ) SELECT (SELECT COUNT(*) FROM eligible),
                 COALESCE(jsonb_agg(jsonb_strip_nulls(to_jsonb(p)) ORDER BY id),'[]')::text
             FROM (SELECT * FROM eligible ORDER BY id LIMIT $5 OFFSET $6) p";
const ACTIVE_TARGETS: &str = "SELECT id,username FROM users WHERE id=ANY($1) AND status=0 AND COALESCE(bot_owner_id,0)=0
             AND COALESCE(deletion_scheduled_at,TIMESTAMP '0001-01-01')=TIMESTAMP '0001-01-01' ORDER BY id FOR SHARE";
const CLEAN_EXPIRED: &str = "DELETE FROM ai_connection_shares WHERE owner_id=$1 AND source_id=$2
             AND recipient_id=ANY($3) AND expires_at<=now() AT TIME ZONE 'UTC'";
const GRANT: &str = "INSERT INTO ai_connection_shares(id,owner_id,recipient_id,source_id,created,expires_at,allow_automations)
               SELECT gid,$1,recipient,$2,now() AT TIME ZONE 'UTC',
                      CASE WHEN $3::int=0 THEN NULL ELSE (now() AT TIME ZONE 'UTC')+make_interval(days=>$3::int) END,$4
               FROM UNNEST($5::text[],$6::bigint[]) AS grants(gid,recipient) ON CONFLICT DO NOTHING";
const REVOKE: &str = "DELETE FROM ai_connection_shares WHERE owner_id=$1 AND id=$2";
const DESTINATION_IN_USE: &str = "SELECT EXISTS(SELECT 1 FROM ai_connection_shares
 WHERE owner_id=$1 AND source_id=$2 AND (expires_at IS NULL OR expires_at>now() AT TIME ZONE 'UTC'))";
const EDIT_HINT: &str = "SELECT pg_notify('astering_live_v1',
 CASE WHEN source_id=ANY($3) THEN 'a:' ELSE 'c:' END || recipient_id::text)
 FROM ai_connection_shares WHERE owner_id=$1 AND (source_id=ANY($2) OR source_id=ANY($3))
 AND (expires_at IS NULL OR expires_at>now() AT TIME ZONE 'UTC')";

type Tx = Transaction<'static, Postgres>;

pub(super) fn routes() -> Router<Api> {
    Router::new()
        .route("/ai/connection-shares", get(targets).post(grant))
        .route("/ai/connection-shares/{id}", delete(revoke))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Recipient {
    id: i64,
    username: String,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Request {
    #[serde(rename = "$schema")]
    _schema: Option<String>,
    connection_id: String,
    version: String,
    #[serde(deserialize_with = "astering_partial::object::array")]
    recipients: Vec<Recipient>,
    days: i32,
    allow_automations: bool,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Filter {
    connection_id: String,
    version: String,
    q: Option<String>,
    #[serde(default)]
    shared_only: bool,
    page: Option<i64>,
    per_page: Option<i64>,
}

fn error(api: &Api, err: Error) -> Response {
    match err {
        Error::Forbidden => api.failure(StatusCode::FORBIDDEN, "account_management_forbidden"),
        Error::Missing => api.failure(StatusCode::NOT_FOUND, "ai_share_not_found"),
        Error::Changed => api.failure(StatusCode::CONFLICT, "ai_share_changed"),
        Error::InvalidPage => api.invalid(),
        _ => api.failure(StatusCode::SERVICE_UNAVAILABLE, "ai_sharing_unavailable"),
    }
}

fn operator(access: &Access, trusted: &[i64]) -> Result<Tx> {
    let id = access.principal.user_id.get();
    if !trusted.contains(&id) {
        return Err(Error::Forbidden);
    }
    let mut tx = access.guard()?;
    // The identity guard already holds FOR SHARE on the active human and
    // the session. A pending account deletion also revokes sharing authority.
    let allowed = Handle::current()
        .block_on(
            sqlx::query_scalar::<_, bool>(ACTIVE_HUMAN)
                .bind(id)
                .fetch_one(&mut *tx),
        )
        .map_err(|_| Error::Storage)?;
    if !allowed {
        return Err(Error::Forbidden);
    }
    Ok(tx)
}

pub(super) fn destination_in_use(tx: &mut Tx, owner: Owner, source: &str) -> Result<bool> {
    Handle::current()
        .block_on(
            sqlx::query_scalar(DESTINATION_IN_USE)
                .bind(owner.0)
                .bind(source)
                .fetch_one(&mut **tx),
        )
        .map_err(|_| Error::Storage)
}

pub(super) fn notify_edits(tx: &mut Tx, owner: Owner, before: &Value, after: &Value) -> Result<()> {
    let Some(sources) = after["share_sources"].as_object() else {
        return Ok(());
    };
    let mut chat = Vec::new();
    let mut speech = Vec::new();
    for (id, binding) in sources {
        if let (Some(old), Some(new), Some(source)) = (
            owner_card(before, id),
            owner_card(after, id),
            binding.as_str(),
        ) && old != new
        {
            if old["kind"] == "transcription" || new["kind"] == "transcription" {
                speech.push(source);
            } else {
                chat.push(source);
            }
        }
    }
    if !chat.is_empty() || !speech.is_empty() {
        // A text edit only refreshes the directory. Speech changes also recheck active recording.
        Handle::current()
            .block_on(
                sqlx::query(EDIT_HINT)
                    .bind(owner.0)
                    .bind(chat)
                    .bind(speech)
                    .execute(&mut **tx),
            )
            .map_err(|_| Error::Storage)?;
    }
    Ok(())
}

pub(super) fn controls(
    owner: Owner,
    private: &Value,
    tx: &mut Tx,
    public: &mut Value,
    routes: &astering_agent_runtime::trusted_models::ModelRoutes,
) -> Result<()> {
    let rows = Handle::current()
        .block_on(
            sqlx::query_as::<_, (String, i64, Option<String>)>(SUMMARY)
                .bind(owner.0)
                .fetch_all(&mut **tx),
        )
        .map_err(|_| Error::Storage)?;
    let mut out = vec![];
    for c in connections(private) {
        let id = text(c, "id");
        let source = text(&private["share_sources"], id);
        let enabled = c["speech"]["disabled"] != true;
        if owner_card(private, id).is_none() || (!enabled && source.is_empty()) {
            continue;
        }
        let mut item = json!({"connection_id":id,"version":writer::version(c)?,"count":0});
        if let Some((_, count, expiry)) = rows.iter().find(|r| r.0 == source) {
            item["count"] = (*count).into();
            if let Some(expiry) = expiry {
                item["next_expiry"] = expiry.clone().into()
            }
        }
        // Keep old grants revocable after the operator narrows a route.
        if !enabled
            || routes
                .resolve(owner.0, id, true, text(c, "base_url"), protocol(c))
                .is_err()
        {
            item["revoke_only"] = true.into();
        }
        out.push(item);
    }
    public["share_controls"] = Value::Array(out);
    Ok(())
}

pub(super) fn settings_tx(access: &Access, trusted: &[i64]) -> Result<Option<Tx>> {
    if !trusted.contains(&access.principal.user_id.get()) {
        return Ok(None);
    }
    match operator(access, trusted) {
        Err(Error::Forbidden) => Ok(None),
        r => r.map(Some),
    }
}

fn valid_source(id: &str, version: &str) -> bool {
    (1..=80).contains(&id.chars().count()) && version.chars().count() == 64
}

fn source(private: &Value, id: &str, version: &str, automation: bool) -> Result<String> {
    if !valid_source(id, version) {
        return Err(Error::InvalidPage);
    }
    let connection = owner_card(private, id).ok_or(Error::Changed)?;
    if writer::version(connection)? != version || automation && connection["kind"] != "chat" {
        return Err(Error::Changed);
    }
    let key = text(&private["share_sources"], id);
    if !key.is_empty()
        && (Uuid::parse_str(key).is_err()
            || private["share_sources"]
                .as_object()
                .is_none_or(|m| m.values().filter(|v| v.as_str() == Some(key)).count() != 1))
    {
        return Err(Error::InvalidRecord);
    }
    Ok(key.into())
}

async fn targets(
    State(api): State<Api>,
    Extension((owner, principal)): Actor,
    query: std::result::Result<Query<Filter>, QueryRejection>,
) -> Response {
    let Ok(Query(filter)) = query else {
        return api.invalid();
    };
    let trusted = api.operators.clone();
    let access = api.access(principal);
    let per_page = filter.per_page.unwrap_or(25);
    let page = filter.page.unwrap_or(1);
    let search = filter.q.unwrap_or_default();
    // Validate public query shape before the operator-only lookup, just
    // like .81. A syntactically valid request still requires authorization.
    if !valid_source(&filter.connection_id, &filter.version)
        || !(1..=100).contains(&per_page)
        || !(1..=10_000_000).contains(&page)
        || search.chars().count() > 250
        || search.contains('\0')
    {
        return api.invalid();
    }
    let result = api
        .directory
        .job(&api.directory.0.readers, move |inner, cancel| {
            let account = inner.account(owner);
            let _lock = account.settings.lock();
            cancel.check()?;
            let mut tx = operator(&access, &trusted)?;
            let key = source(
                &read(inner, owner)?,
                &filter.connection_id,
                &filter.version,
                false,
            )?;
            let limit = per_page.min(inner.max_page.min(100) as i64);
            // Keep count and rows on one statement snapshot. Search is literal,
            // case-insensitive, and intentionally never searches email addresses.
            let (total, rows) = Handle::current()
                .block_on(
                    sqlx::query_as::<_, (i64, String)>(TARGETS)
                        .bind(owner.0)
                        .bind(key)
                        .bind(search.trim())
                        .bind(filter.shared_only)
                        .bind(limit)
                        .bind((page - 1) * limit)
                        .fetch_one(&mut *tx),
                )
                .map_err(|_| Error::Storage)?;
            Ok(json!({
                "items": serde_json::from_str::<Value>(&rows)?,
                "total": total,
                "page": page,
                "per_page": limit,
                "total_pages": (total+limit-1)/limit,
            }))
        })
        .await;
    match result {
        Ok(page) => api.success("PaginatedAIShareTarget", page),
        Err(e) => error(&api, e),
    }
}

impl Request {
    fn recipients(&self, owner: Owner) -> Result<BTreeMap<i64, &str>> {
        if !(0..=365).contains(&self.days) || !(1..=50).contains(&self.recipients.len()) {
            return Err(Error::InvalidPage);
        }
        let mut ids = BTreeMap::new();
        for r in &self.recipients {
            if r.id <= 0
                || r.id == owner.0
                || r.username.is_empty()
                || r.username.chars().count() > 250
                || ids.insert(r.id, r.username.as_str()).is_some()
            {
                return Err(Error::InvalidPage);
            }
        }
        Ok(ids)
    }

    async fn insert(&self, tx: &mut Tx, owner: Owner, key: &str) -> Result<()> {
        let expected = self.recipients(owner)?;
        let ids = expected.keys().copied().collect::<Vec<_>>();
        let people = sqlx::query_as::<_, (i64, String)>(ACTIVE_TARGETS)
            .bind(&ids)
            .fetch_all(&mut **tx)
            .await
            .map_err(|_| Error::Storage)?;
        if people.len() != ids.len()
            || people
                .iter()
                .any(|(id, name)| expected.get(id) != Some(&name.as_str()))
        {
            return Err(Error::Changed);
        }
        // Reissuing an expired grant always gets a fresh ID. The unique
        // (owner,source,recipient) constraint rejects active and racing grants.
        sqlx::query(CLEAN_EXPIRED)
            .bind(owner.0)
            .bind(key)
            .bind(&ids)
            .execute(&mut **tx)
            .await
            .map_err(|_| Error::Storage)?;
        let grants = ids
            .iter()
            .map(|_| Uuid::new_v4().to_string())
            .collect::<Vec<_>>();
        let count = sqlx::query(GRANT)
            .bind(owner.0)
            .bind(key)
            .bind(self.days)
            .bind(self.allow_automations)
            .bind(grants)
            .bind(&ids)
            .execute(&mut **tx)
            .await
            .map_err(|_| Error::Storage)?
            .rows_affected();
        if count != ids.len() as u64 {
            return Err(Error::Changed);
        }
        Ok(())
    }
}

async fn grant(
    State(api): State<Api>,
    Extension((owner, principal)): Actor,
    input: Body<Request>,
) -> Response {
    let Ok(NamedJson(body)) = input else {
        return api.invalid();
    };
    let access = api.access(principal);
    let trusted = api.operators.clone();
    let result = api
        .directory
        .job(&api.directory.0.writers, move |inner, cancel| {
            let account = inner.account(owner);
            let _lock = account.settings.lock();
            let _lease = inner.settings_lease(owner)?;
            cancel.check()?;
            let mut tx = operator(&access, &trusted)?;
            let mut private = read(inner, owner)?;
            let mut key = source(
                &private,
                &body.connection_id,
                &body.version,
                body.allow_automations,
            )?;
            let c = owner_connection(&private, &body.connection_id).ok_or(Error::Changed)?;
            inner
                .private_models
                .resolve(
                    owner.0,
                    &body.connection_id,
                    true,
                    text(c, "base_url"),
                    protocol(c),
                )
                .map_err(|_| Error::Forbidden)?;
            let fresh = key.is_empty();
            if fresh {
                key = Uuid::new_v4().to_string()
            }
            Handle::current().block_on(body.insert(&mut tx, owner, &key))?;
            if fresh {
                if private["share_sources"].is_null() {
                    private["share_sources"] = json!({})
                }
                private["share_sources"]
                    .as_object_mut()
                    .ok_or(Error::InvalidRecord)?
                    .insert(body.connection_id.clone(), key.into());
                let files = Files::settings(&inner.base, &inner.key, owner, true)?;
                files.save_settings(serde_json::to_vec(&private)?, || cancel.check())?;
            }
            cancel.check()?;
            Handle::current()
                .block_on(tx.commit())
                .map_err(|_| Error::Unknown)?;
            Ok(body.recipients.len())
        })
        .await;
    match result {
        Ok(added) => (
            StatusCode::CREATED,
            api.success("AIShareResultBody", json!({"added":added})),
        )
            .into_response(),
        Err(e) => error(&api, e),
    }
}

async fn revoke(
    State(api): State<Api>,
    Extension((owner, principal)): Actor,
    path: std::result::Result<Path<Uuid>, PathRejection>,
) -> Response {
    let Ok(Path(key)) = path else {
        return api.invalid();
    };
    let access = api.access(principal);
    let trusted = api.operators.clone();
    let result = api
        .directory
        .job(&api.directory.0.writers, move |inner, cancel| {
            let account = inner.account(owner);
            let _lock = account.settings.lock();
            let _lease = inner.settings_lease(owner)?;
            cancel.check()?;
            let mut tx = operator(&access, &trusted)?;
            let count = Handle::current()
                .block_on(
                    sqlx::query(REVOKE)
                        .bind(owner.0)
                        .bind(key.to_string())
                        .execute(&mut *tx),
                )
                .map_err(|_| Error::Storage)?
                .rows_affected();
            if count != 1 {
                return Err(Error::Missing);
            }
            cancel.check()?;
            Handle::current()
                .block_on(tx.commit())
                .map_err(|_| Error::Unknown)
        })
        .await;
    match result {
        Ok(()) => StatusCode::NO_CONTENT.into_response(),
        Err(e) => error(&api, e),
    }
}

#[cfg(test)]
mod shape_tests {
    use super::*;

    #[test]
    fn recipients_must_be_named_in_the_wire_request() {
        let mut body = json!({
            "connection_id": "chat","days": 0, "allow_automations": false,
            "version": "a".repeat(64), "recipients": [[7,"reader"]]
        });
        assert!(serde_json::from_value::<Request>(body.clone()).is_err());
        body["recipients"] = json!([{"id":7,"username":"reader"}]);
        assert!(serde_json::from_value::<Request>(body).is_ok());
    }
}
