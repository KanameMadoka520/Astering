#![forbid(unsafe_code)]
use astering::{Application, Config};
use std::net::SocketAddr;
use tokio::{net::TcpListener, signal};

#[tokio::main]
async fn main() {
    // Machine-readable subcommand output must never be mixed with diagnostics.
    tracing_subscriber::fmt()
        .with_target(false)
        .with_writer(std::io::stderr)
        .init();
    if let Err(message) = serve().await {
        tracing::error!(message);
        std::process::exit(1);
    }
}

const HELP: &str = "Usage: astering [--config FILE] COMMAND
  web | serve                              Start HTTP (default)
  version                                  Show version
  healthcheck                              Probe PostgreSQL for up to two seconds
  doctor [--probe-services]                Check config, storage and dependencies
  testmail EMAIL                           Send one test message
  migrate [status|list|init|up|rollback-additions]
  dump | restore                           Database and file archives
  repair COMMAND [--dry-run]               Inspect or fix inconsistent records
  user list [-e EMAIL]
  user create -u NAME -e EMAIL [-a AVATAR] [--language TAG] --password-stdin
  user update ID [-u NAME] [-e EMAIL] [-a AVATAR]
  user reset-password ID [--direct --password-stdin]
  user change-status ID [--enable | --disable]
  user set-admin USER (--admin | --no-admin)
  user delete ID --confirm [--now]";
async fn serve() -> Result<(), &'static str> {
    let mut args: Vec<_> = std::env::args().skip(1).collect();
    Config::configure_args(&mut args)?;
    if args.iter().any(|a| matches!(a.as_str(), "-h" | "--help"))
        || args.first().is_some_and(|s| s == "help")
    {
        println!("{HELP}");
        return Ok(());
    }
    if args
        .first()
        .is_some_and(|s| matches!(s.as_str(), "dump" | "restore"))
    {
        return Config::load()?.archive_command(&args).await;
    }
    if args.first().is_some_and(|s| s == "repair") {
        return Config::load()?.repair_command(&args[1..]).await;
    }
    if args.first().is_some_and(|s| s == "user") {
        return Application::user_command(Config::load()?, args.into_iter().skip(1).collect())
            .await;
    }
    match args.as_slice() {
        [cmd] if matches!(cmd.as_str(), "version" | "--version" | "-V") => {
            println!("Astering {}", env!("CARGO_PKG_VERSION"));
            return Ok(());
        }
        [cmd] if cmd == "healthcheck" => return Config::load()?.healthcheck().await,
        [cmd] if cmd == "doctor" => return Config::load()?.doctor(false).await,
        [cmd, flag] if cmd == "doctor" && flag == "--probe-services" => {
            return Config::load()?.doctor(true).await;
        }
        [cmd, recipient] if cmd == "testmail" => return Config::load()?.testmail(recipient).await,
        [cmd, action] if cmd == "migrate" => return Config::load()?.migrate(action).await,
        [cmd] if cmd == "migrate" => return Config::load()?.migrate("status").await,
        [] => {}
        [cmd] if cmd == "serve" || cmd == "web" => {}
        _ => return Err(HELP),
    }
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
    let notification_mail = app.start_notification_mail().await?;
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
        notification_mail,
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
