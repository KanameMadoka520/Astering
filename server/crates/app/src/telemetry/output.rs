//! The HTTP path never waits for a slow console or disk. Log records contain
//! only known fields, immutable route templates and event metadata.
use super::{ConfigResult, record::Line};
use crate::config::setting;
use std::{
    fs::File,
    io::{Write, stderr, stdout},
    os::unix::fs::MetadataExt,
    path::Path,
    sync::{
        OnceLock,
        atomic::{AtomicU64, Ordering::Relaxed},
        mpsc::{self, SyncSender},
    },
    time::Duration,
};
use tracing::{Level, level_filters::LevelFilter};

static DROPPED: AtomicU64 = AtomicU64::new(0);
static WRITER: OnceLock<Writer> = OnceLock::new();
pub(super) fn dropped() -> u64 {
    DROPPED.load(Relaxed)
}

#[derive(Debug, Clone, Copy)]
#[repr(usize)]
pub(super) enum Channel {
    Standard,
    Database,
    Http,
    Events,
    Mail,
}
impl Channel {
    pub(super) fn name(self) -> &'static str {
        match self {
            Self::Standard => "standard",
            Self::Database => "database",
            Self::Http => "http",
            Self::Events => "events",
            Self::Mail => "mail",
        }
    }
    pub(super) fn enabled(self, level: Level) -> bool {
        WRITER
            .get()
            .is_some_and(|writer| level <= writer.levels[self as usize])
    }
    pub(super) fn send(self, line: Line) {
        if let Some(writer) = WRITER.get()
            && writer.tx.try_send(Action::Write(self, line)).is_err()
        {
            DROPPED.fetch_add(1, Relaxed);
        }
    }
}

fn level(value: &str, default: LevelFilter) -> ConfigResult<LevelFilter> {
    match value.trim().to_ascii_uppercase().as_str() {
        "" => Ok(default),
        "DEBUG" => Ok(LevelFilter::DEBUG),
        "INFO" | "NOTICE" => Ok(LevelFilter::INFO),
        "WARN" | "WARNING" => Ok(LevelFilter::WARN),
        "ERROR" | "CRITICAL" => Ok(LevelFilter::ERROR),
        "OFF" => Ok(LevelFilter::OFF),
        _ => Err("Unknown logging level. Use DEBUG, INFO, WARNING, ERROR or OFF."),
    }
}

fn file(base: &Path, name: &str) -> std::io::Result<File> {
    use rustix::fs::{CWD, Mode, OFlags, openat};
    use std::{io::ErrorKind, path::Component};
    // Refuse to traverse an intermediate symlink or change an existing file's
    // mode. If an operator uses a shared directory, only the file owner can
    // read the new 0600 destinations.
    let directory = OFlags::DIRECTORY | OFlags::NOFOLLOW | OFlags::CLOEXEC | OFlags::RDONLY;
    let mut parent = openat(CWD, ".", directory, Mode::empty())?;
    for component in base.components() {
        if !matches!(
            component,
            Component::RootDir | Component::CurDir | Component::Normal(_)
        ) {
            return Err(ErrorKind::InvalidInput.into());
        }
        let leaf = component.as_os_str();
        let next = openat(&parent, leaf, directory, Mode::empty());
        if let Err(rustix::io::Errno::NOENT) = next {
            match rustix::fs::mkdirat(&parent, leaf, Mode::from_raw_mode(0o700)) {
                Ok(()) | Err(rustix::io::Errno::EXIST) => {}
                Err(e) => return Err(e.into()),
            }
            parent = openat(&parent, leaf, directory, Mode::empty())?;
        } else {
            parent = next?;
        }
    }
    let flags = OFlags::WRONLY
        | OFlags::CLOEXEC
        | OFlags::APPEND
        | OFlags::CREATE
        | OFlags::NOFOLLOW
        | OFlags::NONBLOCK;
    let target = File::from(openat(
        parent,
        format!("{name}.log"),
        flags,
        Mode::from_raw_mode(0o600),
    )?);
    let meta = target.metadata()?;
    if !meta.is_file() || meta.nlink() != 1 || meta.mode() & 0o077 != 0 {
        return Err(ErrorKind::PermissionDenied.into());
    }
    Ok(target)
}

