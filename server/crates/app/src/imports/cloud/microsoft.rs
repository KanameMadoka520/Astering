//! Microsoft Graph /me/todo: delegated read access. Pagination URLs from
//! Graph are accepted only for the original resource and the original host.
use super::{Client, LIMIT, Problem, Result, UPSTREAM, sources::*};
use astering_agent_runtime::checked_get;
use axum::http::StatusCode;
use chrono::{DateTime, NaiveDateTime, TimeZone, Utc};
use chrono_tz::Tz;
use serde::Deserialize;
use serde_json::Value;
use std::collections::HashSet;
use url::Url;

#[derive(Deserialize)]
struct Page {
    value: Vec<Value>,
    #[serde(rename = "@odata.nextLink")]
    next: Option<String>,
}
fn text<'a>(v: &'a Value, k: &str) -> &'a str {
    v[k].as_str().unwrap_or_default()
}
fn timestamp(v: &Value) -> Result<Option<DateTime<Utc>>> {
    if v.is_null() {
        return Ok(None);
    }
    let raw = text(v, "dateTime");
    if let Ok(d) = raw.parse::<DateTime<Utc>>() {
        return Ok(Some(d));
    }
    let dt = NaiveDateTime::parse_from_str(raw, "%Y-%m-%dT%H:%M:%S%.f").map_err(|_| UPSTREAM)?;
    let zone = match text(v, "timeZone") {
        "UTC" | "Etc/UTC" | "GMT" | "" => chrono_tz::UTC,
        "China Standard Time" => chrono_tz::Asia::Shanghai,
        "Taipei Standard Time" => chrono_tz::Asia::Taipei,
        "Tokyo Standard Time" => chrono_tz::Asia::Tokyo,
        "Pacific Standard Time" => chrono_tz::America::Los_Angeles,
        "Eastern Standard Time" => chrono_tz::America::New_York,
        "Central Standard Time" => chrono_tz::America::Chicago,
        "Mountain Standard Time" => chrono_tz::America::Denver,
        "GMT Standard Time" => chrono_tz::Europe::London,
        "W. Europe Standard Time" => chrono_tz::Europe::Berlin,
        s => s.parse::<Tz>().map_err(|_| {
            Problem::Request(
                StatusCode::BAD_REQUEST,
                14010,
                "Unrecognized Microsoft time zone.",
            )
        })?,
    };
    Ok(Some(
        zone.from_local_datetime(&dt)
            .earliest()
            .ok_or(UPSTREAM)?
            .to_utc(),
    ))
}
fn to_task(v: &Value, id: i64) -> Result<Task> {
    let body = &v["body"];
    let content = text(body, "content");
    let pattern = &v["recurrence"]["pattern"];
    let days: i64 = match text(pattern, "type") {
        "daily" => 1,
        "weekly" => 7,
        "absoluteMonthly" | "relativeMonthly" | "monthly" => 30,
        "absoluteYearly" | "relativeYearly" | "yearly" => 365,
        _ => 0,
    };
    let interval = pattern["interval"].as_i64().unwrap_or(1).max(1);
    let labels = v["categories"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
        .map(|name| Label {
            title: name.into(),
            ..Default::default()
        })
        .collect();
    Ok(Task {
        id,
        title: text(v, "title").into(),
        description: if text(body, "contentType").eq_ignore_ascii_case("html") {
            content.into()
        } else {
            escape(content).replace('\n', "<br>")
        },
        done: text(v, "status") == "completed",
        created: text(v, "createdDateTime").parse().ok(),
        done_at: timestamp(&v["completedDateTime"])?,
        due: timestamp(&v["dueDateTime"])?,
        start: timestamp(&v["startDateTime"])?,
        reminder_at: if v["isReminderOn"].as_bool() != Some(false) {
            timestamp(&v["reminderDateTime"])?
        } else {
            None
        },
        priority: match text(v, "importance") {
            "low" => 1,
            "normal" => 2,
            "high" => 3,
            _ => 0,
        },
        repeat_after: (86400 * days).checked_mul(interval).ok_or(UPSTREAM)?,
        labels,
        ..Default::default()
    })
}
fn next(base: &Url, page: &str) -> Result<Url> {
    let u = Url::parse(page).map_err(|_| UPSTREAM)?;
    if u.origin() != base.origin()
        || u.path() != base.path()
        || !u.username().is_empty()
        || u.password().is_some()
        || u.fragment().is_some()
        || page.len() > 16 * 1024
    {
        return Err(UPSTREAM);
    }
    Ok(u)
}
async fn each(
    client: &mut Client,
    path: &str,
    remaining: &mut usize,
    mut f: impl FnMut(Value) -> Result<()>,
) -> Result<()> {
    let base = client.endpoint(path)?;
    let mut url = base.clone();
    let mut visited = HashSet::new();
    loop {
        if !visited.insert(url.clone()) || visited.len() > 2000 {
            return Err(LIMIT);
        }
        let req = checked_get(url)
            .await
            .map_err(|_| UPSTREAM)?
            .header("Prefer", "outlook.timezone=\"UTC\"");
        let page: Page = client.json(req).await?;
        *remaining = remaining.checked_sub(page.value.len()).ok_or(LIMIT)?;
        for item in page.value {
            if item.get("@removed").is_none() {
                f(item)?;
            }
        }
        let Some(page) = page.next else { return Ok(()) };
        url = next(&base, &page)?;
    }
}
pub(super) async fn load(client: &mut Client) -> Result<Vec<Project>> {
    let mut left = 100000;
    let mut lists = vec![];
    each(client, "lists", &mut left, |list| {
        let id = text(&list, "id");
        if id.is_empty() || id.contains('/') {
            return Err(UPSTREAM);
        }
        lists.push((id.to_owned(), text(&list, "displayName").to_owned()));
        Ok(())
    })
    .await?;
    let mut projects = vec![Project {
        id: 1,
        title: "Migrated from Microsoft Todo".into(),
        ..Default::default()
    }];
    for (key, title) in lists {
        let mut project = Project {
            id: projects.len() as i64 + 1,
            parent: Some(1),
            title,
            ..Default::default()
        };
        let mut seen = HashSet::new();
        each(client, &format!("lists/{key}/tasks"), &mut left, |item| {
            let id = text(&item, "id");
            if id.is_empty() {
                return Err(UPSTREAM);
            }
            if seen.insert(id.to_owned()) {
                project
                    .tasks
                    .push(to_task(&item, project.tasks.len() as i64 + 1)?);
            }
            Ok(())
        })
        .await?;
        projects.push(project);
    }
    Ok(projects)
}
#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    #[test]
    fn dates_and_recurrence() {
        let t=to_task(&json!({"title":"notes","status":"completed","dueDateTime":{"dateTime":"2026-03-02T18:17:00.0000000","timeZone":"China Standard Time"},"recurrence":{"pattern":{"type":"weekly","interval":2}},"importance":"high","body":{"contentType":"text","content":"<tag>\nnotes"}}),1).unwrap();
        assert!(t.done);
        assert_eq!(t.due.unwrap().to_rfc3339(), "2026-03-02T10:17:00+00:00");
        assert_eq!(t.repeat_after, 1209600);
        assert_eq!(t.priority, 3);
        assert!(!t.description.contains("<tag>"));
    }
    #[test]
    fn delegated_page_bound_to_exact_graph_resource() {
        let base = "https://graph.microsoft.com/v1.0/me/todo/lists";
        let url = base.parse().unwrap();
        assert!(next(&url, &format!("{base}?$skiptoken=abc")).is_ok());
        assert!(next(&url, &format!("{base}/items")).is_err());
        assert!(next(&url, "https://another.test/v1.0/me/todo/lists").is_err());
    }
}
