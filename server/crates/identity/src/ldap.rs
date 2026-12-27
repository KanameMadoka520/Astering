//! .81 LDAP login. A deployment chooses this one trusted directory.
//! Credentials are never stored. Network communication, group enumeration
//! and provider-specific parsing all finish before a DB transaction starts.
use crate::{Api, AuthError, Identity, IdentityConfig, openid::UNAVAILABLE};
use axum::{Extension, extract::ConnectInfo, http::HeaderMap, response::Response};
use ldap3::ldap_escape;
use sqlx::PgConnection;
use std::{future::Future, net::SocketAddr, pin::Pin, sync::Arc, time::Duration};
use tokio::sync::Semaphore;
use zeroize::Zeroizing;

mod account;
mod fields;
mod lookup;
mod transport;

type Outcome<T> = Result<T, AuthError>;
pub trait Host: Send + Sync {
    fn cleanup<'a>(
        &'a self,
        db: &'a mut PgConnection,
        user: i64,
        teams: &'a [i64],
    ) -> Pin<Box<dyn Future<Output = Outcome<()>> + Send + 'a>>;
    fn avatar(&self, user: i64, subject: String, bytes: Vec<u8>);
}

pub struct Settings {
    pub host: String,
    pub port: u16,
    pub tls: bool,
    pub verify: bool,
    pub ca_pem: Option<Zeroizing<String>>,
    pub bind: String,
    pub password: Zeroizing<String>,
    pub base: String,
    pub filter: String,
    pub username: String,
    pub email: String,
    pub display: String,
    pub id: String,
    pub member: String,
    pub avatar: String,
    pub group_sync: bool,
    pub group_filter: String,
    pub service_groups: bool,
}
fn clean(value: &str, limit: usize) -> bool {
    !value.is_empty() && value.chars().count() <= limit && !value.chars().any(char::is_control)
}
fn attribute(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 128
        && value
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || b";.-".contains(&c))
}

impl Settings {
    fn validate(&self) -> Outcome<String> {
        let host = url::Host::parse(&self.host).map_err(|_| AuthError::CONFIG)?;
        if self.port == 0
            || self.host.contains(['/', ':', '?', '#', '@']) && !matches!(host, url::Host::Ipv6(_))
            || self.bind.is_empty() != self.password.is_empty()
            || (!self.bind.is_empty() && !clean(&self.bind, 4096))
            || !clean(&self.base, 4096)
            || !(self.filter.contains("%s") || self.filter.contains("%[1]s"))
            || !clean(&self.filter, 8192)
            || ldap3::parse_filter(self.user_query("sample")).is_err()
            || [&self.username, &self.email, &self.display, &self.member]
                .iter()
                .any(|a| !attribute(a))
            || [&self.id, &self.avatar]
                .iter()
                .any(|a| !a.is_empty() && !attribute(a))
            || (self.group_sync
                && (!clean(&self.group_filter, 8192)
                    || ldap3::parse_filter(self.group_query("sample", "sample").0).is_err()))
        {
            return Err(AuthError::CONFIG);
        }
        // Support a local plaintext relay only when explicitly selected.
        // Remote directory connections always verify the server certificate.
        let local = match &host {
            url::Host::Ipv4(ip) => ip.is_loopback(),
            url::Host::Ipv6(ip) => ip.is_loopback(),
            _ => false,
        };
        if !self.verify || !self.tls && (!local || self.ca_pem.is_some()) {
            return Err(AuthError::CONFIG);
        }
        let protocol = if self.tls { "ldaps" } else { "ldap" };
        Ok(format!("{protocol}://{host}:{}", self.port))
    }

    fn user_query(&self, name: &str) -> String {
        self.filter
            .replace("%[1]s", "%s")
            .replace("%s", &ldap_escape(name))
    }
    // Substitute in a single pass so literal text in a DN or username
    // cannot introduce a second placeholder.
    fn group_query(&self, dn: &str, username: &str) -> (String, bool) {
        let mut filter = self.group_filter.as_str();
        let mut out = String::new();
        let mut personal = false;
        while let Some((before, rest)) = filter.split_once('{') {
            out.push_str(before);
            if let Some(after) = rest.strip_prefix("userdn}") {
                out.push_str(&ldap_escape(dn));
                filter = after;
                personal = true;
            } else if let Some(after) = rest.strip_prefix("username}") {
                out.push_str(&ldap_escape(username));
                filter = after;
                personal = true;
            } else {
                out.push('{');
                filter = rest;
            }
        }
        out.push_str(filter);
        (out, personal)
    }
}

