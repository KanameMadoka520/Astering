//! Process-wide switches are read once before constructing the router. A task
//! expansion, an old client and a resumed tool plan must see the same policy.
use crate::config::setting;
use std::sync::LazyLock;

pub(crate) struct Features {
    pub comments: bool,
    pub demo: bool,
    pub icons: bool,
    pub reminders: bool,
    pub motd: String,
    pub imprint: String,
    pub privacy: String,
}

fn flag(value: &str) -> Option<bool> {
    match value.trim().to_ascii_lowercase().as_str() {
        "true" | "1" | "t" | "yes" | "on" => Some(true),
        "false" | "0" | "f" | "no" | "off" => Some(false),
        _ => None,
    }
}

static SERVICE: LazyLock<Result<Features, &'static str>> = LazyLock::new(|| {
    Ok(Features {
        comments: flag(&setting("SERVICE_ENABLETASKCOMMENTS", "true"))
            .ok_or("Invalid service.enabletaskcomments")?,
        demo: flag(&setting("SERVICE_DEMOMODE", "false")).ok_or("Invalid service.demomode")?,
        icons: flag(&setting("SERVICE_ALLOWICONCHANGES", "false"))
            .ok_or("Invalid service.allowiconchanges")?,
        reminders: flag(&setting("SERVICE_ENABLEEMAILREMINDERS", "true"))
            .ok_or("Invalid service.enableemailreminders")?,
        motd: setting("SERVICE_MOTD", ""),
        imprint: setting("LEGAL_IMPRINTURL", ""),
        privacy: setting("LEGAL_PRIVACYURL", ""),
    })
});

pub(crate) fn load() -> Result<&'static Features, &'static str> {
    SERVICE.as_ref().map_err(|message| *message)
}

pub(crate) fn comments() -> bool {
    load().is_ok_and(|settings| settings.comments)
}

pub(crate) fn comment_path(path: &str) -> bool {
    path.starts_with("/comments/") || (path.starts_with("/tasks/") && path.contains("/comments"))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn keeps_task_reactions_separate() {
        for p in [
            "/tasks/{task}/comments/{comment}",
            "/comments/{comment}/reactions",
            "/tasks/:task/comments",
        ] {
            assert!(comment_path(p));
        }
        assert!(!comment_path("/tasks/{task}/reactions"));
        assert!(!comment_path("/notes/{note}"));
        assert_eq!(flag("0"), Some(false));
        assert_eq!(flag("TRUE"), Some(true));
        assert_eq!(flag(""), None);
    }
}
