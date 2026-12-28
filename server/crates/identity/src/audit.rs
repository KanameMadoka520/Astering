//! Independent, bounded sink for local activity records. No request or response
//! bodies, credential material or profile fields are logged. Token IDs are
//! numeric database row IDs, never bearer strings, hashes or device names.
mod activity;
use crate::admin::Event;

pub struct AuditOptions {
    pub path: std::path::PathBuf,
    pub max_mib: u32,
    pub max_age_days: u32,
}
pub use activity::{Activity, AuditActor, TaskEvent};
use chrono::Utc;
use serde_json::{Value, json};
use std::{
    fs::{self, OpenOptions},
    io::{self, Write},
    os::unix::fs::{MetadataExt, OpenOptionsExt},
    path::Path,
    thread,
    time::Duration,
};
use tokio::sync::{mpsc, oneshot};
use uuid::Uuid;

#[derive(Clone, Copy, PartialEq, Eq)]
pub(crate) enum Boundary {
    Login,
    WrongPassword,
    Logout,
    Issued { token: i64, owner: i64 },
    Revoked(i64),
    Used(i64),
    Created { system: bool },
    ExportRequested,
    BotStatus { bot: i64, old: i32, new: i32 },
}

// A barrier lets a short-lived operator command and a graceful service stop
// wait for preceding writes. The request path itself never waits for disk.
enum Message {
    Write(Value),
    Drain(oneshot::Sender<()>),
}

pub(super) struct Writer(mpsc::Sender<Message>);
impl Writer {
    pub fn new(options: AuditOptions) -> Result<Self, &'static str> {
        if options.path.file_name().and_then(|s| s.to_str()).is_none() || options.max_mib == 0 {
            return Err("Invalid audit file or rotation policy");
        }
        let (tx, mut rx) = mpsc::channel::<Message>(1024);
        thread::Builder::new()
            .name("audit-writer".to_owned())
            .spawn(move || {
                while let Some(message) = rx.blocking_recv() {
                    let event = match message {
                        Message::Write(item) => item,
                        Message::Drain(done) => {
                            let _ = done.send(());
                            continue;
                        }
                    };
                    let mut line = event.to_string();
                    line.push('\n');
                    for n in 0..=2 {
                        if append(&options, line.as_bytes()).is_ok() {
                            break;
                        }
                        if n == 2 {
                            tracing::error!("Audit record could not be written")
                        } else {
                            thread::sleep(Duration::from_millis(100 << n));
                        }
                    }
                }
            })
            .map_err(|_| "Could not start audit writer")?;
        Ok(Self(tx))
    }

    pub(super) fn record_admin(&self, actor: i64, event: Event) {
        self.enqueue(entry(actor, event))
    }

    pub(super) fn record_boundary(&self, actor: i64, event: Boundary) {
        self.enqueue(boundary(actor, event))
    }

    pub(super) async fn drain(&self) {
        let barrier = async {
            let (done, wait) = oneshot::channel();
            self.0.send(Message::Drain(done)).await.map_err(|_| ())?;
            wait.await.map_err(|_| ())
        };
        if !matches!(
            tokio::time::timeout(Duration::from_secs(2), barrier).await,
            Ok(Ok(()))
        ) {
            tracing::warn!("Audit shutdown wait exceeded or writer unavailable");
        }
    }

    fn enqueue(&self, value: Value) {
        if self.0.try_send(Message::Write(value)).is_err() {
            tracing::error!("Audit queue unavailable");
        }
    }
}

fn append(options: &AuditOptions, data: &[u8]) -> io::Result<()> {
    let path = &options.path;
    let folder = path
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .unwrap_or(Path::new("."));
    fs::create_dir_all(folder)?;
    let open = || -> io::Result<fs::File> {
        let flags = rustix::fs::OFlags::NOFOLLOW | rustix::fs::OFlags::NONBLOCK;
        let f = OpenOptions::new()
            .append(true)
            .create(true)
            .mode(0o600)
            .custom_flags(flags.bits() as i32)
            .open(path)?;
        let m = f.metadata()?;
        if !m.is_file() || m.nlink() != 1 || m.mode() & 0o077 != 0 {
            return Err(io::ErrorKind::PermissionDenied.into());
        }
        Ok(f)
    };
    let mut f = open()?;
    if f.metadata()?.len().saturating_add(data.len() as u64)
        > u64::from(options.max_mib) * 1_048_576
    {
        let stem = path
            .file_name()
            .and_then(|s| s.to_str())
            .ok_or(io::ErrorKind::InvalidInput)?;
        let prefix = format!("{stem}.astering-");
        fs::rename(path, folder.join(format!("{prefix}{}", Uuid::now_v7())))?;
        f = open()?;
        if options.max_age_days > 0 {
            let ttl = Duration::from_secs(u64::from(options.max_age_days) * 86_400);
            if let Ok(files) = fs::read_dir(folder) {
                for file in files.flatten() {
                    let name = file.file_name();
                    if name
                        .to_str()
                        .and_then(|s| s.strip_prefix(&prefix))
                        .is_some_and(|s| {
                            s.len() == 36
                                && Uuid::parse_str(s).is_ok_and(|id| id.get_version_num() == 7)
                        })
                        && file.file_type().is_ok_and(|t| t.is_file())
                        && file
                            .metadata()
                            .and_then(|m| m.modified())
                            .is_ok_and(|t| t.elapsed().is_ok_and(|age| age > ttl))
                    {
                        let _ = fs::remove_file(file.path());
                    }
                }
            }
        }
    }
    f.write_all(data)?;
    f.sync_data()
}

