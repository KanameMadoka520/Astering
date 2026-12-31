#![forbid(unsafe_code)]
use astering::{Application, Config};
use tokio::signal;

#[tokio::main]
async fn main() {
    if let Err(message) = serve().await {
        // Only static, actionable startup diagnostics. Never emit arguments,
        // values from the config file, or driver error details.
        eprintln!("{message}");
        std::process::exit(1);
    }
}

const HELP: &str = "Usage: astering [--config FILE] COMMAND
  web | serve                              Start HTTP (default)
  version                                  Show version
  healthcheck                              Probe PostgreSQL for up to two seconds
  doctor [--probe-services] [--probe-storage-write]
  testmail EMAIL                           Send one test message
  testmail --check                          Check SMTP connection and authentication without sending
  migrate [status|list|activity|audit|audit-objects|init|up|rollback-additions]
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
    let web = args.is_empty() || matches!(args.as_slice(), [name] if name=="web"||name=="serve");
    let _logs = Config::init_logging(!web)?;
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
        [cmd, flags @ ..] if cmd == "doctor" => {
            let (mut services, mut storage_write) = (false, false);
            for flag in flags {
                match flag.as_str() {
                    "--probe-services" if !services => services = true,
                    "--probe-storage-write" if !storage_write => storage_write = true,
                    _ => return Err(HELP),
                }
            }
            return Config::load()?.doctor(services, storage_write).await;
        }
        [cmd, flag] if cmd == "testmail" && flag == "--check" => {
            return Config::load()?.check_mail().await;
        }
        [cmd, recipient] if cmd == "testmail" => return Config::load()?.testmail(recipient).await,
        [cmd, action] if cmd == "migrate" => return Config::load()?.migrate(action).await,
        [cmd] if cmd == "migrate" => return Config::load()?.migrate("status").await,
        [] => {}
        [cmd] if cmd == "serve" || cmd == "web" => {}
        _ => return Err(HELP),
    }
    let config = Config::load()?;
    let listener = config.listen().await?;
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
    let meal_photos = app.start_meal_upload_expiry();
    let router = app.routes();
    tracing::event!(name:"Astering API ready",tracing::Level::INFO,{});
    let signal = app.clone();
    let result = listener
        .serve(router, async move {
            shutdown().await;
            signal.begin_shutdown();
        })
        .await;
    app.begin_shutdown();
    let mut failed = false;
    for worker in [
        hooks,
        notification_mail,
        exports,
        Some(meal_photos),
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
        // All workers notice shutdown between units of work. Keep the
        // database open for final receipts, including confirmed SMTP DATA.
        if worker.await.is_err() {
            failed = true;
        }
    }
    app.close().await;
    result?;
    if failed {
        return Err("A background worker stopped unexpectedly; check pending work");
    }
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
