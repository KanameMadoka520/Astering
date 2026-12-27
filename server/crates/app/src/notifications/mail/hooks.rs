use super::*;
use std::collections::BTreeMap;

pub(super) async fn capture(
    db: &mut PgConnection,
    uid: i64,
    ids: &[i64],
    at: NaiveDateTime,
) -> Result<()> {
    sqlx::query(include_str!("hooks.sql"))
        .bind(uid)
        .bind(ids)
        .bind(at)
        .execute(db)
        .await?;
    Ok(())
}

// The aggregate's leading project alone cannot authorize an event with
// tasks from several projects. On retry, reject the whole original payload
// if even one task moved, became inaccessible, or is no longer overdue.
pub(crate) async fn permitted(
    db: &mut PgConnection,
    owner: i64,
    personal: bool,
    access: &Access,
    body: &str,
) -> Result<bool> {
    let Ok(payload) = serde_json::from_str::<Value>(body) else {
        return Ok(false);
    };
    let data = &payload["data"];
    let Some(uid) = data["user"]["id"].as_i64().filter(|n| *n > 0) else {
        return Ok(false);
    };
    if personal && uid != owner {
        return Ok(false);
    }
    let Some(target) = rules::Target::current(db, uid).await? else {
        return Ok(false);
    };
    if payload["event_name"] == "task.reminder.fired" {
        let Some(pid) = data["project"]["id"].as_i64() else {
            return Ok(false);
        };
        // The Webhook preference is independent of the SMTP opt-in.
        let target = rules::Target {
            reminders: true,
            ..target
        };
        let event = Event {
            project_id: pid,
            id: 0,
            name: "task.reminder".to_owned(),
            created: Utc::now().naive_utc(),
            read_at: None,
            notification: json!({"task":data["task"],"reminder_key":format!("reminder:{}",data["reminder"]["id"].as_str().unwrap_or_default())}),
        };
        return rules::allowed(db, &target, pid, &event).await;
    }
    let Some(at) = payload["time"]
        .as_str()
        .and_then(|v| DateTime::parse_from_rfc3339(v).ok())
    else {
        return Ok(false);
    };
    let items = match payload["event_name"].as_str() {
        Some("task.overdue") => std::slice::from_ref(&data["task"]),
        Some("tasks.overdue") if personal => {
            let Some(items) = data["tasks"].as_array() else {
                return Ok(false);
            };
            items.as_slice()
        }
        _ => return Ok(false),
    };
    if items.is_empty() || items.len() > 10_000 {
        return Ok(false);
    }
    let mut expected = BTreeMap::new();
    for item in items {
        let (Some(tid), Some(pid)) = (item["id"].as_i64(), item["project_id"].as_i64()) else {
            return Ok(false);
        };
        if access.permission(ProjectId(pid)).is_err() || expected.insert(tid, pid).is_some() {
            return Ok(false);
        }
    }
    let ids = expected.keys().copied().collect::<Vec<_>>();
    let current = rules::overdue(db, &target, at.naive_utc(), Some(&ids)).await?;
    Ok(current.len() == expected.len()
        && current
            .iter()
            .all(|r| expected.get(&r.id) == Some(&r.project_id)))
}
