//! The allowlisted destination vocabulary. The model only provides a candidate.
use super::*;
use serde::Serialize;
use unicode_normalization::UnicodeNormalization;
pub(super) const PAGE: &[&str] = &[
    "home",
    "open",
    "today",
    "overdue",
    "upcoming",
    "calendar",
    "projects",
    "project",
    "board",
    "list",
    "table",
    "gantt",
    "versions",
    "projectSharing",
    "projectBackground",
    "timeline",
    "lifecycle",
    "task",
    "notes",
    "note",
    "compass",
    "principle",
    "action",
    "vision",
    "memory",
    "journal",
    "drive",
    "driveTrash",
    "drivePinned",
    "arona",
    "aronaPreferences",
    "automations",
    "labels",
    "teams",
    "settings",
    "models",
    "speech",
    "roles",
    "mcp",
    "storage",
    "sessions",
    "push",
    "showcase",
    "profile",
    "email",
    "notesShared",
    "notesIncoming",
    "wellness",
    "wellnessSleep",
    "wellnessTrends",
    "wellnessReviews",
    "wellnessCircle",
    "wellnessSettings",
    "driveTeam",
    "driveTemporary",
    "driveOrphan",
    "driveProject",
    "driveFile",
    "timeTracking",
    "notifications",
    "feeds",
    "caldav",
    "totp",
    "unknown",
];
pub(super) const NOTE_FILTER: &[&str] = &[
    "activity",
    "created",
    "recorded",
    "latest_recording",
    "pinned",
    "latest",
];
pub(super) const SECTION: &[&str] = &["transcript", "article", "preview"];
pub(super) const PERIOD: &[&str] = &[
    "today",
    "tomorrow",
    "dayAfterTomorrow",
    "yesterday",
    "thisWeek",
    "nextWeek",
    "lastWeek",
    "thisMonth",
    "nextMonth",
    "lastMonth",
];
pub(super) const VIEW: &[&str] = &["day", "week", "month", "agenda"];
const FILE_TYPE: &[&str] = &["image", "video", "audio", "document", "archive", "other"];

fn drive_collection(page: &str) -> bool {
    matches!(
        page,
        "drive"
            | "driveTrash"
            | "drivePinned"
            | "driveTeam"
            | "driveTemporary"
            | "driveOrphan"
            | "driveProject"
    )
}

const SURFACES: &[&str] = &[
    "calendar", "notes", "board", "table", "wellness", "compass", "drive", "settings",
];

pub(crate) fn navigation_schema(doc: &mut Value) {
    let schemas = &mut doc["components"]["schemas"];
    let intent = &mut schemas["NavigationIntent"]["properties"];
    intent["page"]["enum"] = json!(PAGE);
    intent["file_type"] = json!({
        "description":"Optional allowlisted type for a Drive collection or project.",
        "enum":FILE_TYPE,
        "type":"string"
    });
    intent["current_project"]["description"] = json!(
        "For a task scoped to the current project, or that project's files. Cannot be combined with in_project."
    );
    schemas["VoiceCommand"]["properties"]["surface"]["enum"] = json!(SURFACES);
}

