//! .81 collaboration events. Project and task contents are not in the type.
//! A committed action accepts a verified subject, never a request-supplied ID.
mod tasks;
use super::{Writer, envelope};
use crate::{ApiKey, CalendarUser, Identity, Link, Principal};
use serde_json::{Value, json};
pub use tasks::TaskEvent;

pub enum AuditActor<'a> {
    Session(&'a Principal),
    Key(&'a ApiKey),
    Share(&'a Link),
    Calendar(&'a CalendarUser),
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Activity {
    Task(TaskEvent),
    ProjectCreated(i64),
    ProjectUpdated(i64),
    ProjectDeleted(i64),
    SharedWithUser { project: i64, user: i64 },
    SharedWithTeam { project: i64, team: i64 },
    TeamCreated(i64),
    TeamDeleted(i64),
    MemberAdded { team: i64, user: i64 },
    MemberRemoved { team: i64, user: i64 },
}

impl Identity {
    /// Call exactly once for each confirmed change after commit. This does
    /// not grant or verify any resource privileges.
    pub fn record_activity(&self, actor: AuditActor<'_>, event: Activity) {
        use AuditActor::*;
        let (id, system) = match actor {
            Session(user) => (user.user_id.get(), user.is_automation()),
            Key(key) => (key.owner(), false),
            Share(link) => (link.actor_id(), false),
            Calendar(user) => (user.id(), false),
        };
        self.record_for(id, system, event);
    }
    pub(crate) fn record_invitation_membership(&self, user: i64, team: i64) {
        self.record_for(user, false, Activity::MemberAdded { team, user })
    }
    fn record_for(&self, actor: i64, system: bool, event: Activity) {
        if let Some(writer) = self
            .config
            .verified_features
            .as_deref()
            .and_then(|provider| provider.audit_writer())
        {
            writer.record_activity(actor, system, event);
        }
    }
}

impl Writer {
    fn record_activity(&self, actor: i64, system: bool, event: Activity) {
        self.enqueue(event.entry(actor, system));
    }
}

impl Activity {
    fn entry(self, actor: i64, system: bool) -> Value {
        use Activity::*;
        let (action, kind, id, attributes) = match self {
            Task(change) => change.project(),
            ProjectCreated(id) => ("project.created", "project", id, Value::Null),
            ProjectUpdated(id) => ("project.updated", "project", id, Value::Null),
            ProjectDeleted(id) => ("project.deleted", "project", id, Value::Null),
            SharedWithUser { project, user } => (
                "project.shared.user",
                "project",
                project,
                json!({"user_id":user}),
            ),
            SharedWithTeam { project, team } => (
                "project.shared.team",
                "project",
                project,
                json!({"team_id":team}),
            ),
            TeamCreated(id) => ("team.created", "team", id, Value::Null),
            TeamDeleted(id) => ("team.deleted", "team", id, Value::Null),
            MemberAdded { team, user } => {
                ("team.member.added", "team", team, json!({"member_id":user}))
            }
            MemberRemoved { team, user } => (
                "team.member.removed",
                "team",
                team,
                json!({"member_id":user}),
            ),
        };
        let mut item = envelope(actor, action, kind, id, attributes, None);
        if actor < 0 {
            item["actor"] = json!({"type":"link_share","id":actor.unsigned_abs()});
        }
        if system {
            item["source"]["type"] = "system".into();
        }
        item
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn shares_and_memberships_keep_roles_distinct() {
        use Activity::*;
        for (event, kind, target, action, attrs) in [
            (
                ProjectCreated(8),
                "project",
                8,
                "project.created",
                Value::Null,
            ),
            (
                ProjectUpdated(8),
                "project",
                8,
                "project.updated",
                Value::Null,
            ),
            (
                ProjectDeleted(8),
                "project",
                8,
                "project.deleted",
                Value::Null,
            ),
            (
                SharedWithUser {
                    project: 8,
                    user: 9,
                },
                "project",
                8,
                "project.shared.user",
                json!({"user_id":9}),
            ),
            (
                SharedWithTeam {
                    project: 8,
                    team: 10,
                },
                "project",
                8,
                "project.shared.team",
                json!({"team_id":10}),
            ),
            (TeamCreated(10), "team", 10, "team.created", Value::Null),
            (TeamDeleted(10), "team", 10, "team.deleted", Value::Null),
            (
                MemberAdded { team: 10, user: 9 },
                "team",
                10,
                "team.member.added",
                json!({"member_id":9}),
            ),
            (
                MemberRemoved { team: 10, user: 9 },
                "team",
                10,
                "team.member.removed",
                json!({"member_id":9}),
            ),
        ] {
            let item = event.entry(27, false);
            assert_eq!(item["target"], json!({"type":kind,"id":target}));
            assert_eq!(item["action"], action);
            assert_eq!(item["actor"], json!({"type":"user","id":27}));
            assert_eq!(item["metadata"], attrs);
            assert_eq!(item["source"], json!({"type":"http"}));
        }
        let item = ProjectUpdated(8).entry(-27, false);
        assert_eq!(item["actor"], json!({"type":"link_share","id":27}));
        let item = ProjectUpdated(8).entry(27, true);
        assert_eq!(item["source"], json!({"type":"system"}));
    }
}
