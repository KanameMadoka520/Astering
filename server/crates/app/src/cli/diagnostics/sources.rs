//! No directory queries, credential reads or user identifiers in diagnostics.
//! Disabled providers can be intentional. Report data issues without altering
//! configuration, credentials or any rule used to grant access.
use super::Outcome;
use astering_identity::IdentityConfig;
use sqlx::PgConnection;

#[derive(sqlx::FromRow)]
pub(super) struct Counts {
    active: i64,
    no_issuer: i64,
    local_off: i64,
    directory_off: i64,
    unknown_openid: i64,
    no_subject: i64,
    ambiguous_subject: i64,
    ambiguous_team: i64,
}

pub(super) async fn inspect(
    db: &mut PgConnection,
    auth: &IdentityConfig,
    directory: bool,
) -> Outcome<Counts> {
    // Resolution locks both active and inactive rows for an issuer+subject.
    // Count only active human accounts affected by ambiguous bindings.
    sqlx::query_as(
        "WITH candidates AS (
           SELECT status, bot_owner_id, issuer, subject,
                  count(*) OVER(PARTITION BY issuer,subject) AS claims
             FROM users
         )
         SELECT count(*) AS active,
           count(*) FILTER(WHERE coalesce(issuer,'')='') AS no_issuer,
           count(*) FILTER(WHERE issuer='local' AND NOT $1) AS local_off,
           count(*) FILTER(WHERE issuer='ldap' AND NOT $2) AS directory_off,
           count(*) FILTER(WHERE issuer NOT IN ('','local','ldap') AND NOT issuer=ANY($3::text[])) AS unknown_openid,
           count(*) FILTER(WHERE issuer NOT IN ('','local') AND coalesce(btrim(subject),'')='') AS no_subject,
           count(*) FILTER(WHERE issuer NOT IN ('','local') AND subject<>'' AND claims>1) AS ambiguous_subject,
           (SELECT count(*) FROM (
              SELECT issuer,external_id FROM teams WHERE issuer NOT IN ('','local') AND external_id<>''
               GROUP BY issuer,external_id HAVING count(*)>1
           ) duplicates) AS ambiguous_team
           FROM candidates WHERE status=0 AND coalesce(bot_owner_id,0)=0"
    )
    .bind(auth.local_enabled)
    .bind(directory)
    .bind(auth.openid_issuers().collect::<Vec<_>>())
    .fetch_one(db).await.map_err(|_| "Cannot check account and team login sources")
}

impl Counts {
    pub(super) fn report(&self) {
        let warnings = [
            ("accounts without issuer", self.no_issuer),
            ("local accounts with local sign-in disabled", self.local_off),
            (
                "directory accounts with LDAP disabled or invalid",
                self.directory_off,
            ),
            (
                "accounts missing configured OpenID issuer",
                self.unknown_openid,
            ),
            ("external accounts without subject", self.no_subject),
            (
                "external accounts with ambiguous subject",
                self.ambiguous_subject,
            ),
            ("ambiguous external team bindings", self.ambiguous_team),
        ];
        println!("Login sources · {} active human accounts", self.active);
        for (detail, count) in warnings {
            if count > 0 {
                println!("[WARN] Login sources · {detail}={count}");
            }
        }
    }
}
