//! Native Astering services. Deployment controls availability. A module is
//! never an account role or a project grant, even when enabled by default.
use crate::{
    Identity, IdentityConfig,
    admin::Event,
    audit::{AuditOptions, Boundary, Writer},
};
use std::sync::Arc;

#[derive(Default, Debug, Clone, Copy, PartialEq, Eq)]
pub struct Modules {
    pub(crate) administration: bool,
    pub(crate) invitations: bool,
    time_tracking: bool,
}

impl Modules {
    pub const STANDARD: &'static str = "administration,invitations,time_tracking";

    pub fn parse(value: &str) -> Result<Self, &'static str> {
        let mut set = Self::default();
        if value.trim() == "none" {
            return Ok(set);
        }
        for item in value.split(',').map(str::trim) {
            let switch = match item {
                "administration" => &mut set.administration,
                "invitations" => &mut set.invitations,
                "time_tracking" => &mut set.time_tracking,
                _ => {
                    return Err(
                        "Invalid ASTERING_MODULES. Use administration,invitations,time_tracking or none",
                    );
                }
            };
            if std::mem::replace(switch, true) {
                return Err("Duplicate entry in ASTERING_MODULES");
            }
        }
        if set.invitations && !set.administration {
            return Err("The invitations module requires administration");
        }
        Ok(set)
    }
}

impl IdentityConfig {
    pub fn configure_modules(&mut self, value: &str) -> Result<(), &'static str> {
        self.modules = Modules::parse(value)?;
        Ok(())
    }

    pub fn configure_journal(&mut self, options: AuditOptions) -> Result<(), &'static str> {
        self.journal = Some(Arc::new(Writer::new(options)?));
        Ok(())
    }
}

impl Identity {
    pub fn modules(&self) -> Vec<&'static str> {
        let modules = self.config.modules;
        [
            ("administration", modules.administration),
            ("invitations", modules.invitations),
            ("time_tracking", modules.time_tracking),
            ("activity_log", self.config.journal.is_some()),
        ]
        .into_iter()
        .filter_map(|(name, active)| active.then_some(name))
        .collect()
    }
    pub fn time_tracking_enabled(&self) -> bool {
        self.config.modules.time_tracking
    }
    pub(crate) fn record_admin(&self, actor: i64, event: Event) {
        if let Some(writer) = &self.config.journal {
            writer.record_admin(actor, event);
        }
    }
    pub(crate) fn record_boundary(&self, actor: i64, event: Boundary) {
        if let Some(writer) = &self.config.journal {
            writer.record_boundary(actor, event);
        }
    }
    pub fn record_account_created(&self, id: i64) {
        self.record_boundary(id, Boundary::Created { system: false });
    }
    pub fn record_bot_status(&self, actor: &crate::Principal, bot: i64, old: i32, new: i32) {
        if old != new {
            self.record_boundary(actor.user_id.get(), Boundary::BotStatus { bot, old, new });
        }
    }
    pub fn record_export_requested(&self, actor: &crate::Principal) {
        self.record_boundary(actor.user_id.get(), Boundary::ExportRequested);
    }
    pub async fn drain_audit(&self) {
        if let Some(writer) = &self.config.journal {
            writer.drain().await;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn native_policy_is_explicit_and_never_grants_a_role() {
        let all = Modules::parse(Modules::STANDARD).unwrap();
        assert!(all.administration && all.invitations && all.time_tracking);
        assert_eq!(Modules::parse("none"), Ok(Modules::default()));
        let independent = Modules::parse(" time_tracking ").unwrap();
        assert!(
            independent.time_tracking && !independent.administration && !independent.invitations
        );
        let private = Modules::parse("administration").unwrap();
        assert!(private.administration && !private.invitations && !private.time_tracking);
        for invalid in [
            "",
            "none,administration",
            "time_tracking,time_tracking",
            "invitations",
            "admin_panel",
            "owner",
            "activity_log",
        ] {
            assert!(Modules::parse(invalid).is_err());
        }
    }
}
