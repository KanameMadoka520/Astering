//! .81 used Viper and Go's strconv.ParseBool. Interpret legacy spelling
//! only for known flags. Never coerce account names, secrets, numbers,
//! database settings, textual notices or application-specific job modes.
pub(super) fn value(name: &str, raw: String) -> String {
    let normalized = match raw.as_str() {
        "1" | "t" | "T" | "True" | "TRUE" => "true",
        "0" | "f" | "F" | "False" | "FALSE" => "false",
        _ => return raw,
    };
    if matches!(
        name,
        "AUDIT_ENABLED"
            | "AUTH_LDAP_ENABLED"
            | "AUTH_LDAP_GROUPSYNCENABLED"
            | "AUTH_LDAP_GROUPSYNCUSESERVICEACCOUNT"
            | "AUTH_LDAP_USETLS"
            | "AUTH_LDAP_VERIFYTLS"
            | "AUTH_LOCAL_ENABLED"
            | "AUTH_OPENID_ENABLED"
            | "AUTOTLS_ENABLED"
            | "BACKGROUNDS_ENABLED"
            | "BACKGROUNDS_PROVIDERS_UNSPLASH_ENABLED"
            | "BACKGROUNDS_PROVIDERS_UPLOAD_ENABLED"
            | "CORS_ENABLE"
            | "DATABASE_TLS"
            | "DEFAULTSETTINGS_DISCOVERABLE_BY_EMAIL"
            | "DEFAULTSETTINGS_DISCOVERABLE_BY_NAME"
            | "DEFAULTSETTINGS_EMAIL_REMINDERS_ENABLED"
            | "DEFAULTSETTINGS_OVERDUE_TASKS_REMINDERS_ENABLED"
            | "FILES_S3_DISABLESIGNING"
            | "FILES_S3_USEPATHSTYLE"
            | "LOG_ENABLED"
            | "MAILER_ENABLED"
            | "MAILER_FORCESSL"
            | "MAILER_SKIPTLSVERIFY"
            | "METRICS_ENABLED"
            | "METRICS_PPROF"
            | "MIGRATION_MICROSOFTTODO_ENABLE"
            | "MIGRATION_TODOIST_ENABLE"
            | "MIGRATION_TRELLO_ENABLE"
            | "OUTGOINGREQUESTS_ALLOWNONROUTABLEIPS"
            | "PLUGINS_ENABLED"
            | "RATELIMIT_ENABLED"
            | "REDIS_ENABLED"
            | "SENTRY_ENABLED"
            | "SENTRY_FRONTENDENABLED"
            | "SERVICE_ALLOWICONCHANGES"
            | "SERVICE_DEMOMODE"
            | "SERVICE_ENABLECALDAV"
            | "SERVICE_ENABLEEMAILREMINDERS"
            | "SERVICE_ENABLELINKSHARING"
            | "SERVICE_ENABLEOPENIDTEAMUSERSEARCH"
            | "SERVICE_ENABLEPUBLICTEAMS"
            | "SERVICE_ENABLEREGISTRATION"
            | "SERVICE_ENABLETASKATTACHMENTS"
            | "SERVICE_ENABLETASKCOMMENTS"
            | "SERVICE_ENABLETOTP"
            | "SERVICE_ENABLEUSERDELETION"
            | "WEBHOOKS_ALLOWNONROUTABLEIPS"
            | "WEBHOOKS_ENABLED"
    ) {
        return normalized.into();
    }
    raw
}

pub(super) fn signing_key(
    primary: Option<String>,
    fallback: impl FnOnce() -> Option<String>,
) -> Result<String, &'static str> {
    // .81 considered an empty service.secret unset when jwtsecret was set.
    // A missing/unreadable/empty secret *file* has already failed parsing.
    // Never strip whitespace, rewrite values or generate a replacement.
    let key = primary
        .filter(|s| !s.is_empty())
        .or_else(fallback)
        .ok_or("Missing stable service.secret or service.jwtsecret")?;
    if key.trim().is_empty() {
        return Err("Service secret must not be blank");
    }
    Ok(key)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn legacy_flags_do_not_coerce_non_flags() {
        for flag in [
            "SERVICE_ENABLEOPENIDTEAMUSERSEARCH",
            "SERVICE_ENABLEPUBLICTEAMS",
            "SERVICE_ENABLEREGISTRATION",
            "AUTH_LOCAL_ENABLED",
            "AUTH_LDAP_VERIFYTLS",
        ] {
            for val in ["1", "T", "TRUE", "true", "True", "t"] {
                assert_eq!(value(flag, val.into()), "true");
            }
            for val in ["0", "F", "FALSE", "false", "False", "f"] {
                assert_eq!(value(flag, val.into()), "false");
            }
            for val in ["", "2", "none", "partial"] {
                assert_eq!(value(flag, val.into()), val);
            }
        }
        for name in [
            "SERVICE_SECRET",
            "SERVICE_JWTSECRET",
            "DATABASE_PASSWORD",
            "DATABASE_MAXOPENCONNECTIONS",
            "SERVICE_MOTD",
            "JOBS_AUTH_MAINTENANCE",
            "AUTH_LDAP_ATTRIBUTE_ID",
            "METRICS_USERNAME",
            "SERVICE_UNIXSOCKETMODE",
        ] {
            for val in ["0", "1", "False", "T"] {
                assert_eq!(value(name, val.into()), val);
            }
        }
    }

    #[test]
    fn primary_signing_key_wins_unless_exactly_empty() {
        for value in ["primary", " padded ", "0", "F"] {
            assert_eq!(signing_key(Some(value.into()), || panic!()).unwrap(), value);
        }
        for key in [None, Some(String::new())] {
            assert_eq!(
                signing_key(key.clone(), || Some("legacy".into())).unwrap(),
                "legacy"
            );
            assert!(signing_key(key.clone(), || None).is_err());
            assert!(signing_key(key.clone(), || Some(String::new())).is_err());
            assert!(signing_key(key, || Some("  ".into())).is_err());
        }
        assert!(signing_key(Some(" ".into()), || panic!()).is_err());
    }
}