fn controls(surface: &str) -> Vec<&'static str> {
    let mut list = match surface {
        "calendar" => vec![
            "next",
            "previous",
            "nextDay",
            "previousDay",
            "nextWeek",
            "previousWeek",
            "nextMonth",
            "previousMonth",
        ],
        "notes" => vec![
            "next",
            "previous",
            "nextPage",
            "previousPage",
            "preview",
            "article",
            "transcript",
        ],
        "board" => vec!["next", "previous", "firstColumn", "lastColumn", "column"],
        "table" => vec!["left", "right"],
        "wellness" | "compass" | "drive" | "settings" => vec![],
        _ => return vec![],
    };
    list.extend(["top", "bottom", "scrollUp", "scrollDown"]);
    list
}
fn instructions(surface: &str) -> String {
    let mut prompt = include_str!("instructions.txt")
        .replace("{PAGES}", &PAGE.join(", "))
        .replace("{PERIODS}", &PERIOD.join(", "))
        .replace("{VIEWS}", &VIEW.join(", "));
    let actions = controls(surface);
    if !actions.is_empty() {
        prompt.push_str(&format!("Only when controlling the open {surface} surface use {{\"page\":\"{surface}\",\"control\":\"...\"}}. Allowed controls are {}. Do not mix with navigation fields.",actions.join(", ")));
        prompt.push_str(match surface{
            "board"=>" For column by name include the exact column name in subject. next/previous move one column.",
            "calendar"=>" next/previous step by one visible range. For an absolute date use normal calendar fields instead.",
            "notes"=>" next/previous read the adjacent article. transcript displays text only.",
            _=>""
        });
    }
    prompt
}
pub(super) fn words(text: &str) -> bool {
    !text.trim().is_empty() && text.chars().count() <= 240 && !text.contains(char::is_control)
}
pub(super) fn normalized(text: &str) -> String {
    text.nfkc()
        .collect::<String>()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}
