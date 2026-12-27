//! Resolve existing identities under the same row lock as password login.
//! Failure to satisfy TOTP occurs before profile changes and group grants.
use super::{claims::Person, *};
use crate::{external, local, mfa::Factor, token};
use sqlx::{Postgres, Transaction};

struct Account {
    user: token::User,
    managed: bool,
    created: bool,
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
        sqlx::query("SELECT pg_advisory_xact_lock(34718,hashtext($1))")
            .bind(format!("{issuer}\n{}", person.sub))
            .execute(&mut *db)
            .await?;
        let (id, managed, created) = if let Some(id) = unique(db, issuer, &person.sub).await? {
            (id, true, false)
        } else if let Some(id) = self.fallback(db, person).await? {
            (id, false, false)
        } else {
            // A configured IdP can provision a non-local account when local
            // self-registration is disabled. Neither password nor role comes
            // from claims. The normal project and views bootstrap still runs.
            let id = external::Profile {
                issuer,
                subject: &person.sub,
                username: &person.preferred_username,
                name: &person.name,
                email: &person.email,
                prefix: "oidc",
            }
            .create(api, db)
            .await?;
            (id, true, true)
        };
        let user = api.lock_user(db, id).await?;
        user.active()?;
        Ok(Account {
            user,
            managed,
            created,
        })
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
        let Account {
            user,
            managed,
            created,
        } = self.resolve(api, &mut tx, p).await?;
        let secret: Option<String> = sqlx::query_scalar(
            "SELECT secret FROM totp WHERE user_id=$1 AND enabled ORDER BY id LIMIT 1 FOR SHARE",
        )
        .bind(user.id)
        .fetch_optional(&mut *tx)
        .await?;
        if let Some(totp) = secret {
            tx = api
                .verify_factor(tx, user.id, Factor::Active(totp), passcode)
                .await?;
        }
        let picture = if managed {
            let updated:chrono::NaiveDateTime = sqlx::query_scalar(
                "UPDATE users SET name=$2,email=$3,extra_settings_links=$4,updated=clock_timestamp()
                WHERE id=$1 AND issuer=$5 AND subject=$6 RETURNING updated")
                .bind(user.id).bind(&p.name).bind(&p.email).bind(json!(p.extra_settings_links))
                .bind(&self.settings.authurl).bind(&p.sub).fetch_one(&mut *tx).await?;
            // Some(None) means a provider stopped returning the photo.
            // None means it sent an unusable or out-of-scope address. An
            // invalid suggestion must not reset a previously valid picture.
            let action = match p.picture.as_deref() {
                None | Some("") => Some(None),
                Some(raw) if raw.len() <= 2048 => self
                    .endpoint(raw)
                    .ok()
                    .filter(|url| url.as_str() == raw)
                    .map(Some),
                _ => None,
            };
            action.map(|url| Picture {
                uid: user.id,
                first_login: created,
                provider: self.key.clone(),
                issuer: self.settings.authurl.clone(),
                subject: p.sub.clone(),
                updated,
                url,
            })
        } else {
            None
        };
        self.sync(&mut tx, all, user.id, p).await?;
        if created {
            api.defaults().after_grants(&mut tx, user.id).await?;
        }
        let reply = local::issue_session(
            api,
            &user,
            peer,
            headers,
            tx,
            local::LoginMode::OpenId(&self.key, &verified.hint),
            created,
        )
        .await?;
        if let Some(picture) = picture {
            all.host.picture(picture);
        }
        Ok(reply)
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
        external::lock(tx, issuer).await?;
        let removed = external::sync(tx, issuer, uid, groups, REJECTED).await?;
        if !removed.is_empty() {
            all.host.cleanup(tx, uid, &removed).await?
        }
        Ok(())
    }
}
