//! .81 stores whole domain objects, including historical contact details and
//! text which may have since been edited or removed. Project the fields used
//! by notification clients without modifying the persisted event.
use super::{Event, PgConnection, Result, Value, json};
use std::collections::{BTreeMap, BTreeSet};

#[derive(Default)]
struct Current {
    users: BTreeMap<i64, Value>,
    tasks: BTreeMap<i64, (i64, bool)>,
    teams: BTreeMap<i64, String>,
}

fn actors(name: &str) -> &'static [&'static str] {
    match name {
        "task.assigned" => &["doer", "assignee"],
        "team.member.added" => &["doer", "member"],
        "task.comment" | "task.deleted" | "task.created" | "task.mentioned" | "project.created" => {
            &["doer"]
        }
        _ => &[],
    }
}

fn id(value: &Value) -> Option<i64> {
    value["id"].as_i64().filter(|id| *id > 0)
}

/// One lookup per resource type for the whole page. The caller has already
/// checked the recipient and current access to the event's project.
pub(super) async fn prepare(db: &mut PgConnection, uid: i64, batch: &mut [Event]) -> Result<()> {
    let mut users = BTreeSet::new();
    let mut tasks = BTreeSet::new();
    let mut teams = BTreeSet::new();
    for row in batch.iter() {
        for &field in actors(&row.name) {
            users.extend(id(&row.notification[field]));
        }
        if row.name.starts_with("task.") {
            tasks.extend(id(&row.notification["task"]));
        } else if row.name == "team.member.added" {
            teams.extend(id(&row.notification["team"]));
        }
    }
    let mut current = Current::default();
    if !users.is_empty() {
        for (id, username, name) in sqlx::query_as::<_, (i64, String, String)>(
            "SELECT id,username,coalesce(name,'') FROM users WHERE id=ANY($1) AND status=0",
        )
        .bind(Vec::from_iter(users))
        .fetch_all(&mut *db)
        .await?
        {
            current
                .users
                .insert(id, json!({"id":id,"username":username,"name":name}));
        }
    }
    if !tasks.is_empty() {
        for (id, pid, deleted) in sqlx::query_as::<_, (i64, i64, bool)>(
            "SELECT id,project_id,deleted_at IS NOT NULL FROM tasks WHERE id=ANY($1)",
        )
        .bind(Vec::from_iter(tasks))
        .fetch_all(&mut *db)
        .await?
        {
            current.tasks.insert(id, (pid, deleted));
        }
    }
    if !teams.is_empty() {
        current.teams = sqlx::query_as::<_, (i64, String)>(
            "SELECT t.id,t.name FROM teams t JOIN team_members m ON m.team_id=t.id
             WHERE t.id=ANY($1) AND m.user_id=$2",
        )
        .bind(Vec::from_iter(teams))
        .bind(uid)
        .fetch_all(&mut *db)
        .await?
        .into_iter()
        .collect();
    }
    for row in batch {
        row.notification = current.project(row);
    }
    Ok(())
}

fn fields(source: &Value, keys: &[&str]) -> Value {
    let mut out = json!({});
    for &key in keys {
        let v = &source[key];
        let valid = match key {
            "id" | "project_id" | "task_id" | "index" => v.as_i64().is_some_and(|n| n > 0),
            "mentioned" | "is_new" => v.is_boolean(),
            _ => v.is_string(),
        };
        if valid {
            out[key] = v.clone();
        }
    }
    out
}

