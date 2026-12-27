//! A bounded queue only for post-commit account notices. The SQL-backed
//! notification outbox owns its own leases and never shares an idle client.
use super::{AccountMail, letter, session, settings};
use crate::config::setting;
use std::{sync::Arc, time::Duration};
use tokio::{
    sync::{mpsc, oneshot},
    time::{Instant, sleep_until, timeout},
};

pub(super) struct Limits {
    pub capacity: usize,
    pub idle: Duration,
}

impl Limits {
    pub(super) fn load() -> Result<Self, &'static str> {
        let capacity = setting("MAILER_QUEUELENGTH", "100")
            .parse::<usize>()
            .ok()
            .filter(|n| *n <= 4096)
            .ok_or("Set mailer.queuelength to 0..4096. Email changes require two slots.")?;
        let seconds = setting("MAILER_QUEUETIMEOUT", "30")
            .parse::<u64>()
            .ok()
            .filter(|n| *n <= 3600)
            .ok_or("Set mailer.queuetimeout to 0..3600 seconds.")?;
        // Reserve confirmations for both the current and new addresses
        // before committing the email change. Never block within the SQL tx.
        Ok(Self {
            capacity: capacity.max(2),
            idle: Duration::from_secs(seconds),
        })
    }
}

pub(super) async fn serve(
    store: Arc<settings::Store>,
    mut rx: mpsc::Receiver<AccountMail>,
    mut shutdown: oneshot::Receiver<()>,
    lifetime: Duration,
) {
    let mut draining = false;
    let mut active: Option<session::Idle> = None;
    loop {
        let expiry = active.as_ref().map(|client| client.expires);
        let next = tokio::select! {
         biased;
         _=&mut shutdown,if !draining=>{
            rx.close();
            draining=true;
            continue;
         }
         _=sleep_until(expiry.unwrap_or_else(Instant::now)),if expiry.is_some()=>{
            if let Some(client)=active.take(){client.close().await;}
            continue;
         }
         next=rx.recv()=>next,
        };
        let Some(mail) = next else { break };
        let source = store.clone();
        let previous = active.take();
        let delivery = async move {
            let config = tokio::task::spawn_blocking(move || source.read())
                .await
                .map_err(|_| "settings")?
                .map_err(|_| "settings")?;
            let (subject, body) = letter(mail.notice);
            session::deliver(
                config,
                previous,
                &mail.recipient,
                subject,
                body.as_str(),
                lifetime,
            )
            .await
        };
        match timeout(Duration::from_secs(30), delivery).await {
            Ok(Ok(connection)) => {
                active = connection;
                tracing::event!(name:"SMTP accepted account mail",tracing::Level::INFO,{});
            }
            Ok(Err(stage)) => {
                tracing::event!(name:"Account mail was not confirmed",tracing::Level::WARN,{stage})
            }
            Err(_) => tracing::event!(name:"Account mail timed out",tracing::Level::WARN,{}),
        }
    }
    if let Some(client) = active {
        client.close().await;
    }
}
