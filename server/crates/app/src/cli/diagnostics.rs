//! Maintenance probes do not initialize the HTTP service, scheduler or a
//! license exchange. A normal doctor run connects only to PostgreSQL.
use super::Outcome;
use crate::{Application, Config, config::setting, features, health, ldap, schema, system::System};
use astering_identity::Identity;
use rustix::fs::{self, AtFlags, Mode, OFlags};
use sqlx::{PgPool, postgres::PgPoolOptions};
use std::{
    env,
    fs::File,
    io::{Read, Seek, Write},
    path::Path,
    time::Duration,
};
use tokio::time::timeout;

mod sources;

impl Config {
    fn probe_pool(&self) -> PgPool {
        PgPoolOptions::new()
            .max_connections(1)
            .acquire_timeout(Duration::from_secs(3))
            .connect_lazy_with(self.database.clone())
    }

    pub async fn healthcheck(&self) -> Outcome<()> {
        // Same budget and query as the public readiness endpoint.
        if health::Probe::default().database(&self.probe_pool()).await {
            println!("API server is healthy");
            Ok(())
        } else {
            Err("API server is not healthy: PostgreSQL probe failed")
        }
    }

    pub async fn testmail(&self, recipient: &str) -> Outcome<()> {
        System::test_mail(self, recipient).await?;
        println!("Testmail successfully sent.");
        Ok(())
    }

    pub async fn check_mail(&self) -> Outcome<()> {
        System::check_mail(self).await?;
        println!("SMTP connection and configured authentication succeeded. No message sent.");
        Ok(())
    }

    pub async fn doctor(mut self, probe: bool, storage_write: bool) -> Outcome<()> {
        println!(
            "Astering {} · {} {}",
            env!("CARGO_PKG_VERSION"),
            env::consts::OS,
            env::consts::ARCH
        );
        crate::config::database::require_public(&self.database)?;
        let mut report = Report::default();
        report.check(
            "Working directory",
            env::current_dir()
                .map(|_| "available")
                .map_err(|_| "unavailable"),
        );
        report.check(
            "Configuration",
            features::load().map(|_| "environment, public URL and signing key configured"),
        );
        if self.secret.len() < 32 {
            println!("[WARN] Signing key shorter than 32 bytes. Plan a controlled rotation.");
        }
        report.check(
            "Time zone",
            self.auth
                .timezone
                .parse::<chrono_tz::Tz>()
                .map(|_| "recognized")
                .map_err(|_| "Invalid service.timezone"),
        );
        let limits = crate::traffic::Settings::load(&mut self.auth);
        report.check(
            "Traffic",
            limits
                .as_ref()
                .map(|settings| settings.describe())
                .map_err(|msg| *msg),
        );
        report.check("Listener", self.diagnose_listener());
        report.check(
            "CORS",
            crate::cross_origin::Origins::load(&self.public_url).map(|p| p.describe()),
        );
        let root = self.files.clone();
        let storage = tokio::task::spawn_blocking(move || check_root(&root)).await;
        report.check(
            "Local files",
            match storage {
                Ok(Ok(())) => Ok("read, write and unlink"),
                _ => Err("Check file root permissions and free space"),
            },
        );
        if storage_write && setting("FILES_TYPE", "local") != "local" {
            report.check(
                "File provider",
                crate::drive::diagnose_storage_write(self.files.clone()).await,
            );
        } else if setting("FILES_TYPE", "local") != "local" {
            report.check(
                "File provider",
                crate::drive::diagnose(self.files.clone(), probe).await,
            );
        }
        report.check("SMTP", System::diagnose_mail(&self, probe).await);
        let ldap = ldap::configure(&mut self.auth);
        let pool = self.probe_pool();
        let inspected = timeout(
            Duration::from_secs(10),
            database(&pool, &self.auth, matches!(ldap, Ok(Some(_)))),
        )
        .await
        .unwrap_or(Err("Schema check timed out"));
        let available = inspected.is_ok();
        if let Ok((_, sources)) = &inspected {
            sources.report();
        }
        report.check("PostgreSQL", inspected.map(|(version, _)| version));
        if available {
            report.check(
                "TOTP",
                Application::configure_factors(&mut self, &pool)
                    .await
                    .map(|shared| {
                        if shared {
                            "shared storage"
                        } else {
                            "single process only"
                        }
                    }),
            );
        }
        let identity = Identity::new(pool.clone(), self.auth);
        if let Ok(settings) = limits {
            report.check(
                "Redis",
                settings.probe(&identity, &self.secret, probe).await,
            );
        }
        let directory = match ldap {
            Ok(None) => Ok("disabled"),
            Ok(Some(_)) if probe => identity
                .prepare_ldap()
                .await
                .map(|_| "directory available")
                .map_err(|_| "Directory service unavailable"),
            Ok(Some(_)) => Ok("configured, network not probed"),
            Err(msg) => Err(msg),
        };
        report.check("LDAP", directory);
        let providers = if setting("AUTH_OPENID_ENABLED", "false") != "true" {
            Ok("disabled")
        } else if !probe {
            Ok("configured, network not probed")
        } else if matches!(
            timeout(Duration::from_secs(20), identity.prepare_openid()).await,
            Ok(Ok(()))
        ) && identity.openid_health()["status"] == "OK"
        {
            Ok("provider discovery succeeded")
        } else {
            Err("One or more providers unavailable")
        };
        report.check("OpenID", providers);
        pool.close().await;
        if report.failed > 0 {
            println!("{} check(s) failed", report.failed);
            Err("Doctor found problems")
        } else {
            println!("All checks passed");
            Ok(())
        }
    }
}

