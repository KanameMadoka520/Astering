//! Astering's site controls are separate from the instance directory.
//! These endpoints only recognize active human sessions.
use crate::{Actor, Application, Config, Problem, Result};
use axum::{
    Json, Router,
    extract::State,
    http::{HeaderMap, StatusCode},
    routing::get,
};
use serde_json::{Value, json};
use std::sync::Arc;

mod mail;
mod metrics;
mod settings;
mod storage;

use tokio::{sync::Mutex, time::Instant};

pub(crate) struct System {
    mail: Arc<settings::Store>,
    pub(crate) delivery: mail::delivery::Dispatch,
    mail_test: Mutex<Option<Instant>>,
    telemetry: metrics::Telemetry,
}

impl System {
    async fn smtp(&self) -> std::result::Result<mail::Runtime, &'static str> {
        let mail = self.mail.clone();
        tokio::task::spawn_blocking(move || mail.read())
            .await
            .map_err(|_| "settings")?
            .map_err(|_| "settings")
    }
    pub(crate) async fn notification_enabled(&self) -> std::result::Result<bool, &'static str> {
        self.smtp().await.map(|c| c.enabled)
    }
    pub(crate) async fn notification(
        &self,
        recipient: &str,
        subject: &'static str,
        text: &str,
    ) -> std::result::Result<(), &'static str> {
        let runtime = self.smtp().await?;
        mail::delivery::send(&runtime, recipient, subject, text).await
    }
    fn settings(cfg: &Config) -> std::result::Result<settings::Store, &'static str> {
        settings::Store::new(&cfg.files, &cfg.secret, mail::Runtime::environment()?)
    }

    /// CLI checks and explicit delivery use the exact encrypted store used
    /// by the server, without spawning a background account-mail receiver.
    pub(crate) async fn diagnose_mail(
        cfg: &Config,
        connect: bool,
    ) -> std::result::Result<&'static str, &'static str> {
        let runtime = Self::settings(cfg)?
            .read()
            .map_err(|_| "Cannot read SMTP settings")?;
        mail::diagnose(&runtime, connect).await
    }
    pub(crate) async fn test_mail(
        cfg: &Config,
        recipient: &str,
    ) -> std::result::Result<(), &'static str> {
        let runtime = Self::settings(cfg)?
            .read()
            .map_err(|_| "Cannot read SMTP settings")?;
        mail::delivery::test(&runtime, recipient, &cfg.public_url).await
    }
    pub(crate) async fn check_mail(cfg: &Config) -> std::result::Result<(), &'static str> {
        let runtime = Self::settings(cfg)?
            .read()
            .map_err(|_| "Cannot read SMTP settings")?;
        mail::delivery::check(&runtime).await
    }

    pub(crate) fn new(cfg: &mut Config) -> std::result::Result<Self, &'static str> {
        let mail = Arc::new(Self::settings(cfg)?);
        let policy = mail.clone();
        cfg.auth
            .set_mailer_policy(move || policy.read().ok().map(|m| m.enabled));
        Ok(Self {
            delivery: mail::delivery::Dispatch::new(cfg, mail.clone())?,
            mail,
            mail_test: Mutex::default(),
            telemetry: metrics::Telemetry::new(cfg.files.clone()),
        })
    }
}
pub(crate) fn routes() -> Router<Application> {
    Router::new()
        .route("/system/settings-access", get(mail::access))
        .route("/system/mail-settings", get(mail::read).post(mail::update))
        .route(
            "/system/mail-settings/test",
            axum::routing::post(mail::test::send),
        )
        .route("/system/status", get(status))
}
async fn status(State(app): State<Application>, _: Actor) -> Result<Json<Value>> {
    let data = app.0.system.telemetry.read(&app.0.pool).await?;
    Ok(app.envelope("Snapshot", data))
}
