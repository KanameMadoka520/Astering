//! Resolve existing identities under the same row lock as password login.
//! Failure to satisfy TOTP occurs before profile changes and group grants.
use super::{claims::Person, *};
use crate::{local, registration, token};
use sqlx::{Postgres, Transaction};

struct Account {
    user: token::User,
    managed: bool,
}
async fn unique(db: &mut PgConnection, issuer: &str, subject: &str) -> Outcome<Option<i64>> {
    let matches = sqlx::query_scalar(
        "SELECT id FROM users WHERE issuer=$1 AND subject=$2 LIMIT 2 FOR UPDATE",
    )
    .bind(issuer)
    .bind(subject)
    .fetch_all(db)
    .await?;
    match matches.as_slice() {
        [] => Ok(None),
        [id] => Ok(Some(*id)),
        _ => Err(REJECTED),
    }
}
impl Provider {
    async fn fallback(&self, db: &mut PgConnection, person: &Person) -> Outcome<Option<i64>> {
        let email =
            (self.settings.emailfallback && person.verified_email()).then_some(&person.email);
        let mut usernames = Vec::new();
        if self.settings.usernamefallback {
            usernames.push(person.sub.clone());
            let preferred = person.preferred_username.replace(' ', "-");
            if !preferred.is_empty() && preferred != person.sub {
                usernames.push(preferred)
            }
        }
        if usernames.is_empty() && email.is_none() {
            return Ok(None);
        }
        let rows:Vec<i64>=sqlx::query_scalar("SELECT id FROM users WHERE issuer='local' AND
            ((username=ANY($1) AND ($2::text IS NULL OR email=$2)) OR ($2::text IS NOT NULL AND email=$2))
            ORDER BY id LIMIT 2 FOR UPDATE")
            .bind(usernames).bind(email).fetch_all(db).await?;
        // Never silently pick one owner when the provider identifies two.
        match rows.as_slice() {
            [] => Ok(None),
            [id] => Ok(Some(*id)),
            _ => Err(REJECTED),
        }
    }
    async fn resolve(&self, api: &Api, db: &mut PgConnection, person: &Person) -> Outcome<Account> {
        let issuer = &self.settings.authurl;
        sqlx::query("SELECT pg_advisory_xact_lock(hashtextextended($1, 34718))")
            .bind(format!("{issuer}\n{}", person.sub))
            .execute(&mut *db)
            .await?;
        let (id, managed) = if let Some(id) = unique(db, issuer, &person.sub).await? {
            (id, true)
        } else if let Some(id) = self.fallback(db, person).await? {
            (id, false)
        } else {
            // A configured IdP can provision a non-local account when local
            // self-registration is disabled. Neither password nor role comes
            // from claims. The normal project and views bootstrap still runs.
            let mut username = person.preferred_username.replace(' ', "-");
            if registration::validate_name(&username).is_err()
                || sqlx::query_scalar::<_, bool>(
                    "SELECT exists(SELECT FROM users WHERE username=$1 OR email=$1)",
                )
                .bind(&username)
                .fetch_one(&mut *db)
                .await?
            {
                username = format!("oidc-{}", token::random::<12>()?);
            }
            let now = Utc::now().naive_utc();
            let id=sqlx::query_scalar("INSERT INTO users (username,email,name,password,issuer,subject,status,is_admin,
             pending_email,avatar_provider,avatar_file_id,email_reminders_enabled,discoverable_by_name,
             discoverable_by_email,overdue_tasks_reminders_enabled,overdue_tasks_reminders_time,
             bot_owner_id,week_start,language,timezone,export_file_id,created,updated)
             VALUES ($1,$2,$3,'',$4,$5,0,false,'','initials',0,false,false,false,true,'9:00',
              0,0,'',$6,0,$7,$7) RETURNING id")
                .bind(&username).bind(&person.email).bind(&person.name).bind(issuer).bind(&person.sub)
                .bind(&api.config.timezone).bind(now).fetch_one(&mut *db).await?;
            registration::provision(db, id, &username, now).await?;
            (id, true)
        };
        let user = api.lock_user(db, id).await?;
        user.active()?;
        Ok(Account { user, managed })
    }
    pub(super) async fn sign_in(
        &self,
        api: &Api,
        all: &Providers,
        verified: Verified,
        passcode: String,
        peer: Option<Extension<ConnectInfo<SocketAddr>>>,
        headers: &HeaderMap,
    ) -> Outcome<Response> {
        let mut tx = api.pool.begin().await?;
        let p = &verified.person;
        let Account { user, managed } = self.resolve(api, &mut tx, p).await?;
        let secret: Option<String> = sqlx::query_scalar(
            "SELECT secret FROM totp WHERE user_id=$1 AND enabled ORDER BY id LIMIT 1 FOR SHARE",
        )
        .bind(user.id)
        .fetch_optional(&mut *tx)
        .await?;
        if let Some(totp) = secret {
            tx = api.verify_factor(tx, user.id, totp, passcode).await?;
        }
        if managed {
            sqlx::query("UPDATE users SET name=$2,email=$3,extra_settings_links=$4,updated=clock_timestamp()
                WHERE id=$1 AND issuer=$5 AND subject=$6")
                .bind(user.id).bind(&p.name).bind(&p.email).bind(json!(p.extra_settings_links)).bind(&self.settings.authurl).bind(&p.sub).execute(&mut *tx).await?;
        }
        self.sync(&mut tx, all, user.id, p).await?;
        local::issue_session(
            api,
            &user,
            peer,
            headers,
            tx,
            local::LoginMode::OpenId(&self.key, &verified.hint),
        )
        .await
    }
    async fn sync(
        &self,
        tx: &mut Transaction<'_, Postgres>,
        all: &Providers,
        uid: i64,
        person: &Person,
    ) -> Outcome<()> {
        let issuer = &self.settings.authurl;
        let mut groups = BTreeMap::new();
        for group in &person.vikunja_groups {
            let key = literal(&group.id).ok_or(REJECTED)?;
            let name = format!("{} ({})", group.name, self.settings.name);
            if !short(&key, 250)
                || !short(&group.name, 250)
                || name.chars().count() > 250
                || group.description.len() > 32768
                || group.description.contains('\0')
                || groups.insert(key, (name, &group.description)).is_some()
            {
                return Err(REJECTED);
            }
        }
        sqlx::query("SELECT pg_advisory_xact_lock(hashtextextended($1, 34719))")
            .bind(issuer)
            .execute(&mut **tx)
            .await?;
        let rows:Vec<(i64,String)>=sqlx::query_as("SELECT id,external_id FROM teams WHERE issuer=$1 AND external_id<>'' AND
           (external_id=ANY($2) OR id IN(SELECT team_id FROM team_members WHERE user_id=$3)) ORDER BY id FOR UPDATE")
            .bind(issuer).bind(groups.keys().collect::<Vec<_>>()).bind(uid).fetch_all(&mut **tx).await?;
        let mut current = BTreeMap::new();
        let mut removed = Vec::new();
        for (id, external_id) in rows {
            if !groups.contains_key(&external_id) {
                removed.push(id);
            }
            if current.insert(external_id, id).is_some() {
                return Err(REJECTED);
            }
        }
        let mut ids = Vec::new();
        for (external_id, (name, description)) in groups {
            let id = if let Some(id) = current.get(&external_id) {
                sqlx::query("UPDATE teams SET name=$2,description=$3,updated=clock_timestamp() WHERE id=$1 AND (name IS DISTINCT FROM $2 OR description IS DISTINCT FROM $3)")
                   .bind(id).bind(name).bind(description).execute(&mut **tx).await?;
                *id
            } else {
                sqlx::query_scalar("INSERT INTO teams(name,description,external_id,issuer,is_public,created_by_id,created,updated)
                   VALUES($1,$2,$3,$4,false,$5,now(),now()) RETURNING id")
                    .bind(name).bind(description).bind(external_id).bind(issuer).bind(uid).fetch_one(&mut **tx).await?
            };
            ids.push(id)
        }
        if !ids.is_empty() {
            sqlx::query("INSERT INTO team_members(team_id,user_id,admin,created)
               SELECT id,$1,false,now() FROM unnest($2::bigint[]) AS team(id)
               WHERE NOT EXISTS(SELECT FROM team_members m WHERE m.team_id=team.id AND m.user_id=$1)")
                .bind(uid).bind(ids).execute(&mut **tx).await?;
        }
        if !removed.is_empty() {
            sqlx::query("DELETE FROM team_members WHERE user_id=$1 AND team_id=ANY($2)")
                .bind(uid)
                .bind(&removed)
                .execute(&mut **tx)
                .await?;
            all.host.cleanup(tx, uid, &removed).await?;
        }
        Ok(())
    }
}
