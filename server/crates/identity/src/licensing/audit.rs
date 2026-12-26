//! Independent, bounded sink for admin audit events. No request or response
//! bodies, identifiers of credentials, or personal profile fields are logged.
use super::{AuditOptions, Event};
use chrono::Utc;
use serde_json::{Value, json};
use std::{
    fs::{self, OpenOptions},
    io::{self, Write},
    os::unix::fs::{MetadataExt, OpenOptionsExt},
    path::Path,
    sync::mpsc::{self, SyncSender},
    thread,
    time::Duration,
};
use uuid::Uuid;

pub(super) struct Writer(SyncSender<Value>);
impl Writer {
    pub fn new(options: AuditOptions) -> Result<Self, &'static str> {
        if options.path.file_name().and_then(|s| s.to_str()).is_none() || options.max_mib == 0 {
            return Err("Invalid audit file or rotation policy");
        }
        let (tx, rx) = mpsc::sync_channel::<Value>(1024);
        thread::Builder::new()
            .name("admin-audit".to_owned())
            .spawn(move || {
                for event in rx {
                    let mut line = event.to_string();
                    line.push('\n');
                    for n in 0..=2 {
                        if append(&options, line.as_bytes()).is_ok() {
                            break;
                        }
                        if n == 2 {
                            tracing::error!("Admin audit record could not be written")
                        } else {
                            thread::sleep(Duration::from_millis(100 << n));
                        }
                    }
                }
            })
            .map_err(|_| "Could not start admin audit writer")?;
        Ok(Self(tx))
    }

    pub fn record(&self, actor: i64, event: Event) {
        if self.0.try_send(entry(actor, event)).is_err() {
            tracing::error!("Admin audit queue unavailable");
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
    let mut value = json!({"event_id":Uuid::now_v7().to_string(),"timestamp":Utc::now(),"actor":{"id":actor,"type":"user"},
          "source":{"type":"http"},"action":action,"outcome":"success"});
    if attributes != Value::Null {
        value["metadata"] = attributes;
    }
    if id > 0 {
        value["target"] = json!({"type":kind,"id":id});
    }
    if event == Event::AccessDenied {
        value["outcome"] = "failure".into();
        value["reason"] = "not an instance admin".into();
    }
    value
}
