//! Mapping of the .81 AUTH_LDAP_* settings. The actual bind and directory
//! queries are performed by identity, not by a service with project access.
use crate::{Application, Shared, config::setting};
use astering_identity::{
    AuthError, IdentityConfig,
    ldap::{Host, Settings},
};
use sqlx::PgConnection;
use std::{
    future::Future,
    pin::Pin,
    sync::{Arc, Weak},
};
use tokio::sync::mpsc;

pub(super) struct Pending(mpsc::Receiver<Photo>);
struct Photo {
    uid: i64,
    subject: String,
    data: Vec<u8>,
}
struct Directory(mpsc::Sender<Photo>);

impl Host for Directory {
    fn cleanup<'a>(
        &'a self,
        db: &'a mut PgConnection,
        user: i64,
        teams: &'a [i64],
    ) -> Pin<Box<dyn Future<Output = Result<(), AuthError>> + Send + 'a>> {
        crate::openid::cleanup(db, user, teams)
    }
    fn avatar(&self, uid: i64, subject: String, data: Vec<u8>) {
        if self.0.try_send(Photo { uid, subject, data }).is_err() {
            tracing::warn!("Directory avatar queue busy; profile picture deferred");
        }
    }
}

impl Pending {
    pub(super) fn listen(mut self, app: Weak<Shared>) {
        tokio::spawn(async move {
            while let Some(photo) = self.0.recv().await {
                let Some(shared) = app.upgrade() else { break };
                let app = Application(shared);
                if app
                    .directory_avatar(photo.uid, &photo.subject, &photo.data)
                    .await
                    .is_err()
                {
                    tracing::warn!("Directory avatar refresh failed");
                }
            }
        });
    }
}
fn flag(key: &str, default: &str) -> Result<bool, &'static str> {
    match setting(key, default).to_ascii_lowercase().as_str() {
        "true" | "1" => Ok(true),
        "false" | "0" => Ok(false),
        _ => Err("Invalid auth.ldap flag"),
    }
}
pub(super) fn configure(auth: &mut IdentityConfig) -> Result<Option<Pending>, &'static str> {
    if !flag("AUTH_LDAP_ENABLED", "false")? {
        return Ok(None);
    }
    let settings = Settings {
        host: setting("AUTH_LDAP_HOST", "localhost"),
        port: setting("AUTH_LDAP_PORT", "389")
            .parse()
            .map_err(|_| "Invalid auth.ldap.port")?,
        tls: flag("AUTH_LDAP_USETLS", "true")?,
        verify: flag("AUTH_LDAP_VERIFYTLS", "true")?,
        ca_pem: crate::config::read("AUTH_LDAP_CA_PEM").map(Into::into),
        bind: setting("AUTH_LDAP_BINDDN", ""),
        password: setting("AUTH_LDAP_BINDPASSWORD", "").into(),
        base: setting("AUTH_LDAP_BASEDN", ""),
        filter: setting("AUTH_LDAP_USERFILTER", ""),
        username: setting("AUTH_LDAP_ATTRIBUTE_USERNAME", "uid"),
        email: setting("AUTH_LDAP_ATTRIBUTE_EMAIL", "mail"),
        display: setting("AUTH_LDAP_ATTRIBUTE_DISPLAYNAME", "displayName"),
        id: setting("AUTH_LDAP_ATTRIBUTE_ID", ""),
        member: setting("AUTH_LDAP_ATTRIBUTE_MEMBERID", "member"),
        avatar: setting("AUTH_LDAP_AVATARSYNCATTRIBUTE", ""),
        group_sync: flag("AUTH_LDAP_GROUPSYNCENABLED", "false")?,
        group_filter: setting(
            "AUTH_LDAP_GROUPSYNCFILTER",
            "(&(objectclass=*)(|(objectclass=group)(objectclass=groupOfNames)))",
        ),
        service_groups: flag("AUTH_LDAP_GROUPSYNCUSESERVICEACCOUNT", "false")?,
    };
    let (sender, receiver) = mpsc::channel(8);
    auth.set_ldap(settings,Arc::new(Directory(sender))).map_err(|_|"Invalid LDAP configuration. Check bind, search filters, secure transport and auth.ldap.ca_pem.")?;
    Ok(Some(Pending(receiver)))
}