impl Current {
    fn project(&self, row: &Event) -> Value {
        let data = &row.notification;
        let name = row.name.as_str();
        let pid = row.project_id;
        let mut out = json!({});
        match name {
            "task.created" | "task.mentioned" | "task.comment" | "task.assigned"
            | "task.reminder" | "task.deleted" => {
                let task = &data["task"];
                let Some(&(parent, deleted)) = id(task).and_then(|id| self.tasks.get(&id)) else {
                    return out;
                };
                if pid <= 0
                    || parent != pid
                    || (deleted && name != "task.deleted")
                    || task["project_id"]
                        .as_i64()
                        .is_some_and(|id| id > 0 && id != pid)
                {
                    return out;
                }
                out = match name {
                    "task.reminder" => fields(data, &["reminder_key", "reminder_trigger_at"]),
                    "task.mentioned" => fields(data, &["is_new"]),
                    "task.comment" => {
                        let mut result = fields(data, &["mentioned"]);
                        result["comment"] = fields(&data["comment"], &["id", "task_id"]);
                        result
                    }
                    _ => out,
                };
                out["task"] = fields(task, &["id", "project_id", "title", "identifier", "index"]);
                if id(&data["project"]) == Some(pid) {
                    out["project"] = fields(&data["project"], &["id", "title", "identifier"]);
                }
            }
            "project.created" if pid > 0 && id(&data["project"]) == Some(pid) => {
                out["project"] = fields(&data["project"], &["id", "title", "identifier"]);
            }
            "team.member.added" => {
                let Some(team) = id(&data["team"]) else {
                    return out;
                };
                let Some(name) = self.teams.get(&team) else {
                    return out;
                };
                out["team"] = json!({"id":team,"name":name});
            }
            "api_token.expiring.week" | "api_token.expiring.day" => {
                out["api_token"] = fields(&data["api_token"], &["id", "title", "expires_at"]);
            }
            "ai.automation" => {
                out = fields(data, &["automation_id", "title", "kind", "status"]);
                if data["kind"] == "reminder" && data["message"].is_string() {
                    out["message"] = data["message"].clone();
                }
            }
            _ => return out,
        }
        for &key in actors(name) {
            if let Some(user) = id(&data[key]).and_then(|id| self.users.get(&id)) {
                out[key] = user.clone();
            }
        }
        out
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::notifications::Change;
    use chrono::Utc;

    fn event(name: &str, notification: Value) -> Event {
        Event {
            id: 1,
            project_id: 7,
            name: name.into(),
            notification,
            read_at: None,
            created: Utc::now().naive_utc(),
        }
    }

    #[test]
    fn current_actors_and_minimal_resource_fields() {
        let mut current = Current::default();
        current
            .users
            .insert(4, json!({"id":4,"username":"current"}));
        current.tasks.insert(9, (7, false));
        let mut row = event(
            "task.comment",
            json!({
                "task":{"id":9,"title":"Title","description":"old","attachments":[{"id":2}]},
                "doer":{"id":4,"username":"old","email":"old"},
                "project":{"id":7,"title":"Project","owner":{"email":"old"}},
                "comment":{"id":3,"task_id":9,"comment":"old"},
                "mentioned":true,"secret":"old"
            }),
        );
        assert_eq!(
            current.project(&row),
            json!({
                "task":{"id":9,"title":"Title"},"doer":{"id":4,"username":"current"},
                "project":{"id":7,"title":"Project"},"comment":{"id":3,"task_id":9},"mentioned":true
            })
        );
        current.users.clear();
        assert!(current.project(&row).get("doer").is_none());
        current.tasks.insert(9, (8, false));
        assert_eq!(current.project(&row), json!({}));
        current.tasks.insert(9, (7, true));
        assert_eq!(current.project(&row), json!({}));
        row.name = "task.deleted".into();
        let data = current.project(&row);
        assert_eq!(data["task"]["title"], "Title");
        assert!(!data.to_string().contains("old"));
        current.tasks.clear();
        assert_eq!(current.project(&row), json!({}));
    }

    #[test]
    fn malformed_payloads_and_credentials_do_not_pass_through() {
        let current = Current::default();
        for (name, body) in [
            (
                "project.created",
                json!({"project":{"id":8,"title":"private"}}),
            ),
            (
                "team.member.added",
                json!({"team":{"id":4,"name":"private"}}),
            ),
            ("extension", json!({"other":"private"})),
            ("task.created", json!([{"id":4}])),
        ] {
            assert_eq!(current.project(&event(name, body)), json!({}));
        }
        let row = event(
            "api_token.expiring.day",
            json!({"api_token":{
                "id":4,"title":"Key","token":"private","permissions":{"unexpected":"private"},
                "expires_at":{"nested":"private"}
            }}),
        );
        assert_eq!(
            current.project(&row),
            json!({"api_token":{"id":4,"title":"Key"}})
        );
        let mut automation = event("ai.automation", json!({"kind":"agent","message":"text"}));
        assert!(current.project(&automation).get("message").is_none());
        automation.notification["kind"] = "reminder".into();
        assert_eq!(current.project(&automation)["message"], "text");
    }

    #[test]
    fn only_read_flag_is_mutable() {
        for data in [json!({"read":null}), json!({}), json!({"read":false})] {
            assert!(
                !serde_json::from_value::<Change>(data)
                    .unwrap()
                    .read
                    .unwrap_or_default()
            );
        }
        let data = json!({"name":"task.created","created":"2025-01-01T00:00:00Z",
            "$schema":"x","id":9,"read":true,"notification":[1,2],"read_at":null});
        assert_eq!(
            serde_json::from_value::<Change>(data).unwrap().read,
            Some(true)
        );
        for data in [
            json!({"read":"false"}),
            json!({"notifiable_id":1}),
            json!({"id":"1"}),
            json!({"read_at":"bad"}),
        ] {
            assert!(serde_json::from_value::<Change>(data).is_err());
        }
    }
}