fn entry(actor: i64, event: Event) -> Value {
    let (action, kind, id, attributes) = match event {
        Event::AccessDenied => ("admin.access.denied", "", 0, Value::Null),
        Event::UsersListed => ("admin.users.listed", "", 0, Value::Null),
        Event::InviteCreated(id) => (
            "admin.invite_link.created",
            "user_invite_link",
            id,
            Value::Null,
        ),
        Event::InviteDeleted(id) => (
            "admin.invite_link.deleted",
            "user_invite_link",
            id,
            Value::Null,
        ),
        Event::UserCreated(id) => ("admin.user.created", "user", id, Value::Null),
        Event::Role {
            user,
            granted: true,
        } => ("admin.user.admin.granted", "user", user, Value::Null),
        Event::Role {
            user,
            granted: false,
        } => ("admin.user.admin.revoked", "user", user, Value::Null),
        Event::Status {
            user,
            previous,
            next,
        } => (
            "admin.user.status.changed",
            "user",
            user,
            json!({"old_status":previous,"new_status":next}),
        ),
        Event::PasswordChanged(id) => ("admin.user.password.set", "user", id, Value::Null),
        Event::PasswordResetSent(id) => ("admin.user.password_reset.sent", "user", id, Value::Null),
        Event::Delete { user, immediate } => (
            "admin.user.deleted",
            "user",
            user,
            json!({"mode":if immediate{"immediate"}else{"scheduled"}}),
        ),
        Event::Owner {
            project,
            previous,
            next,
        } => (
            "admin.project.owner.changed",
            "project",
            project,
            json!({"old_owner_id":previous,"new_owner_id":next}),
        ),
    };
    let reason = (event == Event::AccessDenied).then_some("not an instance admin");
    envelope(actor, action, kind, id, attributes, reason)
}

fn boundary(actor: i64, event: Boundary) -> Value {
    let (action, kind, id, attributes) = match event {
        Boundary::Login => ("auth.login.succeeded", "user", actor, Value::Null),
        Boundary::WrongPassword => ("auth.login.failed", "user", actor, Value::Null),
        Boundary::Logout => ("auth.logout", "user", actor, Value::Null),
        Boundary::Issued { token, owner } => (
            "auth.api_token.issued",
            "api_token",
            token,
            json!({"owner_id":owner}),
        ),
        Boundary::Revoked(id) => ("auth.api_token.revoked", "api_token", id, Value::Null),
        Boundary::Used(id) => ("auth.api_token.used", "api_token", id, Value::Null),
        Boundary::Created { .. } => ("user.created", "user", actor, Value::Null),
        Boundary::ExportRequested => ("user.data_export.requested", "user", actor, Value::Null),
        Boundary::BotStatus { bot, old, new } => (
            "bot.status.changed",
            "user",
            bot,
            json!({"old_status":old,"new_status":new}),
        ),
    };
    let reason = (event == Boundary::WrongPassword).then_some("wrong password");
    let mut value = envelope(actor, action, kind, id, attributes, reason);
    if matches!(event, Boundary::Created { system: true }) {
        value["source"]["type"] = "system".into();
    }
    value
}

