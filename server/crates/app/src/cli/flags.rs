//! Only options declared here can consume a value. Never treat a flag found
//! inside the supplied password, email, or an account name as a command.
use super::{Outcome, USAGE};
use std::collections::BTreeMap;
use std::io::{IsTerminal, Read};
use zeroize::Zeroizing;

#[derive(Default)]
pub(super) struct Flags(BTreeMap<&'static str, String>);

impl Flags {
    pub(super) fn parse(
        action: &str,
        mut input: impl Iterator<Item = String>,
    ) -> Outcome<(String, Self)> {
        let mut flags = Self::default();
        let mut target = None;
        while let Some(arg) = input.next() {
            if !arg.starts_with('-') {
                if arg.is_empty() || target.replace(arg).is_some() {
                    return Err(USAGE);
                }
                continue;
            }
            let (key, inline) = arg
                .split_once('=')
                .map_or((arg.as_str(), None), |(k, v)| (k, Some(v)));
            let (name, value) = match key {
                "--username" | "-u" => ("username", true),
                "--email" => ("email", true),
                "-e" if action == "change-status" => ("enable", false),
                "-e" => ("email", true),
                "--avatar-provider" | "-a" => ("avatar", true),
                "--language" => ("language", true),
                "--password" | "-p" => ("password", true),
                "--password-stdin" => ("pipe", false),
                "--direct" => ("direct", false),
                "-d" if action == "reset-password" => ("direct", false),
                "--disable" | "-d" => ("disable", false),
                "--enable" => ("enable", false),
                "--admin" => ("admin", false),
                "--no-admin" => ("no-admin", false),
                "--now" | "-n" => ("now", false),
                "--confirm" | "-c" => ("confirm", false),
                _ => return Err(USAGE),
            };
            let data = match (value, inline) {
                (true, None) => input.next().filter(|v| !v.starts_with("--")).ok_or(USAGE)?,
                (true, Some(v)) => v.to_owned(),
                (false, None) => String::new(),
                (false, Some(_)) => return Err(USAGE),
            };
            if flags.0.insert(name, data).is_some() {
                return Err(USAGE);
            }
        }
        let target = match (action, target) {
            ("list" | "create", None) => String::new(),
            ("update" | "reset-password" | "change-status" | "delete" | "set-admin", Some(t)) => t,
            _ => return Err(USAGE),
        };
        Ok((target, flags))
    }
    pub(super) fn value(&mut self, name: &str) -> Option<String> {
        self.0.remove(name)
    }
    pub(super) fn flag(&mut self, name: &str) -> bool {
        self.value(name).is_some()
    }
    pub(super) fn finish(&self) -> Outcome<()> {
        if !self.0.is_empty() {
            return Err(USAGE);
        }
        Ok(())
    }
    pub(super) fn password(&mut self) -> Outcome<String> {
        let pipe = self.flag("pipe");
        let text = self.value("password");
        self.finish()?;
        if let Some(p) = text {
            if pipe || p.is_empty() {
                return Err(USAGE);
            }
            eprintln!("Warning: command arguments can be recorded. Prefer --password-stdin.");
            return Ok(p);
        }
        if std::io::stdin().is_terminal() {
            if pipe {
                return Err("Use --password-stdin with a pipe, never a visible prompt.");
            }
            let ask = |prompt| {
                rpassword::prompt_password(prompt)
                    .map(Zeroizing::new)
                    .map_err(|_| "Cannot read terminal")
            };
            let mut first = ask("Enter password: ")?;
            let second = ask("Confirm password: ")?;
            if first.is_empty() || first != second {
                return Err("Passwords are empty or do not match");
            }
            return Ok(std::mem::take(&mut *first));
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

#[cfg(test)]
mod tests {
    use super::*;
    fn parse(action: &str, input: &[&str]) -> Outcome<(String, Flags)> {
        Flags::parse(action, input.iter().map(|x| x.to_string()))
    }
    #[test]
    fn legacy_flags_and_positionals_cannot_be_confused() {
        let (target, mut flags) = parse("change-status", &["-e", "alice"]).unwrap();
        assert_eq!(target, "alice");
        assert!(flags.flag("enable"));
        flags.finish().unwrap();
        let (target, mut flags) = parse(
            "update",
            &["-u", "next", "5", "--email=person@example.test"],
        )
        .unwrap();
        assert_eq!(target, "5");
        assert_eq!(flags.value("username").as_deref(), Some("next"));
        assert_eq!(flags.value("email").as_deref(), Some("person@example.test"));
        flags.finish().unwrap();
        assert!(parse("update", &["--email", "--username", "5"]).is_err());
        assert!(parse("change-status", &["--disable=false", "5"]).is_err());
        assert!(parse("create", &["-e", "one", "--email=two"]).is_err());
        assert!(parse("delete", &["--confirm", "one", "two"]).is_err());
        assert!(
            parse(
                "create",
                &["-u", "name", "--password-stdin", "--password=--confirm"]
            )
            .unwrap()
            .1
            .password()
            .is_err()
        );
    }
}
