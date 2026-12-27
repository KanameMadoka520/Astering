use super::*;
use std::time::Duration;

#[derive(Clone, Debug, PartialEq, Eq)]
pub(super) enum Report {
    Accepted,
    Failure(String, bool),
}

pub(super) fn reminder(name: &str, data: &Value) -> bool {
    name == "task.reminder" || (name == "ai.automation" && data["kind"] == "reminder")
}
pub(super) fn message(base: &str, settings: &Settings, event: Option<(&str, &Value)>) -> Value {
    let chinese = settings.language == "zh-CN";
    let root = base.trim_end_matches('/');
    let mut link = format!("{root}/");
    let mut extra = String::new();
    let (cn, en) = match event {
        None => (
            "Bark 测试通知，你的个人推送已经接通。",
            "Bark test notification. Your personal push connection is working.",
        ),
        Some(("ai.automation", data)) => {
            if let Some(id) = data["automation_id"]
                .as_str()
                .and_then(|v| uuid::Uuid::parse_str(v).ok())
            {
                link = format!("{root}/automations/{id}")
            }
            let pure = data["kind"] == "reminder";
            if settings.preview {
                extra.push_str(data["title"].as_str().unwrap_or_default());
                if pure && let Some(s) = data["message"].as_str().filter(|s| !s.is_empty()) {
                    if !extra.is_empty() {
                        extra.push('\n')
                    }
                    extra.push_str(s);
                }
            }
            if pure {
                (
                    "提醒时间到了，请打开 Astering 查看。",
                    "A reminder is due. Open Astering to view it.",
                )
            } else {
                (
                    "自动化有新结果，请打开 Astering 查看。",
                    "An automation has an update. Open Astering to view it.",
                )
            }
        }
        Some((kind, data)) => {
            if kind == "task.deleted" {
                // A legitimate deletion can retain the title. The original task
                // no longer has a readable detail page.
                if let Some(pid) = data["project"]["id"]
                    .as_i64()
                    .or_else(|| data["task"]["project_id"].as_i64())
                    .filter(|id| *id > 0)
                {
                    link = format!("{root}/projects/{pid}");
                }
            } else if let Some(id) = data["task"]["id"].as_i64().filter(|n| *n > 0) {
                link = format!("{root}/tasks/{id}")
            }
            if settings.preview {
                extra.push_str(data["task"]["title"].as_str().unwrap_or_default())
            }
            if kind == "task.reminder" {
                (
                    "任务提醒时间到了，请打开 Astering 查看。",
                    "A task reminder is due. Open Astering to view it.",
                )
            } else {
                (
                    "你有一条新通知，请打开 Astering 查看。",
                    "You have a new notification. Open Astering to view it.",
                )
            }
        }
    };
    let mut body = String::from(if chinese { cn } else { en });
    if !extra.is_empty() {
        body.push('\n');
        body.extend(extra.chars().take(240))
    }
    json!({"title":"Astering","body":body,"url":link,"group":"Astering","level":settings.level})
}

fn failure(code: i32, prefix: &str) -> Report {
    Report::Failure(format!("{prefix}_{code}"), code == 429 || code >= 500)
}
pub(super) fn decode(status: u16, bytes: &[u8]) -> Report {
    if status != 200 {
        return failure(status.into(), "HTTP");
    }
    if bytes.len() <= 65536
        && let Ok(body) = serde_json::from_slice::<Value>(bytes)
        && let Some(n) = body["code"].as_i64().and_then(|v| i32::try_from(v).ok())
    {
        if n == 200 {
            return Report::Accepted;
        }
        return failure(n, "BARK");
    }
    Report::Failure("INVALID_RESPONSE".into(), true)
}

pub(super) async fn send(settings: &Settings, mut body: Value) -> Report {
    let Ok(url) = settings.endpoint() else {
        return Report::Failure("INVALID_URL".into(), false);
    };
    let call = async {
        let request = astering_agent_runtime::checked_post(url).await.ok()?;
        body["device_key"] = settings.device_key.clone().into();
        let mut response = request
            .header("content-type", "application/json")
            .body(serde_json::to_vec(&body).ok()?)
            .send()
            .await
            .ok()?;
        let status = response.status().as_u16();
        let mut bytes = Vec::new();
        if status == 200 {
            while let Some(part) = response.chunk().await.ok()? {
                if bytes.len() + part.len() > 65536 {
                    return Some(decode(200, &[]));
                }
                bytes.extend_from_slice(&part);
            }
        }
        Some(decode(status, &bytes))
    };
    tokio::time::timeout(Duration::from_secs(10), call)
        .await
        .ok()
        .flatten()
        .unwrap_or_else(|| Report::Failure("NETWORK_ERROR".into(), true))
}
