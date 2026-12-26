//! Server operator commands. No command handler is registered as an HTTP route.
use crate::{Application, Config, retirement};
use astering_identity::AccountCommand;
use std::io::{IsTerminal, Read};
use zeroize::Zeroizing;
type Outcome<T> = std::result::Result<T, &'static str>;
const USAGE: &str = "Usage: astering user list | create | update ID | change-status ID | reset-password ID | set-admin USER | delete ID --confirm";

struct Flags {
    values: Vec<String>,
}
impl Flags {
    fn value(&mut self, names: &[&str]) -> Outcome<Option<String>> {
        let Some(index) = self.values.iter().position(|v| names.contains(&v.as_str())) else {
            return Ok(None);
        };
        self.values.remove(index);
        if index == self.values.len() || self.values[index].starts_with("--") {
            return Err(USAGE);
        }
        Ok(Some(self.values.remove(index)))
    }
    fn flag(&mut self, keys: &[&str]) -> bool {
        if let Some(i) = self.values.iter().position(|v| keys.contains(&v.as_str())) {
            self.values.remove(i);
            true
        } else {
            false
        }
    }
    fn finish(self) -> Outcome<()> {
        if !self.values.is_empty() {
            return Err(USAGE);
        }
        Ok(())
    }
    fn password(&mut self) -> Outcome<String> {
        let pipe = self.flag(&["--password-stdin"]);
        if let Some(p) = self.value(&["--password", "-p"])? {
            if pipe {
                return Err(USAGE);
            }
            return Ok(p);
        }
        if std::io::stdin().is_terminal() {
            return Err("Use --password-stdin with a pipe. Never put secrets in shell history.");
        }
        let mut raw = Zeroizing::new(String::new());
        std::io::stdin()
            .take(76)
            .read_to_string(&mut raw)
            .map_err(|_| "Cannot read password")?;
        let value = raw
            .strip_suffix("\r\n")
            .or_else(|| raw.strip_suffix('\n'))
            .unwrap_or(&raw);
        if raw.len() >= 76 || value.contains(['\n', '\r', '\0']) || value.is_empty() {
            return Err("Expected one password on standard input");
        }
        Ok(value.into())
    }
}
impl Application {
    pub async fn user_command(cfg: Config, args: Vec<String>) -> Outcome<()> {
        let app = Self::connect(cfg).await?;
        let result = app.execute_user(args).await;
        app.close().await;
        result
    }
    async fn execute_user(&self, args: Vec<String>) -> Outcome<()> {
        let mut iter = args.into_iter();
        let action = iter.next().ok_or(USAGE)?;
        let target = if matches!(action.as_str(), "list" | "create") {
            String::new()
        } else {
            iter.next().ok_or(USAGE)?
        };
        let mut flags = Flags {
            values: iter.collect(),
        };
        let api = &self.0.auth;
        let cmd = match action.as_str() {
            "list" => {
                let email = flags.value(&["--email", "-e"])?;
                flags.finish()?;
                let mut after = 0;
                loop {
                    let rows = api
                        .operator_users(email.as_deref(), after)
                        .await
                        .map_err(|e| e.message)?;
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
                username: flags.value(&["--username", "-u"])?.ok_or(USAGE)?,
                email: flags.value(&["--email", "-e"])?.ok_or(USAGE)?,
                avatar: flags.value(&["--avatar-provider", "-a"])?,
                language: flags
                    .value(&["--language"])?
                    .unwrap_or_else(|| "zh-CN".into()),
                password: flags.password()?,
            },
            "update" => {
                let username = flags.value(&["--username", "-u"])?;
                let email = flags.value(&["--email", "-e"])?;
                let avatar = flags.value(&["--avatar-provider", "-a"])?;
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
                if flags.flag(&["--direct", "-d"]) {
                    AccountCommand::SetPassword(flags.password()?)
                } else {
                    AccountCommand::ResetMail
                }
            }
            "change-status" => AccountCommand::Enabled(
                match (
                    flags.flag(&["--enable", "-e"]),
                    flags.flag(&["--disable", "-d"]),
                ) {
                    (true, false) => Some(true),
                    (false, true) => Some(false),
                    (false, false) => None,
                    _ => return Err(USAGE),
                },
            ),
            "set-admin" => AccountCommand::Administrator(
                match (flags.flag(&["--admin"]), flags.flag(&["--no-admin"])) {
                    (true, false) => true,
                    (false, true) => false,
                    _ => return Err(USAGE),
                },
            ),
            "delete" => {
                if !flags.flag(&["--confirm", "-c"]) {
                    return Err("Explicit --confirm required for deletion");
                }
                if flags.flag(&["--now", "-n"]) {
                    flags.finish()?;
                    let id = target.parse::<i64>().map_err(|_| USAGE)?;
                    let mut tx = self
                        .0
                        .pool
                        .begin()
                        .await
                        .map_err(|_| "Database unavailable")?;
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