fn envelope(
    actor: i64,
    action: &'static str,
    kind: &'static str,
    id: i64,
    attributes: Value,
    failure: Option<&'static str>,
) -> Value {
    let mut value = json!({"event_id":Uuid::now_v7().to_string(),"timestamp":Utc::now(),"actor":{"id":actor,"type":"user"},
          "source":{"type":"http"},"action":action,"outcome":"success"});
    if attributes != Value::Null {
        value["metadata"] = attributes;
    }
    if id > 0 {
        value["target"] = json!({"type":kind,"id":id});
    }
    if let Some(reason) = failure {
        value["outcome"] = "failure".into();
        value["reason"] = reason.into();
    }
    value
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn shutdown_waits_for_preceding_messages_and_the_writers_ack() {
        // Queue contract only. This consumer never opens a file and no
        // operational event can be submitted without the permission checks.
        let (sender, mut receiver) = mpsc::channel(1);
        assert!(sender.try_send(Message::Write(Value::Null)).is_ok());
        let writer = Writer(sender);
        let stop = writer.drain();
        tokio::pin!(stop);
        tokio::select! {biased;
            _ = &mut stop => panic!("a full queue cannot already be drained"),
            _ = tokio::task::yield_now()=>{}
        }
        assert!(matches!(
            receiver.recv().await,
            Some(Message::Write(Value::Null))
        ));
        let marker = tokio::select! {biased;
            _ = &mut stop => panic!("not acknowledged"),
            message=receiver.recv()=>message
        };
        let Some(Message::Drain(acknowledge)) = marker else {
            panic!("missing barrier")
        };
        tokio::select! {biased;
            _ = &mut stop => panic!("acknowledgement required"),
            _ = tokio::task::yield_now()=>{}
        }
        acknowledge.send(()).unwrap();
        stop.await;
    }

    // Test the .81 event schema alone. No entitlement or disk writer here.
    #[test]
    fn auth_projection_has_no_open_text_fields() {
        use Boundary::*;
        let mut ids = std::collections::BTreeSet::new();
        for (event, name, kind, id) in [
            (Login, "auth.login.succeeded", "user", 4),
            (WrongPassword, "auth.login.failed", "user", 4),
            (Logout, "auth.logout", "user", 4),
            (
                Issued {
                    token: 27,
                    owner: 91,
                },
                "auth.api_token.issued",
                "api_token",
                27,
            ),
            (Revoked(27), "auth.api_token.revoked", "api_token", 27),
            (Used(27), "auth.api_token.used", "api_token", 27),
        ] {
            let item = boundary(4, event);
            let uid = item["event_id"].as_str().unwrap();
            assert_eq!(Uuid::parse_str(uid).unwrap().get_version_num(), 7);
            assert!(ids.insert(uid.to_owned()));
            assert!(
                item["timestamp"]
                    .as_str()
                    .unwrap()
                    .parse::<chrono::DateTime<Utc>>()
                    .is_ok()
            );
            let mut expected = json!({
                "event_id":uid,"timestamp":item["timestamp"],
                "source":{"type":"http"},"actor":{"type":"user","id":4},
                "action":name,"outcome":"success","target":{"type":kind,"id":id}
            });
            match event {
                WrongPassword => {
                    expected["outcome"] = "failure".into();
                    expected["reason"] = "wrong password".into();
                }
                Issued { .. } => expected["metadata"] = json!({"owner_id":91}),
                _ => {}
            }
            assert_eq!(item, expected);
        }
    }

    #[test]
    fn accounts_keep_the_actor_and_source_separate() {
        let human = boundary(11, Boundary::Created { system: false });
        assert_eq!(human["actor"], human["target"]);
        assert_eq!(human["action"], "user.created");
        assert_eq!(human["source"]["type"], "http");
        let operator = boundary(11, Boundary::Created { system: true });
        assert_eq!(operator["source"]["type"], "system");
        let export = boundary(11, Boundary::ExportRequested);
        assert_eq!(export["action"], "user.data_export.requested");
        assert!(export.get("metadata").is_none());
        let bot = boundary(
            4,
            Boundary::BotStatus {
                bot: 11,
                old: 0,
                new: 2,
            },
        );
        assert_eq!(bot["actor"]["id"], 4);
        assert_eq!(bot["target"], json!({"type":"user","id":11}));
        assert_eq!(bot["metadata"], json!({"old_status":0,"new_status":2}));
    }

    #[test]
    fn denied_admin_and_wrong_password_are_distinct() {
        let denied = entry(4, Event::AccessDenied);
        assert!(denied.get("target").is_none());
        assert_eq!(denied["reason"], "not an instance admin");
        assert_eq!(denied["outcome"], "failure");
        let status = entry(
            4,
            Event::Status {
                user: 9,
                previous: 2,
                next: 0,
            },
        );
        assert_eq!(status["metadata"], json!({"old_status":2,"new_status":0}));
        assert_eq!(status["target"], json!({"type":"user","id":9}));
        assert_eq!(status["outcome"], "success");
    }
}