pub(super) struct Directory {
    settings: Settings,
    tls: Option<transport::Trust>,
    url: String,
    slots: Semaphore,
    host: Arc<dyn Host>,
}
impl IdentityConfig {
    pub fn set_ldap(&mut self, mut settings: Settings, host: Arc<dyn Host>) -> Outcome<()> {
        let url = settings.validate()?;
        self.ldap = Some(Arc::new(Directory {
            url,
            tls: settings
                .ca_pem
                .take()
                .map(|pem| transport::client(&pem))
                .transpose()?,
            settings,
            host,
            slots: Semaphore::new(8),
        }));
        Ok(())
    }
}
impl Identity {
    pub fn ldap_enabled(&self) -> bool {
        self.config.ldap.is_some()
    }
    pub async fn prepare_ldap(&self) -> Outcome<()> {
        let Some(directory) = self.config.ldap.as_ref() else {
            return Ok(());
        };
        for delay in [0, 250, 750] {
            tokio::time::sleep(Duration::from_millis(delay)).await;
            if matches!(
                tokio::time::timeout(Duration::from_secs(5), directory.probe()).await,
                Ok(Ok(()))
            ) {
                return Ok(());
            }
        }
        Err(UNAVAILABLE)
    }
}

impl Directory {
    pub(super) async fn authenticate(
        &self,
        username: &str,
        password: &str,
    ) -> Outcome<Option<fields::Person>> {
        if !clean(username, 512)
            || password.is_empty()
            || password.len() > 4096
            || password.contains('\0')
        {
            return Err(AuthError::PASSWORD);
        }
        let _slot = self.slots.try_acquire().map_err(|_| UNAVAILABLE)?;
        tokio::time::timeout(Duration::from_secs(15), self.lookup(username, password))
            .await
            .map_err(|_| UNAVAILABLE)?
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn sample() -> Settings {
        Settings {
            host: "localhost".into(),
            port: 636,
            tls: true,
            verify: true,
            ca_pem: None,
            bind: String::new(),
            password: Zeroizing::new(String::new()),
            base: "dc=example,dc=test".into(),
            filter: "(|(uid=%[1]s)(mail=%s))".into(),
            username: "uid".into(),
            email: "mail".into(),
            display: "displayName".into(),
            id: String::new(),
            avatar: String::new(),
            member: "member".into(),
            group_filter: "(|(member={userdn})(memberUid={username}))".into(),
            group_sync: true,
            service_groups: false,
        }
    }

    #[test]
    fn only_deployment_loopback_can_disable_tls() {
        let mut s = sample();
        assert_eq!(s.validate().unwrap(), "ldaps://localhost:636");
        s.tls = false;
        assert!(s.validate().is_err());
        s.host = "127.0.0.1".into();
        assert_eq!(s.validate().unwrap(), "ldap://127.0.0.1:636");
        s.ca_pem = Some(String::new().into());
        assert!(s.validate().is_err());
        s.ca_pem = None;
        s.verify = false;
        assert!(s.validate().is_err());
        s.tls = true;
        assert!(s.validate().is_err());
    }

    #[test]
    fn placeholders_are_substituted_once_and_values_escaped() {
        let mut s = sample();
        let name = "*,a{userdn}";
        let dn = "uid={username},dc=example";
        assert_eq!(
            s.user_query(name),
            format!("(|(uid={0})(mail={0}))", ldap_escape(name))
        );
        assert_eq!(
            s.group_query(dn, name),
            (
                format!(
                    "(|(member={})(memberUid={}))",
                    ldap_escape(dn),
                    ldap_escape(name)
                ),
                true
            )
        );
        s.group_filter = "(objectClass=groupOfNames)".into();
        assert_eq!(s.group_query(dn, name), (s.group_filter.clone(), false));
        s.filter = "(uid=%[1]s)".into();
        assert!(s.validate().is_ok());
        s.filter = "(uid=*)".into();
        assert!(s.validate().is_err());
    }
}
