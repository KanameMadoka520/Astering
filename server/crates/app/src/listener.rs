//! Publish a Unix socket without an initially permissive mode or any
//! unconditional unlink. Non-Linux deployments require a no-replace
//! publication primitive before enabling this listener.
mod persistence;
pub(crate) use persistence::dispatch;

use crate::{
    Config,
    config::{read, setting},
};
use axum::{Extension, Router, extract::ConnectInfo};
use std::{
    fs,
    future::Future,
    net::SocketAddr,
    os::unix::{
        ffi::OsStrExt,
        fs::{FileTypeExt, MetadataExt, PermissionsExt},
    },
    path::{Path, PathBuf},
};
use tokio::net::{TcpListener, UnixListener};
type Result<T> = std::result::Result<T, &'static str>;

pub struct Listener(Bound);
enum Bound {
    Tcp(TcpListener),
    Https(Box<astering_certificates::Https>),
    Unix(UnixListener, Publication),
}

struct Publication {
    path: PathBuf,
    dev: u64,
    ino: u64,
}
impl Drop for Publication {
    fn drop(&mut self) {
        if let Ok(meta) = fs::symlink_metadata(&self.path)
            && meta.file_type().is_socket()
            && meta.dev() == self.dev
            && meta.ino() == self.ino
            && fs::remove_file(&self.path).is_err()
        {
            tracing::warn!("Failed to unlink service-owned Unix listener")
        }
    }
}

fn permissions(input: &str) -> Result<u32> {
    let mode = if let Some(mode) = input.strip_prefix("0o") {
        u32::from_str_radix(mode, 8)
    } else {
        input.parse()
    }
    .map_err(|_| "Expected socket mode in decimal or 0o-prefixed octal")?;
    if mode > 0o777 || mode & 0o600 != 0o600 || mode & 0o002 != 0 {
        return Err("Socket must be readable and writable by its owner and not world-writable");
    }
    Ok(mode)
}

struct Options {
    path: PathBuf,
    mode: u32,
}
impl Options {
    fn parse() -> Result<Option<Self>> {
        let path = setting("SERVICE_UNIXSOCKET", "");
        let mode = read("SERVICE_UNIXSOCKETMODE");
        if path.is_empty() {
            return if mode.is_some_and(|s| !s.is_empty()) {
                Err("Set service.unixsocket before service.unixsocketmode")
            } else {
                Ok(None)
            };
        }
        let mode = permissions(mode.as_deref().filter(|s| !s.is_empty()).unwrap_or("0o660"))?;
        let path = PathBuf::from(path);
        if !path.is_absolute()
            || path.as_os_str().as_bytes().len() > 107
            || path.file_name().is_none()
        {
            return Err("Expected an absolute local Unix socket path up to 107 bytes");
        }
        Ok(Some(Self { path, mode }))
    }
    fn parent(&self) -> Result<&Path> {
        const INVALID: &str =
            "Provide a trusted, non-writable-by-others local Unix socket directory";
        let parent = self.path.parent().ok_or(INVALID)?;
        let metadata = fs::symlink_metadata(parent).map_err(|_| INVALID)?;
        if !metadata.is_dir()
            || metadata.mode() & 0o022 != 0
            || fs::canonicalize(parent).map_err(|_| INVALID)? != parent
        {
            return Err(INVALID);
        }
        if !matches!(fs::symlink_metadata(&self.path),Err(e) if e.kind()==std::io::ErrorKind::NotFound)
        {
            return Err(
                "Unix socket path already exists or is inaccessible; confirm the previous listener has stopped",
            );
        }
        Ok(parent)
    }

    fn listen(self) -> Result<Bound> {
        use rustix::fs::{CWD, RenameFlags, renameat_with};
        const FAILED: &str = "Cannot publish protected Unix listener";
        let parent = self.parent()?;
        let private = tempfile::Builder::new()
            .prefix(".as")
            .permissions(fs::Permissions::from_mode(0o700))
            .tempdir_in(parent)
            .map_err(|_| FAILED)?;
        let staged = private.path().join("s");
        let listener = UnixListener::bind(&staged).map_err(
            |_| "Cannot bind staged Unix socket; check permissions and directory length",
        )?;
        fs::set_permissions(&staged, fs::Permissions::from_mode(self.mode)).map_err(|_| FAILED)?;
        let metadata = fs::symlink_metadata(&staged).map_err(|_| FAILED)?;
        if !metadata.file_type().is_socket() || metadata.mode() & 0o777 != self.mode {
            return Err(FAILED);
        }
        let guard = Publication {
            path: self.path,
            dev: metadata.dev(),
            ino: metadata.ino(),
        };
        renameat_with(CWD, &staged, CWD, &guard.path, RenameFlags::NOREPLACE)
            .map_err(|_| FAILED)?;
        Ok(Bound::Unix(listener, guard))
    }
}

