//! Provision trusted, password-less directory accounts and synchronize the
//! identifier space of a single provider. Neither profile nor team data can
//! elevate a role. Callers hold the identity and provider locks.
use crate::{Api, AuthError, registration, token};
use chrono::Utc;
use sqlx::PgConnection;
use std::collections::BTreeMap;

pub(super) struct Profile<'a> {
    pub username: &'a str,
    pub name: &'a str,
    pub email: &'a str,
    pub issuer: &'a str,
    pub subject: &'a str,
    pub prefix: &'a str,
}
impl Profile<'_> {
    pub async fn create(&self, api: &Api, db: &mut PgConnection) -> Result<i64, AuthError> {
        let mut username = self.username.replace(' ', "-");
        if registration::validate_name(&username).is_err()
            || sqlx::query_scalar::<_, bool>(
                "SELECT exists(SELECT FROM users WHERE username=$1 OR email=$1)",
            )
            .bind(&username)
            .fetch_one(&mut *db)
            .await?
        {
            username = format!("{}-{}", self.prefix, token::random::<12>()?);
        }
        let now = Utc::now().naive_utc();
        let id=sqlx::query_scalar("INSERT INTO users (username,email,name,password,issuer,subject,status,is_admin,
             pending_email,avatar_provider,avatar_file_id,email_reminders_enabled,discoverable_by_name,
             discoverable_by_email,overdue_tasks_reminders_enabled,overdue_tasks_reminders_time,
             bot_owner_id,week_start,language,timezone,export_file_id,created,updated)
             VALUES ($1,$2,$3,'',$4,$5,0,false,'','initials',0,false,false,false,true,'9:00',
              0,0,'',$6,0,$7,$7) RETURNING id")
                .bind(&username).bind(self.email).bind(self.name).bind(self.issuer).bind(self.subject)
                .bind(&api.config.timezone).bind(now).fetch_one(&mut *db).await?;
        registration::provision(db, id, &username, now).await?;

        Ok(id)
    }
}

pub(super) async fn lock(db: &mut PgConnection, issuer: &str) -> Result<(), AuthError> {
    sqlx::query("SELECT pg_advisory_xact_lock(hashtextextended($1, 34719))")
        .bind(issuer)
        .execute(db)
        .await?;
    Ok(())
}
pub(super) async fn sync(
    db: &mut PgConnection,
    issuer: &str,
    uid: i64,
    groups: BTreeMap<String, (String, &String)>,
    reject: AuthError,
) -> Result<Vec<i64>, AuthError> {
    let rows:Vec<(i64,String)>=sqlx::query_as("SELECT id,external_id FROM teams WHERE issuer=$1 AND external_id<>'' AND
           (external_id=ANY($2) OR id IN(SELECT team_id FROM team_members WHERE user_id=$3)) ORDER BY id FOR UPDATE")
            .bind(issuer).bind(groups.keys().collect::<Vec<_>>()).bind(uid).fetch_all(&mut *db).await?;
    let mut current = BTreeMap::new();
    let mut removed = Vec::new();
    for (id, external_id) in rows {
        if !groups.contains_key(&external_id) {
            removed.push(id);
        }
        if current.insert(external_id, id).is_some() {
            return Err(reject);
        }
    }
    let mut ids = Vec::new();
    for (external_id, (name, description)) in groups {
        let id = if let Some(id) = current.get(&external_id) {
            sqlx::query("UPDATE teams SET name=$2,description=$3,updated=clock_timestamp() WHERE id=$1 AND (name IS DISTINCT FROM $2 OR description IS DISTINCT FROM $3)")
                   .bind(id).bind(name).bind(description).execute(&mut *db).await?;
            *id
        } else {
            sqlx::query_scalar("INSERT INTO teams(name,description,external_id,issuer,is_public,created_by_id,created,updated)
                   VALUES($1,$2,$3,$4,false,$5,now(),now()) RETURNING id")
                    .bind(name).bind(description).bind(external_id).bind(issuer).bind(uid).fetch_one(&mut *db).await?
        };
        ids.push(id)
    }
    if !ids.is_empty() {
        sqlx::query("INSERT INTO team_members(team_id,user_id,admin,created)
               SELECT id,$1,false,now() FROM unnest($2::bigint[]) AS team(id)
               WHERE NOT EXISTS(SELECT FROM team_members m WHERE m.team_id=team.id AND m.user_id=$1)")
                .bind(uid).bind(ids).execute(&mut *db).await?;
    }
    if !removed.is_empty() {
        sqlx::query("DELETE FROM team_members WHERE user_id=$1 AND team_id=ANY($2)")
            .bind(uid)
            .bind(&removed)
            .execute(&mut *db)
            .await?;
    }
    Ok(removed)
}
