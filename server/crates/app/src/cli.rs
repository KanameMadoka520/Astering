//! Server operator commands. No command handler is registered as an HTTP route.
mod diagnostics;
use crate::{Application, Config, retirement};
use astering_identity::AccountCommand;
mod flags;
use flags::Flags;
type Outcome<T> = std::result::Result<T, &'static str>;
const USAGE: &str = "Usage: astering user list | create | update ID | change-status ID | reset-password ID | set-admin USER | delete ID --confirm";

impl Application {
    pub async fn user_command(cfg: Config, args: Vec<String>) -> Outcome<()> {
        let mut iter = args.into_iter();
        let action = iter.next().ok_or(USAGE)?;
        let (target, flags) = Flags::parse(&action, iter)?;
        let (cfg, pool, _) = Self::prepare(cfg).await?;
        // Never start HTTP jobs, account sweeps, directory sync or LISTEN.
        let app = Self::components(cfg, pool, false, Default::default())?;
        let result = app.execute_user(action, target, flags).await;
        app.close().await;
        result
    }
    async fn execute_user(&self, action: String, target: String, mut flags: Flags) -> Outcome<()> {
        let api = &self.0.auth;
        let cmd = match action.as_str() {
            "list" => {
                let email = flags.value("email");
                flags.finish()?;
                let mut after = 0;
                loop {
                    let rows = api
                        .operator_users(email.as_deref(), after)
                        .await
                        .map_err(|e| e.message)?;
                    if email.is_some() && after == 0 && rows.is_empty() {
                        return Err("User not found");
                    }
                    for user in &rows {
                        println!("{user}");
                        after = user["id"].as_i64().ok_or("Missing user ID")?
                    }
                    if rows.len() < 256 {
                        break;
                    }
                }
                return Ok(());
            }
            "create" => AccountCommand::Create {
                username: flags.value("username").ok_or(USAGE)?,
                email: flags.value("email").ok_or(USAGE)?,
                avatar: flags.value("avatar"),
                language: flags.value("language").unwrap_or_default(),
                password: flags.password()?,
            },
            "update" => {
                let username = flags.value("username");
                let email = flags.value("email");
                let avatar = flags.value("avatar");
                if username.is_none() && email.is_none() && avatar.is_none() {
                    return Err(USAGE);
                }
                AccountCommand::Edit {
                    username,
                    email,
                    avatar,
                }
            }
            "reset-password" => {
                if flags.flag("direct") {
                    AccountCommand::SetPassword(flags.password()?)
                } else {
                    AccountCommand::ResetMail
                }
            }
            "change-status" => {
                AccountCommand::Enabled(match (flags.flag("enable"), flags.flag("disable")) {
                    (true, false) => Some(true),
                    (false, true) => Some(false),
                    (false, false) => None,
                    _ => return Err(USAGE),
                })
            }
            "set-admin" => {
                AccountCommand::Administrator(match (flags.flag("admin"), flags.flag("no-admin")) {
                    (true, false) => true,
                    (false, true) => false,
                    _ => return Err(USAGE),
                })
            }
            "delete" => {
                if !flags.flag("confirm") {
                    return Err("Explicit --confirm required for deletion");
                }
                if flags.flag("now") {
                    flags.finish()?;
                    let mut tx = self
                        .0
                        .pool
                        .begin()
                        .await
                        .map_err(|_| "Database unavailable")?;
                    let id = api
                        .operator_lock_target(&mut tx, &target)
                        .await
                        .map_err(|e| e.message)?;
                    retirement::retire(&mut tx,id,None).await.map_err(|_|"Account removal refused. Check permissions, pending work and migration state.")?;
                    tx.commit()
                        .await
                        .map_err(|_| "Verify account deletion before retrying")?;
                    retirement::cleanup_after_delete(self).await?;
                    println!("Deleted account {id}");
                    return Ok(());
                }
                AccountCommand::RequestDeletion
            }
            _ => return Err(USAGE),
        };
        flags.finish()?;
        let id = api
            .operator_account(&target, cmd)
            .await
            .map_err(|e| e.message)?;
        println!("Account {id}: {action}");
        Ok(())
    }
}
