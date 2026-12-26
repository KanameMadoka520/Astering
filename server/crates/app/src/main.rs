#![forbid(unsafe_code)]
use astering::{Application, Config};
use std::net::SocketAddr;
use tokio::{net::TcpListener, signal};

#[tokio::main]
async fn main() {
    tracing_subscriber::fmt().with_target(false).init();
    if let Err(message) = serve().await {
        tracing::error!(message);
        std::process::exit(1);
    }
}

async fn serve() -> Result<(), &'static str> {
    let config = Config::load()?;
    let listener = TcpListener::bind(config.address)
        .await
        .map_err(|_| "Cannot bind service listener")?;
    let app = Application::connect(config).await?;
    let reminders = app.start_reminders().await?;
    let versions = app.start_daily_history().await?;
    let expiry = app.start_task_expiry().await?;
    let retirement = app.start_account_expiry().await?;
    let automations = app.start_automation_jobs().await?;
    let hooks = app.start_webhooks().await?;
    let exports = app.start_export_expiry().await?;
    let bark = app.start_bark().await?;
    let router = app.routes();
    tracing::info!("Astering API ready");
    axum::serve(
        listener,
        router.into_make_service_with_connect_info::<SocketAddr>(),
    )
    .with_graceful_shutdown(shutdown())
    .await
    .map_err(|_| "Service failure")?;
    for worker in [
        hooks,
        exports,
        bark,
        automations,
        retirement,
        expiry,
        versions,
        reminders,
    ]
    .into_iter()
    .flatten()
    {
        worker.abort();
        let _ = worker.await;
    }
    app.close().await;
    Ok(())
}

async fn shutdown() {
    #[cfg(unix)]
    if let Ok(mut term) = signal::unix::signal(signal::unix::SignalKind::terminate()) {
        tokio::select! {
            _ = term.recv() => {},
            _ = signal::ctrl_c() => {},
        }
        return;
    }
    let _ = signal::ctrl_c().await;
}
