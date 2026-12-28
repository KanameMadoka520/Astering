//! The unlicensed baseline has no invitation entitlements. Only a trusted,
//! server-side license service may provide them. No HTTP, environment, database
//! role or deployment-operator allowlist setting grants either feature.
use crate::{Api, AuthError, token};
use astering_partial::object::NamedJson;
use axum::{
    extract::{
        Path, Query, State,
        rejection::{JsonRejection, PathRejection, QueryRejection},
    },
    http::{HeaderMap, StatusCode},
    response::{IntoResponse, Response},
};
use chrono::{DateTime, NaiveDateTime, Utc};
use serde::Deserialize;
use serde_json::{Value, json};
use sqlx::{PgConnection, Postgres, Transaction};
use std::collections::BTreeSet;

const HIDDEN: AuthError = AuthError::UNLISTED;
const INVALID: AuthError = AuthError::new(
    StatusCode::NOT_FOUND,
    2005,
    "This invite link is invalid or expired.",
);
const MISSING: AuthError = AuthError::new(
    StatusCode::NOT_FOUND,
    2006,
    "This invite link does not exist.",
);
const EXTERNAL: AuthError = AuthError::new(
    StatusCode::BAD_REQUEST,
    2007,
    "Externally managed teams cannot be attached to an invite link.",
);
const NO_TEAM: AuthError = AuthError::new(StatusCode::NOT_FOUND, 6002, "This team does not exist.");

fn grant(api: &Api) -> Result<&crate::licensing::Service, AuthError> {
    api.config
        .verified_features
        .as_deref()
        .filter(|provider| {
            provider.license_info().is_some_and(|info| {
                info.features.iter().any(|f| f == "user_invites")
                    && info.features.iter().any(|f| f == "admin_panel")
            })
        })
        .ok_or(HIDDEN)
}

async fn admin(
    api: &Api,
    headers: &HeaderMap,
) -> Result<Transaction<'static, Postgres>, AuthError> {
    let principal = api.authenticate(headers).await?;
    grant(api)?;
    let mut tx = api.begin_authorized(&principal).await?;
    if !sqlx::query_scalar::<_, bool>("SELECT COALESCE(is_admin,false) FROM users WHERE id=$1")
        .bind(principal.user_id.get())
        .fetch_one(&mut *tx)
        .await?
    {
        return Err(HIDDEN);
    }
    grant(api)?;
    Ok(tx)
}

#[derive(Deserialize)]
pub(super) struct Check {
    #[serde(default)]
    token: String,
}

pub(super) async fn check(
    State(api): State<Api>,
    input: Result<NamedJson<Check>, JsonRejection>,
) -> Result<Response, AuthError> {
    let Some(hash) = digest(&api, Some(&input?.0.token))? else {
        return Err(INVALID);
    };
    let row:Option<(String,bool,Value)>=sqlx::query_as(
        "SELECT l.name,l.skip_email_confirm,COALESCE((SELECT jsonb_agg(jsonb_build_object('id',t.id,'name',t.name) ORDER BY t.id)
           FROM user_invite_link_teams it JOIN teams t ON t.id=it.team_id WHERE it.invite_link_id=l.id),'[]'::jsonb)
         FROM user_invite_links l WHERE token_hash=$1 AND (expires_at IS NULL OR expires_at>clock_timestamp())
           AND (max_uses IS NULL OR uses<max_uses)")
        .bind(hash).fetch_optional(&api.pool).await?;
    let (name, skip, teams) = row.ok_or(INVALID)?;
    Ok(api.response(
        "PublicInviteLink",
        json!({"name":name,"teams":teams,"skip_email_confirm":skip}),
    ))
}

pub(super) fn digest(api: &Api, token: Option<&str>) -> Result<Option<String>, AuthError> {
    let Some(token) = token else { return Ok(None) };
    if token.is_empty()
        || api.legacy
        || !api
            .config
            .verified_features
            .as_ref()
            .is_some_and(|f| f.user_invites())
    {
        return Err(INVALID);
    }
    Ok(Some(token::digest(token)))
}

