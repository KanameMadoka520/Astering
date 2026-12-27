use super::{fields::Person, *};
use crate::{external, local, mfa::Factor, token};
use std::collections::BTreeMap;

const ISSUER: &str = "ldap";
impl Person {
    async fn resolve(&self, api: &Api, db: &mut PgConnection) -> Outcome<(token::User, bool)> {
        // Serialize the optional one-way migration from a .81 username subject
        // to an immutable directory ID. Never adopt a local or OpenID account.
        sqlx::query("SELECT pg_advisory_xact_lock(34718,hashtext($1))")
            .bind(format!("ldap\n{}", self.subject))
            .execute(&mut *db)
            .await?;
        let rows: Vec<(i64, String, String)> = sqlx::query_as(
            "SELECT id,subject,coalesce(email,'') FROM users
             WHERE issuer='ldap' AND subject IN ($1,$2) ORDER BY id LIMIT 2 FOR UPDATE",
        )
        .bind(&self.subject)
        .bind(&self.username)
        .fetch_all(&mut *db)
        .await?;
        let id = match rows.as_slice() {
            [(id, subject, _)] if subject == &self.subject => *id,
            [(id, _, email)] if !email.is_empty() && email.eq_ignore_ascii_case(&self.email) => *id,
            [] => {
                external::Profile {
                    issuer: ISSUER,
                    subject: &self.subject,
                    username: &self.username,
                    email: &self.email,
                    name: &self.name,
                    prefix: ISSUER,
                }
                .create(api, db)
                .await?
            }
            _ => return Err(UNAVAILABLE),
        };
        let user = api.lock_user(db, id).await?;
        user.active()?;
        Ok((user, rows.is_empty()))
    }
}

impl Directory {
    async fn sync(&self, db: &mut PgConnection, uid: i64, person: &Person) -> Outcome<()> {
        external::lock(db, ISSUER).await?;
        let mut groups = BTreeMap::new();
        let mut old = vec![];
        let mut new = vec![];
        for group in &person.groups {
            if groups
                .insert(group.id.clone(), (group.name.clone(), &group.description))
                .is_some()
            {
                return Err(UNAVAILABLE);
            }
            if group.dn != group.id {
                old.push(group.dn.as_str());
                new.push(group.id.as_str())
            }
        }
        if !old.is_empty() {
            // Reject ambiguous destination mappings through external::sync.
            // A duplicate stable ID will roll the whole sign-in back.
            sqlx::query(
                "UPDATE teams t SET external_id=g.new FROM
                unnest($1::text[],$2::text[]) AS g(old,new)
                WHERE t.issuer='ldap' AND t.external_id=g.old",
            )
            .bind(old)
            .bind(new)
            .execute(&mut *db)
            .await?;
        }
        let removed = external::sync(db, ISSUER, uid, groups, UNAVAILABLE).await?;
        if !removed.is_empty() {
            self.host.cleanup(db, uid, &removed).await?
        }
        Ok(())
    }

    pub(crate) async fn sign_in(
        &self,
        api: &Api,
        person: Person,
        passcode: String,
        long: bool,
        peer: Option<Extension<ConnectInfo<SocketAddr>>>,
        headers: &HeaderMap,
    ) -> Outcome<Response> {
        let mut tx = api.pool.begin().await?;
        let (user, created) = person.resolve(api, &mut tx).await?;
        let secret: Option<String> = sqlx::query_scalar(
            "SELECT secret FROM totp WHERE user_id=$1 AND enabled ORDER BY id LIMIT 1 FOR SHARE",
        )
        .bind(user.id)
        .fetch_optional(&mut *tx)
        .await?;
        if let Some(secret) = secret {
            tx = api
                .verify_factor(tx, user.id, Factor::Active(secret), passcode)
                .await?;
        }
        sqlx::query("UPDATE users SET subject=$2,email=coalesce(nullif($3,''),email),
              name=coalesce(nullif($4,''),name),updated=timezone('UTC',clock_timestamp())
            WHERE id=$1 AND issuer='ldap' AND (subject IS DISTINCT FROM $2
                OR ($3<>'' AND email IS DISTINCT FROM $3) OR ($4<>'' AND name IS DISTINCT FROM $4))")
            .bind(user.id).bind(&person.subject).bind(&person.email).bind(&person.name)
            .execute(&mut *tx).await?;
        if self.settings.group_sync {
            self.sync(&mut tx, user.id, &person).await?;
            if created {
                api.defaults().after_grants(&mut tx, user.id).await?;
            }
        }
        let response = local::issue_session(
            api,
            &user,
            peer,
            headers,
            tx,
            local::LoginMode::Ordinary(long, token::Delivery::Cookie),
            created,
        )
        .await?;
        if let Some(bytes) = person.avatar {
            self.host.avatar(user.id, person.subject, bytes)
        }
        Ok(response)
    }
}