async fn database(
    pool: &PgPool,
    auth: &astering_identity::IdentityConfig,
    directory: bool,
) -> Outcome<(String, sources::Counts)> {
    let mut tx = pool.begin().await.map_err(|_| "Connection failed")?;
    sqlx::raw_sql("SET TRANSACTION READ ONLY; SET LOCAL search_path=public,pg_temp; SET LOCAL lock_timeout='3s'; SET LOCAL statement_timeout='5s'")
        .execute(&mut *tx).await.map_err(|_|"Cannot start read-only transaction")?;
    let version: i32 = sqlx::query_scalar("SELECT current_setting('server_version_num')::integer")
        .fetch_one(&mut *tx)
        .await
        .map_err(|_| "Cannot read server version")?;
    let additions = schema::inspect(&mut tx).await?;
    let sources = sources::inspect(&mut tx, auth, directory).await?;
    tx.rollback()
        .await
        .map_err(|_| "Read-only verification did not finish")?;
    Ok((
        format!("server_version_num={version} base=.81 additions={additions}"),
        sources,
    ))
}

#[derive(Default)]
struct Report {
    failed: usize,
}
impl Report {
    fn check(
        &mut self,
        label: &str,
        result: std::result::Result<impl std::fmt::Display, impl std::fmt::Display>,
    ) {
        match result {
            Ok(detail) => println!("[OK] {label} · {detail}"),
            Err(problem) => {
                self.failed += 1;
                println!("[FAIL] {label} · {problem}");
            }
        }
    }
}

// Create an exclusive, private inode in the actual file root. Unlink it
// before writing so even interrupted checks leave no data on disk.
fn check_root(root: &Path) -> std::io::Result<()> {
    let directory = fs::open(
        root,
        OFlags::DIRECTORY | OFlags::NOFOLLOW | OFlags::CLOEXEC | OFlags::RDONLY,
        Mode::empty(),
    )?;
    let name = format!(".astering-doctor-{}", uuid::Uuid::new_v4());
    let mut file = File::from(fs::openat(
        &directory,
        name.as_str(),
        OFlags::CREATE | OFlags::EXCL | OFlags::CLOEXEC | OFlags::RDWR | OFlags::NOFOLLOW,
        Mode::RUSR | Mode::WUSR,
    )?);
    fs::unlinkat(&directory, name.as_str(), AtFlags::empty())?;
    file.write_all(b"Astering")?;
    file.sync_data()?;
    file.rewind()?;
    let mut read = [0; 8];
    file.read_exact(&mut read)?;
    if &read != b"Astering" {
        return Err(std::io::Error::other("File root readback failed"));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn read_write_does_not_follow_links_or_leave_files() {
        let dir = tempfile::tempdir().unwrap();
        check_root(dir.path()).unwrap();
        assert_eq!(dir.path().read_dir().unwrap().count(), 0);
        let link = dir.path().join("mirror");
        std::os::unix::fs::symlink(dir.path(), &link).unwrap();
        assert!(check_root(&link).is_err());
    }
}