pub(super) struct Claim {
    id: i64,
    pub(super) skip: bool,
}

pub(super) async fn claim(db: &mut PgConnection, hash: &str) -> Result<Claim, AuthError> {
    // Check expiry again after acquiring the lock: a slow previous claimant
    // must not turn a token that expired while waiting into a successful use.
    let id: i64 =
        sqlx::query_scalar("SELECT id FROM user_invite_links WHERE token_hash=$1 FOR UPDATE")
            .bind(hash)
            .fetch_optional(&mut *db)
            .await?
            .ok_or(INVALID)?;
    let skip = sqlx::query_scalar(
        "UPDATE user_invite_links SET uses=uses+1,updated=clock_timestamp()
        WHERE id=$1 AND (expires_at IS NULL OR expires_at>clock_timestamp())
        AND (max_uses IS NULL OR uses<max_uses) RETURNING skip_email_confirm",
    )
    .bind(id)
    .fetch_optional(db)
    .await?
    .ok_or(INVALID)?;
    Ok(Claim { id, skip })
}

impl Claim {
    pub(super) async fn assign(
        self,
        db: &mut PgConnection,
        uid: i64,
        now: NaiveDateTime,
    ) -> Result<Vec<i64>, AuthError> {
        let teams: Vec<(i64, bool)> = sqlx::query_as(
            "SELECT t.id,COALESCE(t.external_id,'')<>''
            FROM teams t JOIN user_invite_link_teams it ON it.team_id=t.id
            WHERE it.invite_link_id=$1 ORDER BY t.id FOR UPDATE OF t",
        )
        .bind(self.id)
        .fetch_all(&mut *db)
        .await?;
        if teams.iter().any(|(_, external)| *external) {
            return Err(INVALID);
        }
        let ids = teams.into_iter().map(|(id, _)| id).collect::<Vec<_>>();
        sqlx::query(
            "INSERT INTO team_members(team_id,user_id,admin,created)
            SELECT id,$1,false,$2 FROM unnest($3::bigint[]) AS teams(id)",
        )
        .bind(uid)
        .bind(now)
        .bind(&ids)
        .execute(db)
        .await?;
        Ok(ids)
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Create {
    name: String,
    #[serde(default)]
    team_ids: Vec<i64>,
    max_uses: Option<i64>,
    expires_at: Option<DateTime<Utc>>,
    #[serde(default)]
    skip_email_confirm: bool,
    #[serde(rename = "$schema")]
    _schema: Option<String>,
}

async fn insert(db: &mut PgConnection, uid: i64, form: Create) -> Result<(i64, String), AuthError> {
    let name = form.name.trim();
    if name.is_empty()
        || form.name.chars().count() > 250
        || name.contains('\0')
        || form.max_uses.is_some_and(|limit| limit < 1)
        || form.expires_at.is_some_and(|date| date <= Utc::now())
    {
        return Err(AuthError::VALIDATION);
    }
    let existing: Vec<(i64, bool)> = sqlx::query_as(
        "SELECT id,COALESCE(external_id,'')<>'' FROM teams WHERE id=ANY($1) ORDER BY id FOR SHARE",
    )
    .bind(&form.team_ids)
    .fetch_all(&mut *db)
    .await?;
    let ids = form.team_ids.into_iter().collect::<BTreeSet<_>>();
    if ids.len() != existing.len() {
        return Err(NO_TEAM);
    }
    if existing.iter().any(|(_, external)| *external) {
        return Err(EXTERNAL);
    }
    let secret = token::random::<32>()?;
    let now = Utc::now().naive_utc();
    let id = sqlx::query_scalar(
        "INSERT INTO user_invite_links
        (name,token_hash,max_uses,uses,expires_at,skip_email_confirm,created_by_id,created,updated)
        VALUES($1,$2,$3,0,$4,$5,$6,$7,$7) RETURNING id",
    )
    .bind(name)
    .bind(token::digest(&secret))
    .bind(form.max_uses)
    .bind(form.expires_at.map(|d| d.naive_utc()))
    .bind(form.skip_email_confirm)
    .bind(uid)
    .bind(now)
    .fetch_one(&mut *db)
    .await?;
    sqlx::query(
        "INSERT INTO user_invite_link_teams(invite_link_id,team_id,created)
        SELECT $1,id,$2 FROM unnest($3::bigint[]) AS teams(id)",
    )
    .bind(id)
    .bind(now)
    .bind(ids.into_iter().collect::<Vec<_>>())
    .execute(db)
    .await?;
    Ok((id, secret))
}

pub(super) async fn create(
    State(api): State<Api>,
    headers: HeaderMap,
    input: Result<NamedJson<Create>, JsonRejection>,
) -> Result<Response, AuthError> {
    let mut tx = admin(&api, &headers).await?;
    let uid = api.config.parse_access(&headers)?.user_id.get();
    let (id, secret) = insert(&mut tx, uid, input?.0).await?;
    let mut item = details(&mut tx, &[id]).await?.pop().ok_or(MISSING)?;
    let trusted = grant(&api)?;
    tx.commit().await?;
    trusted.record_admin(uid, crate::admin::Event::InviteCreated(id));
    // The secret appears in exactly one private response, never the listing.
    item["token"] = secret.into();
    Ok((StatusCode::CREATED, api.response("UserInviteLink", item)).into_response())
}

async fn details(db: &mut PgConnection, ids: &[i64]) -> Result<Vec<Value>, AuthError> {
    Ok(sqlx::query_scalar(
        "WITH memberships AS (
            SELECT it.invite_link_id,jsonb_agg(jsonb_build_object('id',t.id,'name',t.name) ORDER BY t.id) AS teams
            FROM user_invite_link_teams it JOIN teams t ON t.id=it.team_id
            WHERE it.invite_link_id=ANY($1) GROUP BY it.invite_link_id
        ) SELECT jsonb_build_object(
            'id',l.id,'name',l.name,'max_uses',l.max_uses,'uses',l.uses,
            'expires_at',l.expires_at AT TIME ZONE 'UTC','skip_email_confirm',l.skip_email_confirm,
            'created',l.created AT TIME ZONE 'UTC','updated',l.updated AT TIME ZONE 'UTC',
            'teams',COALESCE(m.teams,'[]'::jsonb),
            'created_by',CASE WHEN u.id IS NULL THEN NULL ELSE jsonb_build_object(
              'id',u.id,'name',COALESCE(u.name,''),'username',u.username,
              'created',u.created AT TIME ZONE 'UTC','updated',u.updated AT TIME ZONE 'UTC') END)
        FROM user_invite_links l LEFT JOIN users u ON u.id=l.created_by_id
        LEFT JOIN memberships m ON m.invite_link_id=l.id WHERE l.id=ANY($1) ORDER BY l.id DESC")
        .bind(ids).fetch_all(db).await?)
}

#[derive(Deserialize, Default)]
#[serde(default)]
pub(super) struct List {
    q: String,
    page: Option<i64>,
    per_page: Option<i64>,
}

impl List {
    fn bounds(&self, api: &Api) -> Result<(i64, i64, i64), AuthError> {
        let page = self.page.unwrap_or(1);
        let max = i64::from(api.config.max_items_per_page.max(1));
        let size = self.per_page.unwrap_or(max).min(max);
        if page < 1 || size < 1 {
            return Err(AuthError::VALIDATION);
        }
        Ok((
            page,
            size,
            (page - 1).checked_mul(size).ok_or(AuthError::VALIDATION)?,
        ))
    }
    fn response(
        &self,
        api: &Api,
        name: &str,
        items: Vec<Value>,
        total: i64,
    ) -> Result<Response, AuthError> {
        let (page, size, _) = self.bounds(api)?;
        Ok(api.response(
            name,
            json!({"items":items,"total":total,"page":page,
            "per_page":size,"total_pages":total/size+i64::from(total%size>0)}),
        ))
    }
}

// Keep malformed pagination and IDs behind the same authentication and
// feature checks as well-formed requests. Axum otherwise rejects them first.
pub(super) async fn list(
    State(api): State<Api>,
    headers: HeaderMap,
    params: Result<Query<List>, QueryRejection>,
) -> Result<Response, AuthError> {
    let mut tx = admin(&api, &headers).await?;
    let Query(params) = params.map_err(|e| AuthError::new(e.status(), 0, "Invalid query."))?;
    let (_, size, offset) = params.bounds(&api)?;
    let (ids,total):(Vec<i64>,i64)=sqlx::query_as(
        "SELECT ARRAY(SELECT id FROM user_invite_links ORDER BY id DESC LIMIT $1 OFFSET $2),COUNT(*) FROM user_invite_links")
        .bind(size).bind(offset).fetch_one(&mut *tx).await?;
    let items = details(&mut tx, &ids).await?;
    tx.commit().await?;
    params.response(&api, "PaginatedUserInviteLink", items, total)
}

pub(super) async fn teams(
    State(api): State<Api>,
    headers: HeaderMap,
    params: Result<Query<List>, QueryRejection>,
) -> Result<Response, AuthError> {
    let mut tx = admin(&api, &headers).await?;
    let Query(params) = params.map_err(|e| AuthError::new(e.status(), 0, "Invalid query."))?;
    let (_, size, offset) = params.bounds(&api)?;
    let (values,total):(Value,i64)=sqlx::query_as(
        "WITH visible AS (SELECT id,name FROM teams WHERE COALESCE(external_id,'')=''
           AND position(lower($1) in lower(name))>0)
        SELECT COALESCE((SELECT jsonb_agg(to_jsonb(page)) FROM
          (SELECT id,name FROM visible ORDER BY id LIMIT $2 OFFSET $3)page),'[]'::jsonb),COUNT(*) FROM visible")
        .bind(&params.q).bind(size).bind(offset).fetch_one(&mut *tx).await?;
    tx.commit().await?;
    let Value::Array(items) = values else {
        return Err(AuthError::INTERNAL);
    };
    params.response(&api, "PaginatedInviteLinkTeam", items, total)
}

async fn remove(db: &mut PgConnection, id: i64) -> Result<(), AuthError> {
    sqlx::query_scalar::<_, i64>("SELECT id FROM user_invite_links WHERE id=$1 FOR UPDATE")
        .bind(id)
        .fetch_optional(&mut *db)
        .await?
        .ok_or(MISSING)?;
    sqlx::query("DELETE FROM user_invite_link_teams WHERE invite_link_id=$1")
        .bind(id)
        .execute(&mut *db)
        .await?;
    sqlx::query("DELETE FROM user_invite_links WHERE id=$1")
        .bind(id)
        .execute(db)
        .await?;
    Ok(())
}

pub(super) async fn delete(
    State(api): State<Api>,
    headers: HeaderMap,
    id: Result<Path<i64>, PathRejection>,
) -> Result<StatusCode, AuthError> {
    let mut tx = admin(&api, &headers).await?;
    let Path(id) = id.map_err(|e| AuthError::new(e.status(), 0, "Invalid invitation ID."))?;
    let uid = api.config.parse_access(&headers)?.user_id.get();
    remove(&mut tx, id).await?;
    let trusted = grant(&api)?;
    tx.commit().await?;
    trusted.record_admin(uid, crate::admin::Event::InviteDeleted(id));
    Ok(StatusCode::NO_CONTENT)
}

#[cfg(test)]
mod tests {
    use super::*;
    use sqlx::{Connection, postgres::PgConnectOptions};
    // Storage semantics only. Never enable licensed HTTP routes for this test.
    #[tokio::test]
    #[ignore = "requires isolated identity PostgreSQL .81 schema"]
    async fn temporary_link_storage_transaction() {
        let options: PgConnectOptions = std::env::var("DATABASE_URL").unwrap().parse().unwrap();
        assert_eq!(options.get_database(), Some("identity"));
        let mut db = PgConnection::connect_with(&options).await.unwrap();
        for table in [
            "users",
            "teams",
            "team_members",
            "user_invite_links",
            "user_invite_link_teams",
        ] {
            sqlx::query(&format!(
                "CREATE TEMP TABLE {table} (LIKE public.{table} INCLUDING ALL)"
            ))
            .execute(&mut db)
            .await
            .unwrap();
            sqlx::query(&format!("CREATE TEMP SEQUENCE {table}_test_seq"))
                .execute(&mut db)
                .await
                .unwrap();
            sqlx::query(&format!("ALTER TABLE pg_temp.{table} ALTER COLUMN id SET DEFAULT nextval('pg_temp.{table}_test_seq')"))
                .execute(&mut db).await.unwrap();
        }
        sqlx::query("INSERT INTO pg_temp.users(username,created,updated) VALUES ('admin',now(),now()),('new',now(),now())")
            .execute(&mut db).await.unwrap();
        sqlx::query(
            "INSERT INTO pg_temp.teams(name,external_id,created_by_id,created,updated) VALUES
            ('local','',1,now(),now()),('external','remote',1,now(),now())",
        )
        .execute(&mut db)
        .await
        .unwrap();
        let body = |teams: Vec<i64>| Create {
            name: "Demo".into(),
            team_ids: teams,
            max_uses: Some(1),
            expires_at: None,
            skip_email_confirm: true,
            _schema: None,
        };
        assert_eq!(
            insert(&mut db, 1, body(vec![2])).await.unwrap_err(),
            EXTERNAL
        );
        assert_eq!(
            insert(&mut db, 1, body(vec![3])).await.unwrap_err(),
            NO_TEAM
        );
        let (id, secret) = insert(&mut db, 1, body(vec![1, 1])).await.unwrap();
        let hash = token::digest(&secret);
        let rows = details(&mut db, &[id]).await.unwrap();
        assert_eq!(rows[0]["teams"], json!([{"id":1,"name":"local"}]));
        assert!(rows[0].get("token").is_none() && rows[0].get("token_hash").is_none());
        let mut tx = db.begin().await.unwrap();
        claim(&mut tx, &hash)
            .await
            .unwrap()
            .assign(&mut tx, 2, Utc::now().naive_utc())
            .await
            .unwrap();
        tx.rollback().await.unwrap();
        assert_eq!(details(&mut db, &[id]).await.unwrap()[0]["uses"], 0);
        let mut tx = db.begin().await.unwrap();
        let invite = claim(&mut tx, &hash).await.unwrap();
        assert!(invite.skip);
        invite
            .assign(&mut tx, 2, Utc::now().naive_utc())
            .await
            .unwrap();
        tx.commit().await.unwrap();
        assert!(matches!(claim(&mut db, &hash).await, Err(INVALID)));
        remove(&mut db, id).await.unwrap();
        assert!(matches!(claim(&mut db, &hash).await, Err(INVALID)));
        assert_eq!(
            sqlx::query_as::<_, (i64, i64, bool)>(
                "SELECT team_id,user_id,admin FROM pg_temp.team_members"
            )
            .fetch_all(&mut db)
            .await
            .unwrap(),
            vec![(1, 2, false)]
        );
        let (expired, s) = insert(&mut db, 1, body(vec![])).await.unwrap();
        sqlx::query(
            "UPDATE pg_temp.user_invite_links SET expires_at=now()-INTERVAL '1 minute' WHERE id=$1",
        )
        .bind(expired)
        .execute(&mut db)
        .await
        .unwrap();
        assert!(matches!(
            claim(&mut db, &token::digest(&s)).await,
            Err(INVALID)
        ));
    }
}