type Sink = Box<dyn Write + Send>;
enum Action {
    Write(Channel, Line),
    Close(SyncSender<()>),
}
struct Writer {
    levels: [LevelFilter; 5],
    tx: SyncSender<Action>,
}
pub struct Logs;
impl Drop for Logs {
    fn drop(&mut self) {
        if let Some(writer) = WRITER.get() {
            let (tx, rx) = mpsc::sync_channel(1);
            if writer.tx.try_send(Action::Close(tx)).is_ok() {
                let _ = rx.recv_timeout(Duration::from_secs(1));
            }
        }
    }
}
pub(super) fn install(cli: bool) -> ConfigResult<Logs> {
    use Channel::*;
    let enabled = super::flag("LOG_ENABLED", true)?;
    let default = level(&setting("LOG_LEVEL", "INFO"), LevelFilter::INFO)?;
    let json = match setting("LOG_FORMAT", "text").to_ascii_lowercase().as_str() {
        "text" | "" => false,
        "structured" => true,
        _ => return Err("Use log.format text or structured."),
    };
    let folder = setting("LOG_PATH", "logs");
    let mut levels = [LevelFilter::OFF; 5];
    let mut outputs: [Option<Sink>; 5] = Default::default();
    for (channel, mode, min) in [
        (Standard, setting("LOG_STANDARD", "stdout"), String::new()),
        (
            Database,
            setting("LOG_DATABASE", "off"),
            setting("LOG_DATABASELEVEL", ""),
        ),
        (
            Http,
            setting("LOG_HTTP", "stdout"),
            setting("LOG_HTTPLEVEL", ""),
        ),
        (
            Events,
            setting("LOG_EVENTS", "off"),
            setting("LOG_EVENTSLEVEL", ""),
        ),
        (
            Mail,
            setting("LOG_MAIL", "off"),
            setting("LOG_MAILLEVEL", ""),
        ),
    ] {
        let min = level(&min, default)?;
        if !enabled || min == LevelFilter::OFF {
            continue;
        }
        let sink: Sink = match mode.to_ascii_lowercase().as_str() {
            "off" => continue,
            "stdout" if !cli => Box::new(stdout()),
            "stderr" | "stdout" => Box::new(stderr()),
            "file" if !folder.is_empty() => {
                Box::new(file(Path::new(&folder), channel.name()).map_err(
                    |_| "Cannot open private log file. Check log.path, permissions and symlinks.",
                )?)
            }
            _ => return Err("Unknown log destination. Use stdout, stderr, file or off."),
        };
        levels[channel as usize] = min;
        outputs[channel as usize] = Some(sink);
    }
    if outputs.iter().all(Option::is_none) {
        return Ok(Logs);
    }
    let (tx, rx) = mpsc::sync_channel(1024);
    std::thread::Builder::new()
        .name("log-writer".into())
        .spawn(move || {
            let mut line = Vec::with_capacity(512);
            while let Ok(action) = rx.recv() {
                match action {
                    Action::Write(channel, entry) => {
                        let Some(sink) = &mut outputs[channel as usize] else {
                            continue;
                        };
                        line.clear();
                        if entry
                            .render(&mut line, json)
                            .and_then(|_| sink.write_all(&line))
                            .is_err()
                        {
                            DROPPED.fetch_add(1, Relaxed);
                        }
                    }
                    Action::Close(done) => {
                        for sink in outputs.iter_mut().flatten() {
                            let _ = sink.flush();
                        }
                        let _ = done.send(());
                        break;
                    }
                }
            }
        })
        .map_err(|_| "Could not start log writer.")?;
    WRITER
        .set(Writer { levels, tx })
        .map_err(|_| "Log writer already initialized.")?;
    Ok(Logs)
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn refuses_existing_shared_file_or_symlink() {
        let dir = tempfile::tempdir().unwrap();
        let target = dir.path().join("sink");
        std::fs::write(&target, b"keep").unwrap();
        let log = dir.path().join("http.log");
        std::os::unix::fs::symlink(&target, &log).unwrap();
        assert!(file(dir.path(), "http").is_err());
        std::fs::remove_file(&log).unwrap();
        std::fs::hard_link(&target, &log).unwrap();
        assert!(file(dir.path(), "http").is_err());
        assert_eq!(std::fs::read(&target).unwrap(), b"keep");
        let entry = file(&dir.path().join("logs/new"), "standard").unwrap();
        assert_eq!(entry.metadata().unwrap().mode() & 0o077, 0);
    }
}