fn grounded(turn: &str, key: &str) -> bool {
    let text = normalized(turn).to_lowercase();
    let b = text.as_bytes();
    let k = key.as_bytes();
    for (i, &byte) in b.iter().enumerate() {
        if byte != k[0] || i > 0 && k[0].is_ascii_alphanumeric() && b[i - 1].is_ascii_alphanumeric()
        {
            continue;
        }
        let (mut j, mut matched) = (i, 0);
        while j < b.len() && matched < k.len() {
            if b[j] == k[matched] {
                matched += 1;
            } else if b[j] != b' ' {
                break;
            }
            j += 1;
        }
        if matched == k.len()
            && (j == b.len()
                || !k[k.len() - 1].is_ascii_alphanumeric()
                || !b[j].is_ascii_alphanumeric())
        {
            return true;
        }
    }
    false
}
pub(super) fn project(page: &str) -> bool {
    matches!(
        page,
        "project"
            | "board"
            | "list"
            | "gantt"
            | "table"
            | "versions"
            | "projectSharing"
            | "projectBackground"
    )
}
pub(super) fn bookmark(page: &str, id: i64) -> bool {
    if !(0..=9_007_199_254_740_991).contains(&id) || !PAGE.contains(&page) || page == "unknown" {
        return false;
    }
    if project(page)
        || matches!(
            page,
            "task" | "note" | "principle" | "action" | "vision" | "memory" | "journal"
        )
    {
        id > 0
    } else {
        page == "compass" || id == 0
    }
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Turn {
    page: String,
    text: String,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Command {
    #[serde(rename = "$schema")]
    _schema: Option<String>,
    pub method: String,
    text: String,
    #[serde(default)]
    surface: String,
    #[serde(default)]
    profile_id: String,
    #[serde(default)]
    connection_id: String,
    #[serde(default)]
    #[serde(deserialize_with = "crate::object::array")]
    recent: Vec<Turn>,
}
impl Command {
    fn contains(&self, s: &str, current: bool) -> bool {
        if s.is_empty() {
            return true;
        }
        let key = normalized(s).to_lowercase().replace(' ', "");
        words(s)
            && !key.is_empty()
            && s.chars().count() <= 120
            && !key.contains(['/', '\\', '<', '>'])
            && (grounded(&self.text, &key)
                || !current && self.recent.iter().any(|t| grounded(&t.text, &key)))
    }
    fn valid(&self) -> bool {
        if !words(&self.text) {
            return false;
        }
        match self.method.as_str() {
            "local" => {
                self.surface.is_empty()
                    && self.recent.is_empty()
                    && self.connection_id.is_empty()
                    && self.profile_id.is_empty()
            }
            "assistant" => {
                self.profile_id.len() <= 80
                    && self.connection_id.len() <= 80
                    && (self.surface.is_empty() || SURFACES.contains(&self.surface.as_str()))
                    && self.recent.len() <= 4
                    && self.recent.iter().all(|t| {
                        words(&t.text) && t.page != "unknown" && PAGE.contains(&t.page.as_str())
                    })
            }
            _ => false,
        }
    }

    pub async fn run(
        self,
        app: &Application,
        actor: &Actor,
        version: Option<&str>,
    ) -> Result<Value> {
        if !self.valid() {
            return Err(INVALID);
        }
        let text = self.text.trim();
        if self.method == "local" {
            let path = local::path().ok_or(UNAVAILABLE)?;
            let raw = local::exchange(&path, b'I', text.as_bytes())
                .await
                .map_err(|_| UNAVAILABLE)?;
            return Ok(local_match(&raw));
        }
        let session = audio::session(app, actor);
        let (model, limit) = session
            .voice_assistant(&self.profile_id, &self.connection_id, version)
            .await
            .map_err(|_| UNAVAILABLE)?;
        let prompt = instructions(&self.surface);
        let mut content = json!({"now":text});
        if !self.surface.is_empty() {
            content["surface"] = json!(self.surface);
        }
        if !self.recent.is_empty() {
            content["recent"] = json!(self.recent);
        }
        let input = if self.surface.is_empty() && self.recent.is_empty() {
            text.to_owned()
        } else {
            content.to_string()
        };
        let raw = predict(&model, &prompt, input, limit).await?;
        Ok(self.parse(&raw).unwrap_or_else(unknown))
    }
    fn parse(&self, raw: &str) -> std::result::Result<Value, &'static str> {
        if raw.len() > 1024 {
            return Err("invalid");
        }
        let payload = raw.trim();
        let data = payload
            .strip_prefix("```json")
            .and_then(|v| v.strip_suffix("```"))
            .unwrap_or(payload);
        let mut item: Intent = serde_json::from_str(data).map_err(|_| "invalid")?;
        item.subject = item.subject.trim().to_owned();
        item.in_project = item.in_project.trim().to_owned();
        item.check(self)?;
        Ok(json!({"intent":item,"suggest_only":false}))
    }
}
async fn predict(
    model: &astering_conversations::TextModel,
    system: &str,
    source: String,
    limit: u64,
) -> Result<String> {
    #[cfg(test)]
    if model.model() == "synthetic" {
        assert!(
            system.contains("Return one small JSON object") && !source.contains("never-export")
        );
        return Ok(json!({"page":"note","subject":"会议"}).to_string());
    }
    let request = model.organize(system, source);
    let response = tokio::time::timeout(std::time::Duration::from_secs(limit), request)
        .await
        .map_err(|_| INTERRUPTED)?
        .map_err(|err| match err {
            astering_conversations::Error::Changed
            | astering_conversations::Error::Forbidden
            | astering_conversations::Error::NoAssistant
            | astering_conversations::Error::UnavailableChoice => UNAVAILABLE,
            _ => PROVIDER,
        })?;
    Ok(response.text)
}
fn unknown(reason: &str) -> Value {
    json!({"intent":{"page":"unknown"},"reason":reason,"suggest_only":false})
}
fn local_match(raw: &str) -> Value {
    let Ok(data) = serde_json::from_str::<Value>(raw) else {
        return unknown("uncertain");
    };
    let (Some(page), Some(score), Some(margin)) = (
        data["page"].as_str(),
        data["score"].as_f64(),
        data["margin"].as_f64(),
    ) else {
        return unknown("uncertain");
    };
    if !PAGE.contains(&page)
        || matches!(page, "unknown" | "driveProject" | "driveFile")
        || !(0.64..=1.001).contains(&score)
        || !(0.0..=2.).contains(&margin)
    {
        return unknown("uncertain");
    }
    let suggest = score < 0.76 || margin < 0.075;
    let mut result = json!({"intent":{"page":page},"suggest_only":suggest});
    if suggest
        && margin < 0.08
        && let Some(other) = data["alternative"].as_str()
        && other != page
        && other != "unknown"
        && PAGE.contains(&other)
    {
        result["alternative"] = json!(other);
    }
    result
}
fn empty<T: Default + PartialEq>(item: &T) -> bool {
    *item == T::default()
}
fn reference<'de, D: serde::Deserializer<'de>>(d: D) -> std::result::Result<Option<u8>, D::Error> {
    u8::deserialize(d).map(Some)
}
#[derive(Default, Serialize, Deserialize)]
#[serde(default, deny_unknown_fields)]
struct Intent {
    page: String,
    #[serde(skip_serializing_if = "empty")]
    subject: String,
    #[serde(skip_serializing_if = "empty")]
    in_project: String,
    #[serde(skip_serializing_if = "empty")]
    file_type: String,
    #[serde(skip_serializing_if = "empty")]
    current_project: bool,
    #[serde(skip_serializing_if = "empty")]
    control: String,
    #[serde(skip_serializing_if = "empty")]
    note_filter: String,
    #[serde(skip_serializing_if = "empty")]
    section: String,
    #[serde(skip_serializing_if = "empty")]
    column: String,
    #[serde(skip_serializing_if = "empty")]
    period: String,
    #[serde(skip_serializing_if = "empty")]
    view: String,
    #[serde(
        deserialize_with = "reference",
        skip_serializing_if = "Option::is_none"
    )]
    reference: Option<u8>,
}
impl Intent {
    fn check(&self, q: &Command) -> std::result::Result<(), &'static str> {
        let page = self.page.as_str();
        if !PAGE.contains(&page)
            || !self.view.is_empty() && (page != "calendar" || !VIEW.contains(&self.view.as_str()))
            || !self.period.is_empty()
                && (!matches!(page, "calendar" | "notes")
                    || !PERIOD.contains(&self.period.as_str()))
            || !self.file_type.is_empty()
                && (!drive_collection(page) || !FILE_TYPE.contains(&self.file_type.as_str()))
            || !self.note_filter.is_empty()
                && (page != "notes" || !NOTE_FILTER.contains(&self.note_filter.as_str()))
        {
            return Err("invalid");
        }
        if page == "unknown" {
            return Err("uncertain");
        }
        let lookup = page == "notes" && (!self.period.is_empty() || !self.note_filter.is_empty());
        if (!self.column.is_empty() || !self.section.is_empty())
            && (!self.control.is_empty() || self.reference.is_some())
        {
            return Err("context");
        }
        if !self.column.is_empty()
            && (page != "board" || self.subject.is_empty() || !q.contains(&self.column, true))
        {
            return Err("ungrounded");
        }
        if !self.section.is_empty()
            && ((!lookup && page != "note") || !SECTION.contains(&self.section.as_str()))
        {
            return Err("context");
        }
        let named = project(page)
            || lookup
            || matches!(
                page,
                "timeline"
                    | "lifecycle"
                    | "calendar"
                    | "task"
                    | "note"
                    | "compass"
                    | "principle"
                    | "action"
                    | "vision"
                    | "memory"
                    | "journal"
                    | "driveFile"
                    | "driveProject"
            );
        if !self.subject.is_empty() && !named
            || !q.contains(&self.subject, matches!(page, "driveFile" | "driveProject"))
            || !q.contains(&self.in_project, false)
        {
            return Err("ungrounded");
        }
        if page == "driveProject" {
            if self.subject.is_empty() != self.current_project
                || !self.in_project.is_empty()
                || self.reference.is_some()
            {
                return Err("scope");
            }
        } else if (!self.in_project.is_empty() || self.current_project)
            && (page != "task"
                || self.subject.is_empty()
                || self.reference.is_some()
                || self.current_project && !self.in_project.is_empty())
        {
            return Err("scope");
        }
        if !self.control.is_empty()
            && (page != q.surface
                || !controls(page).contains(&self.control.as_str())
                || self.reference.is_some()
                || !self.note_filter.is_empty()
                || !self.period.is_empty()
                || !self.view.is_empty()
                || !self.file_type.is_empty()
                || (self.control == "column") == self.subject.is_empty())
        {
            return Err("context");
        }
        if let Some(n) = self.reference {
            if !(1..=4).contains(&n) || !self.subject.is_empty() {
                return Err("context");
            }
            let prior = q.recent.get(n as usize - 1).ok_or("context")?.page.as_str();
            if !(matches!(page, "task" | "note") && page == prior
                || project(page) && project(prior))
            {
                return Err("context");
            }
        } else if matches!(page, "task" | "note" | "driveFile") && self.subject.is_empty() {
            return Err("ungrounded");
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn current_destinations_preserve_drive_scope() {
        let q: Command = serde_json::from_value(json!({
            "text":"Show Physics project audio and the file numbered 5",
            "method":"assistant",
            "surface":"drive",
            "recent":[{"page":"project","text":"Earlier project Biology"}]
        }))
        .unwrap();
        let parse = |v: Value| q.parse(&v.to_string());
        assert!(
            parse(json!({"page":"driveProject","subject":"Physics","file_type":"audio"})).is_ok()
        );
        assert!(parse(json!({"page":"driveTemporary","file_type":"audio"})).is_ok());
        assert!(parse(json!({"page":"drive","control":"scrollDown"})).is_ok());
        assert_eq!(
            parse(json!({"page":"drive","control":"next"})),
            Err("context")
        );
        assert_eq!(parse(json!({"page":"driveProject"})), Err("scope"));
        assert_eq!(
            parse(json!({"page":"driveProject","subject":"Biology"})),
            Err("ungrounded")
        );
        assert_eq!(
            parse(json!({"page":"driveFile","subject":"Unspoken title"})),
            Err("ungrounded")
        );
        assert_eq!(
            parse(json!({"page":"driveFile","subject":"5","file_type":"audio"})),
            Err("invalid")
        );
        assert_eq!(
            parse(json!({"page":"wellnessSleep","file_type":"audio"})),
            Err("invalid")
        );
    }

    #[test]
    fn small_schema_and_grounded_destinations() {
        let q:Command=serde_json::from_value(json!({"text":"打开 Physics 看板的验收列","surface":"board","method":"assistant","recent":[{"text":"Lab 123 Hand Out","page":"note"}]})).unwrap();
        for malformed in [
            r#"{"page":"board","page":"drive"}"#,
            r#"{"Page":"board"}"#,
            r#"{"page":"board","url":"https://example.test"}"#,
            r#"{"page":"board","reference":null}"#,
            r#"{"page":"note","reference":1} []"#,
        ] {
            assert_eq!(q.parse(malformed), Err("invalid"));
        }
        let parse = |v: Value| q.parse(&v.to_string());
        assert!(parse(json!({"page":"board","subject":"Physics","column":"验收"})).is_ok());
        assert!(parse(json!({"page":"note","subject":"Handout"})).is_ok());
        assert!(parse(json!({"page":"note","reference":1})).is_ok());
        assert_eq!(
            parse(json!({"page":"note","subject":"Lab 12"})),
            Err("ungrounded")
        );
        assert_eq!(parse(json!({"page":"column"})), Err("invalid"));
        assert_eq!(
            parse(json!({"page":"board","column":"秘密","subject":"Physics"})),
            Err("ungrounded")
        );
        assert_eq!(parse(json!({"page":"board","reference":1})), Err("context"));
        assert_eq!(
            parse(json!({"page":"board","control":"transcript"})),
            Err("context")
        );
        assert_eq!(
            parse(
                json!({"page":"task","subject":"Physics","in_project":"Lab 123","current_project":true})
            ),
            Err("scope")
        );
    }
    #[test]
    fn choose_local() {
        for (page, score, margin, suggest) in [
            ("home", 0.76, 0.12, false),
            ("home", 0.75, 0.2, true),
            ("home", 0.9, 0.03, true),
            ("unknown", 0.59, 0.1, false),
        ] {
            let result = local_match(
                &json!({"page":"home","score":score,"margin":margin,"alternative":"notes"})
                    .to_string(),
            );
            assert_eq!(result["intent"]["page"], page);
            assert_eq!(result["suggest_only"], suggest);
        }
    }
}
