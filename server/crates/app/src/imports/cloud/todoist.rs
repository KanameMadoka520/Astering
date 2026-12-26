//! Todoist API v1. Official sync, completed-by-date and archive endpoint
//! references: https://developer.todoist.com/api/v1/ . The .81 completion
//! response is supported separately for deployments that lack date windows.
use super::{Client, Problem, Result, sources::*};
use axum::http::StatusCode;
use chrono::{DateTime, Duration, SecondsFormat, Utc};
use serde::{Deserialize, de::DeserializeOwned};
use std::collections::{HashMap, HashSet};
mod convert;
mod data;
#[cfg(test)]
mod tests;
use data::*;

const LIMIT: usize = 100_000;
const INVALID: Problem =
    Problem::Request(StatusCode::BAD_REQUEST, 14010, "Invalid Todoist response.");
const LARGE: Problem = Problem::Request(
    StatusCode::BAD_REQUEST,
    14018,
    "The Todoist import exceeds the item limit.",
);

// The real adapter supplies only fixed-origin, scoped authenticated requests.
// Tests implement this same interface without opening any socket.
trait Api {
    fn get<T: DeserializeOwned + Send>(
        &mut self,
        path: &str,
        query: &[(&str, &str)],
    ) -> impl Future<Output = Result<T>> + Send;
    fn initial(&mut self, form: &[(&str, &str)]) -> impl Future<Output = Result<Cloud>> + Send;
    fn attachment(&mut self, url: &str) -> impl Future<Output = Result<Vec<u8>>> + Send;
}
impl Api for Client {
    async fn get<T: DeserializeOwned + Send>(
        &mut self,
        path: &str,
        query: &[(&str, &str)],
    ) -> Result<T> {
        Client::get(self, path, query).await
    }
    async fn initial(&mut self, form: &[(&str, &str)]) -> Result<Cloud> {
        self.post_form("sync", form).await
    }
    async fn attachment(&mut self, url: &str) -> Result<Vec<u8>> {
        self.public_attachment(url).await
    }
}
pub(super) async fn load(client: &mut Client) -> Result<Vec<Project>> {
    collect(client, Utc::now()).await
}

