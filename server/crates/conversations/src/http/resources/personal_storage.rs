//! .81 personal storage view. Never project messages, raw state or paths.
use super::*;
use crate::{
    Directory,
    storage::inventory::{Entry, Scan},
};
use axum::extract::Query;
use serde::Serialize;

#[derive(Default, Deserialize)]
#[serde(default)]
pub(super) struct Params {
    #[serde(deserialize_with = "astering_partial::query::optional")]
    page: Option<usize>,
    #[serde(deserialize_with = "astering_partial::query::optional")]
    per_page: Option<usize>,
    q: String,
    #[serde(deserialize_with = "astering_partial::query::optional")]
    scope: Option<String>,
    #[serde(deserialize_with = "astering_partial::query::optional")]
    running: Option<String>,
    #[serde(deserialize_with = "astering_partial::query::optional")]
    sort_by: Option<String>,
    #[serde(deserialize_with = "astering_partial::query::optional")]
    order_by: Option<String>,
}

#[derive(Serialize)]
struct Item<'a> {
    kind: &'static str,
    url: String,
    #[serde(flatten)]
    data: &'a Entry,
    running: bool,
    compacting: bool,
}

impl Directory {
    /// This metadata is for the authenticated human only. Always revalidate
    /// the SID on delivery. Approval signs the ciphertext revision, never text.
    pub async fn storage_preview(
        &self,
        principal: &Principal,
        id: Uuid,
    ) -> Result<(String, String, i64, bool)> {
        let owner = Owner::new(principal.user_id.get())?;
        self.job(&self.0.readers, move |inner, cancel| {
            let item = Entry::read(&inner.files(owner)?, id)?;
            cancel.check()?;
            Ok((
                item.title.into_string(),
                item.revision,
                item.bytes,
                inner.live.get(owner, id).is_some(),
            ))
        })
        .await
    }

    pub async fn storage_delete(
        &self,
        identity: &Identity,
        principal: &Principal,
        id: Uuid,
        revision: &str,
    ) -> Result<i64> {
        let owner = Owner::new(principal.user_id.get())?;
        let access = Access {
            identity: identity.clone(),
            principal: principal.clone(),
        };
        remove(self, access, owner, id, Some(revision.to_owned())).await
    }
}

pub(super) async fn list(
    State(api): State<Api>,
    Extension((owner, _)): Actor,
    query: std::result::Result<Query<Params>, axum::extract::rejection::QueryRejection>,
) -> Response {
    let Ok(Query(q)) = query else {
        return api.invalid();
    };
    let (page, requested) = (q.page.unwrap_or(1), q.per_page.unwrap_or(25));
    let scope = q.scope.unwrap_or_else(|| "all".into());
    let running = q.running.unwrap_or_else(|| "all".into());
    let sort = q.sort_by.unwrap_or_else(|| "bytes".into());
    let order = q.order_by.unwrap_or_else(|| "desc".into());
    if !(1..=1_000_000).contains(&page)
        || !(1..=100).contains(&requested)
        || q.q.chars().count() > 255
        || !matches!(scope.as_str(), "all" | "active" | "archived")
        || !matches!(running.as_str(), "all" | "running" | "idle")
        || !matches!(sort.as_str(), "bytes" | "updated" | "title")
        || !matches!(order.as_str(), "asc" | "desc")
    {
        return api.invalid();
    }
    let per_page = requested.min(api.directory.0.max_page).max(1);
    let needle = q.q.trim().to_lowercase();
    let result = api
        .directory
        .job(&api.directory.0.readers, move |inner, cancel| {
            let scan = match inner.files(owner) {
                Err(Error::Missing) => Scan {
                    rows: Vec::new(),
                    complete: true,
                    unreadable: 0,
                },
                Err(e) => return Err(e),
                Ok(files) => inner.account(owner).inventory.scan(&files, cancel)?,
            };
            let mut rows = Vec::new();
            for entry in &scan.rows {
                cancel.check()?;
                if scope != "all" && entry.archived != (scope == "archived") {
                    continue;
                }
                let key = if sort == "title" || !needle.is_empty() {
                    entry.title.to_lowercase()
                } else {
                    String::new()
                };
                if !key.contains(&needle) {
                    continue;
                }
                let active = inner.live.get(owner, entry.id);
                let busy = active.is_some();
                if running != "all" && busy != (running == "running") {
                    continue;
                }
                rows.push((key, entry, busy, active.is_some_and(|s| s.compacting())));
            }
            rows.sort_unstable_by(|(ka, a, ..), (kb, b, ..)| {
                let cmp = match sort.as_str() {
                    "bytes" => a.bytes.cmp(&b.bytes),
                    "title" => ka.cmp(kb),
                    _ => a.updated.cmp(&b.updated),
                };
                (if order == "asc" { cmp } else { cmp.reverse() }).then_with(|| a.id.cmp(&b.id))
            });
            cancel.check()?;
            let total = rows.len();
            let items: Vec<_> = rows
                .into_iter()
                .skip((page - 1) * per_page)
                .take(per_page)
                .map(|(_, data, running, compacting)| Item {
                    kind: "conversation",
                    url: format!("/ai?chat={}", data.id),
                    data,
                    running,
                    compacting,
                })
                .collect();
            Ok(serde_json::json!({
                "page":page, "per_page":per_page, "total_pages":total.div_ceil(per_page),
                "total":total,"items":items, "complete":scan.complete,
                "unreadable_count":scan.unreadable,
            }))
        })
        .await;
    match result {
        Ok(page) => api.success("StorageConversationPage", page),
        Err(_) => api.failure(StatusCode::SERVICE_UNAVAILABLE, "storage_unavailable"),
    }
}