impl Config {
    pub(crate) fn https_policy(&self) -> Result<Option<astering_certificates::Policy>> {
        match setting("AUTOTLS_ENABLED", "false").as_str() {
            "0" | "false" => return Ok(None),
            "1" | "true" => {}
            _ => return Err("Invalid autotls.enabled flag"),
        }
        if !setting("SERVICE_UNIXSOCKET", "").is_empty() {
            return Err("Configure either a Unix socket or autotls.enabled, not both.");
        }
        if self.address.port() == 80 {
            return Err("AutoTLS needs an HTTPS listener separate from port 80.");
        }
        let renew = crate::config::duration(&setting("AUTOTLS_RENEWBEFORE", "720h"))
            .ok_or("Invalid autotls.renewbefore duration")?;
        let root = &self.files;
        if let Some(web) = self.web_root.as_ref() {
            let public = fs::canonicalize(web).map_err(|_| "Invalid AutoTLS web root")?;
            let storage = fs::canonicalize(root).map_err(|_| "Invalid AutoTLS storage root")?;
            if storage.starts_with(&public) || public.starts_with(storage.join(".certs")) {
                return Err("The AutoTLS cache must be outside the public web root.");
            }
        }
        astering_certificates::Policy::new(
            &self.public_url,
            &setting("AUTOTLS_EMAIL", ""),
            renew,
            root.clone(),
        )
        .map(Some)
    }

    pub(crate) fn diagnose_listener(&self) -> Result<&'static str> {
        if let Some(options) = Options::parse()? {
            options.parent()?;
            return Ok("Unix path available; no listener bound");
        }
        if self.https_policy()?.is_some() {
            return Ok("AutoTLS configured; no listener bound or certificate requested");
        }
        Ok("TCP")
    }
    pub async fn listen(&self) -> Result<Listener> {
        if let Some(options) = Options::parse()? {
            return options.listen().map(Listener);
        }
        if let Some(policy) = self.https_policy()? {
            return Ok(Listener(Bound::Https(Box::new(
                policy.bind(self.address).await?,
            ))));
        }
        TcpListener::bind(self.address)
            .await
            .map(|socket| Listener(Bound::Tcp(socket)))
            .map_err(|_| "Cannot bind service listener")
    }
}

impl Listener {
    pub async fn serve(
        self,
        router: Router,
        shutdown: impl Future<Output = ()> + Send + 'static,
    ) -> Result<()> {
        match self.0 {
            Bound::Https(listener) => (*listener).serve(router, shutdown).await,
            Bound::Tcp(listener) => {
                axum::serve(
                    listener,
                    router.into_make_service_with_connect_info::<SocketAddr>(),
                )
                .with_graceful_shutdown(shutdown)
                .await
            }
            Bound::Unix(listener, _guard) => {
                // Same peer convention as .81. Forwarded headers are only
                // eligible if 127.0.0.1 is explicitly authorized as a proxy.
                let peer = SocketAddr::from(([127, 0, 0, 1], 0));
                axum::serve(listener, router.layer(Extension(ConnectInfo(peer))))
                    .with_graceful_shutdown(shutdown)
                    .await
            }
        }
        .map_err(|_| "Service failure")
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn decimal_and_octal_modes_are_unambiguous() {
        assert_eq!(permissions("0o660").unwrap(), 0o660);
        assert_eq!(permissions("432").unwrap(), 0o660);
        for bad in [
            "",
            "660",
            "0660",
            "0o666",
            "0o6666",
            "0o400",
            "not-a-number",
        ] {
            assert!(permissions(bad).is_err())
        }
    }
    #[tokio::test]
    async fn publish_once_and_never_delete_a_substitute() {
        let folder = tempfile::tempdir().unwrap();
        let name = folder.path().join("api.sock");
        let open = || {
            Options {
                path: name.clone(),
                mode: 0o600,
            }
            .listen()
        };
        let listener = open().unwrap();
        assert_eq!(fs::symlink_metadata(&name).unwrap().mode() & 0o777, 0o600);
        assert!(open().is_err());
        let target = folder.path().join("other");
        fs::rename(&name, &target).unwrap();
        let replacement = UnixListener::bind(&name).unwrap();
        drop(listener);
        assert!(name.exists() && target.exists());
        drop(replacement);
        fs::remove_file(&name).unwrap();
        std::os::unix::fs::symlink(&target, &name).unwrap();
        assert!(open().is_err());
        assert!(name.is_symlink() && target.exists());
        fs::remove_file(&name).unwrap();
        drop(open().unwrap());
        assert!(!name.exists());
    }
}
