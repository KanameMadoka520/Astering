use super::{read, setting};
use astering_identity::{Defaults, IdentityConfig};
use chrono_tz::Tz;

fn flag(key: &str, default: bool) -> Result<bool, &'static str> {
    match read(key).as_deref() {
        None => Ok(default),
        Some("true" | "1") => Ok(true),
        Some("false" | "0") => Ok(false),
        _ => Err("Invalid boolean in defaultsettings"),
    }
}

fn timezone(value: String) -> String {
    if value.is_empty() || value.parse::<Tz>().is_ok() {
        return value;
    }
    tracing::warn!("Unknown defaultsettings.timezone. New profiles inherit service.timezone.");
    String::new()
}

pub(super) fn configure(auth: &mut IdentityConfig) -> Result<(), &'static str> {
    auth.set_defaults(Defaults {
        avatar_provider: setting("DEFAULTSETTINGS_AVATAR_PROVIDER", "initials"),
        avatar_file_id: setting("DEFAULTSETTINGS_AVATAR_FILE_ID", "0")
            .parse()
            .map_err(|_| "Invalid defaultsettings.avatar_file_id")?,
        email_reminders_enabled: flag("DEFAULTSETTINGS_EMAIL_REMINDERS_ENABLED", false)?,
        discoverable_by_name: flag("DEFAULTSETTINGS_DISCOVERABLE_BY_NAME", false)?,
        discoverable_by_email: flag("DEFAULTSETTINGS_DISCOVERABLE_BY_EMAIL", false)?,
        overdue_tasks_reminders_enabled: flag(
            "DEFAULTSETTINGS_OVERDUE_TASKS_REMINDERS_ENABLED",
            true,
        )?,
        overdue_tasks_reminders_time: setting(
            "DEFAULTSETTINGS_OVERDUE_TASKS_REMINDERS_TIME",
            "9:00",
        ),
        default_project_id: setting("DEFAULTSETTINGS_DEFAULT_PROJECT_ID", "0")
            .parse()
            .map_err(|_| "Invalid defaultsettings.default_project_id")?,
        week_start: setting("DEFAULTSETTINGS_WEEK_START", "0")
            .parse()
            .map_err(|_| "Invalid defaultsettings.week_start")?,
        language: setting("DEFAULTSETTINGS_LANGUAGE", ""),
        timezone: timezone(setting("DEFAULTSETTINGS_TIMEZONE", "")),
    })
}

#[cfg(test)]
mod tests {
    #[test]
    fn legacy_defaults_inherit_site_timezone_on_absent_or_unknown_name() {
        for value in ["GMT", "Asia/Shanghai", "America/New_York"] {
            assert_eq!(super::timezone(value.into()), value);
        }
        for value in ["", "Bad/Zone"] {
            assert_eq!(super::timezone(value.into()), "");
        }
    }
}