fn segment(id: &str) -> Result<&str> {
    if id.is_empty()
        || id.len() > 128
        || !id
            .bytes()
            .all(|ch| ch.is_ascii_alphanumeric() || matches!(ch, b'-' | b'_'))
    {
        return Err(INVALID);
    }
    Ok(id)
}
#[derive(Default)]
struct Budget(usize);
impl Budget {
    fn charge(&mut self, n: usize) -> Result<()> {
        self.0 = self.0.saturating_add(n);
        if self.0 > LIMIT {
            return Err(LARGE);
        }
        Ok(())
    }
}
impl Cloud {
    fn count(&self) -> usize {
        self.projects.len()
            + self.items.len()
            + self.labels.len()
            + self.notes.len()
            + self.project_notes.len()
            + self.reminders.len()
            + self.sections.len()
    }
    fn merge(&mut self, more: Self) {
        self.items.extend(more.items);
        self.labels.extend(more.labels);
        self.notes.extend(more.notes);
        self.project_notes.extend(more.project_notes);
        self.reminders.extend(more.reminders);
        self.sections.extend(more.sections);
    }
}
#[derive(Default)]
struct Cursor {
    next: Option<String>,
    seen: HashSet<String>,
}
impl Cursor {
    fn query(&self) -> Vec<(&str, &str)> {
        let mut query = vec![("limit", "200")];
        if let Some(value) = &self.next {
            query.push(("cursor", value));
        }
        query
    }
    fn step(&mut self, next: Option<String>) -> Result<bool> {
        let Some(next) = next.filter(|v| !v.is_empty()) else {
            return Ok(false);
        };
        if next.len() > 4096 || self.seen.len() >= 2000 || !self.seen.insert(next.clone()) {
            return Err(INVALID);
        }
        self.next = Some(next);
        Ok(true)
    }
}
async fn collect(api: &mut (impl Api + Send), until: DateTime<Utc>) -> Result<Vec<Project>> {
    let mut budget = Budget::default();
    let mut data = api
        .initial(&[("sync_token", "*"), ("resource_types", r#"["all"]"#)])
        .await?;
    budget.charge(data.count())?;
    let mut cursor = Cursor::default();
    let mut known = data
        .projects
        .iter()
        .map(|p| p.id.clone())
        .collect::<HashSet<_>>();
    loop {
        let page: Archive = api.get("projects/archived", &cursor.query()).await?;
        budget.charge(page.results.len())?;
        for mut p in page.results {
            if p.is_deleted || !known.insert(p.id.clone()) {
                continue;
            }
            p.is_archived = true;
            let path = format!("projects/{}/full", segment(&p.id)?);
            let archived: Cloud = api.get(&path, &[]).await?;
            budget.charge(archived.count())?;
            data.projects.push(p);
            data.merge(archived);
        }
        if !cursor.step(page.next_cursor)? {
            break;
        }
    }
    let start = data.user.as_ref().and_then(|u| u.joined_at);
    let history = if let Some(since) = start {
        match by_date(api, &mut budget, since, until).await {
            Err(Problem::Request(StatusCode::NOT_FOUND, ..)) => legacy(api, &mut budget).await?,
            result => result?,
        }
    } else {
        match legacy(api, &mut budget).await {
            Err(Problem::Request(StatusCode::NOT_FOUND, ..)) => {
                let since = "2007-01-01T00:00:00Z".parse().map_err(|_| INVALID)?;
                by_date(api, &mut budget, since, until).await?
            }
            result => result?,
        }
    };
    // A recurring item may also have an old completion event. Preserve its
    // current active state; never close or duplicate the current task.
    let active = data
        .items
        .iter()
        .map(|i| i.id.as_str())
        .collect::<HashSet<_>>();
    let mut completed = history
        .into_values()
        .filter(|t| !active.contains(t.id.as_str()))
        .collect::<Vec<_>>();
    completed.sort_by(|a, b| {
        a.completed_at
            .cmp(&b.completed_at)
            .then_with(|| a.id.cmp(&b.id))
    });
    data.items.extend(completed);
    convert::projects(api, data).await
}

async fn by_date(
    api: &mut (impl Api + Send),
    budget: &mut Budget,
    mut since: DateTime<Utc>,
    until: DateTime<Utc>,
) -> Result<HashMap<String, Item>> {
    let mut latest = HashMap::<String, Item>::new();
    if since > until || until - since > Duration::days(366 * 40) {
        return Err(INVALID);
    }
    // Half-open UTC intervals. 89 days fits even the shortest three-month window.
    while since < until {
        let end = until.min(since + Duration::days(89));
        let a = since.to_rfc3339_opts(SecondsFormat::AutoSi, true);
        let b = end.to_rfc3339_opts(SecondsFormat::AutoSi, true);
        let mut cursor = Cursor::default();
        loop {
            let mut query = cursor.query();
            query.extend([("since", a.as_str()), ("until", b.as_str())]);
            let page: History = api
                .get("tasks/completed/by_completion_date", &query)
                .await?;
            budget.charge(page.items.len())?;
            for mut item in page.items {
                if item.is_deleted {
                    continue;
                }
                let Some(at) = item.completed_at else {
                    return Err(INVALID);
                };
                item.checked = true;
                if latest
                    .get(&item.id)
                    .is_none_or(|old| old.completed_at < Some(at))
                {
                    latest.insert(item.id.clone(), item);
                }
            }
            if !cursor.step(page.next_cursor)? {
                break;
            }
        }
        since = end;
    }
    Ok(latest)
}

async fn legacy(api: &mut (impl Api + Send), budget: &mut Budget) -> Result<HashMap<String, Item>> {
    let mut latest = HashMap::<String, DateTime<Utc>>::new();
    let mut cursor = Cursor::default();
    loop {
        let page: OldHistory = api.get("tasks/completed", &cursor.query()).await?;
        budget.charge(page.items.len() + page.projects.len())?;
        for event in page.items {
            if page
                .projects
                .get(&event.project_id)
                .is_some_and(|p| p.is_deleted)
            {
                continue;
            }
            let at = event.completed_at.ok_or(INVALID)?;
            latest
                .entry(event.task_id)
                .and_modify(|t| *t = at.max(*t))
                .or_insert(at);
        }
        if !cursor.step(page.next_cursor)? {
            break;
        }
    }
    let mut tasks = HashMap::new();
    for (id, at) in latest {
        let path = format!("tasks/{}", segment(&id)?);
        let mut item: Item = match api.get(&path, &[]).await {
            Err(Problem::Request(StatusCode::NOT_FOUND, ..)) => continue,
            result => result?,
        };
        if item.id != id {
            return Err(INVALID);
        }
        if item.is_deleted {
            continue;
        }
        item.checked = true;
        item.completed_at = Some(at);
        tasks.insert(id, item);
    }
    Ok(tasks)
}
