//! Shared operational counters. Keep scans bounded and single-flight per app,
//! never hold an actor lock while doing file I/O, and reauthorize on delivery.
mod metadata;
pub(crate) use metadata::AiUsage;

use super::{
    Actor, Application, Page, Problem, Result, User, authorized, configured, created, eligible,
};
use crate::query::stamp;
use axum::{
    Json,
    extract::{RawQuery, State},
    http::StatusCode,
};
use chrono::{NaiveDateTime, Utc};
use serde::Serialize;
use serde_json::{Value, json};
use std::{
    collections::{BTreeMap, BTreeSet},
    path::PathBuf,
    sync::{
        Arc,
        atomic::{AtomicU64, Ordering},
    },
    time::{Duration, Instant},
};
use tokio::sync::Mutex;

const UNAVAILABLE: Problem =
    Problem::Request(StatusCode::SERVICE_UNAVAILABLE, 0, "usage_unavailable");
const TTL: Duration = Duration::from_secs(30);
const DEADLINE: Duration = Duration::from_secs(10);

pub(crate) struct Usage {
    root: PathBuf,
    generation: AtomicU64,
    cache: Mutex<Option<Arc<Snapshot>>>,
}

struct Snapshot {
    generation: u64,
    last_event: i64,
    started: Instant,
    as_of: String,
    overview: Value,
    rows: Vec<Account>,
}

impl Usage {
    pub(crate) fn new(root: PathBuf) -> Self {
        Self {
            root,
            generation: AtomicU64::new(0),
            cache: Mutex::new(None),
        }
    }

    pub(super) fn invalidate(&self) {
        self.generation.fetch_add(1, Ordering::AcqRel);
    }

    async fn get(&self, app: &Application) -> Result<Arc<Snapshot>> {
        let mut slot = self.cache.lock().await;
        let generation = self.generation.load(Ordering::Acquire);
        // A peer (including .81) can change status without invalidating our
        // process-local cache. Read the journal head before collection so an
        // intervening commit will invalidate this snapshot on the next read.
        let last_event =
            sqlx::query_scalar::<_, i64>("SELECT COALESCE(MAX(id),0) FROM account_admin_events")
                .fetch_one(&app.0.pool)
                .await
                .map_err(|_| UNAVAILABLE)?;
        if let Some(cached) = slot.as_ref()
            && cached.generation == generation
            && cached.last_event == last_event
            && cached.started.elapsed() < TTL
        {
            return Ok(cached.clone());
        }
        let started = Instant::now();
        let now = Utc::now().naive_utc();
        let as_of = stamp(Some(now));
        let rows = tokio::time::timeout(
            DEADLINE,
            sqlx::query_as::<_, Account>(include_str!("usage/counts.sql"))
                .bind(now)
                .fetch_all(&app.0.pool),
        )
        .await
        .map_err(|_| UNAVAILABLE)?
        .map_err(|_| UNAVAILABLE)?;
        if rows.len() > 100_000 {
            return Err(UNAVAILABLE);
        }
        let root = self.root.clone();
        let next = tokio::task::spawn_blocking(move || {
            let mut rows = rows;
            metadata::scan(&root, &mut rows, started + DEADLINE);
            let mut totals = Counts::default();
            let (mut flagged, mut scanned, mut active) = (0, 0, 0);
            for row in &rows {
                totals.add(&row.counts)?;
                flagged += usize::from(!row.anomalies().is_empty());
                active += usize::from(row.user.status == 0);
                scanned += usize::from(row.ai_scan_complete);
            }
            let mut overview = json!(totals);
            overview["as_of"] = as_of.clone().into();
            overview["users"] = rows.len().into();
            overview["active_users"] = active.into();
            overview["flagged_users"] = flagged.into();
            overview["scanned_users"] = scanned.into();
            overview["snapshot_complete"] = (scanned == rows.len()).into();
            Ok::<_, Problem>(Arc::new(Snapshot {
                generation,
                last_event,
                started,
                as_of,
                overview,
                rows,
            }))
        })
        .await
        .map_err(|_| UNAVAILABLE)??;
        if self.generation.load(Ordering::Acquire) != generation {
            return Err(Problem::conflict());
        }
        *slot = Some(next.clone());
        Ok(next)
    }
}

// One list defines both per-user projection and checked overview addition.
macro_rules! counts{
    ($($name:ident),+) => {
        #[derive(sqlx::FromRow,Serialize,Default)]
        struct Counts{
            $(#[sqlx(default)] $name:i64),+
        }
        impl Counts{
            fn add(&mut self,other:&Self)->Result<()>{
                $(self.$name=self.$name.checked_add(other.$name).ok_or(UNAVAILABLE)?;)+
                Ok(())
            }
        }
    }
}

counts!(
    projects_owned,
    projects_archived,
    projects_created_24h,
    projects_created_7d,
    tasks_owned,
    tasks_created,
    files_uploaded,
    file_bytes,
    drive_files,
    drive_file_bytes,
    drive_trashed_files,
    drive_trashed_bytes,
    compass_spaces_owned,
    compass_entries_owned,
    ai_conversations,
    ai_conversation_bytes,
    ai_attachment_bytes,
    ai_automation_bytes,
    ai_settings_bytes,
    ai_bytes,
    total_storage_bytes
);

#[derive(sqlx::FromRow)]
struct Account {
    #[sqlx(flatten)]
    user: User,
    created: Option<NaiveDateTime>,
    #[sqlx(flatten)]
    counts: Counts,
    #[sqlx(skip)]
    ai_scan_complete: bool,
}

#[derive(sqlx::FromRow)]
struct Managed {
    #[sqlx(flatten)]
    user: User,
    sessions: i64,
    api_tokens: i64,
    bots: i64,
}

impl Account {
    fn anomalies(&self) -> Vec<&'static str> {
        let c = &self.counts;
        let mut result = Vec::new();
        if c.projects_owned >= 1000 {
            result.push("projects_owned_1000")
        }
        if c.projects_created_24h >= 100 {
            result.push("projects_created_24h_100")
        }
        if c.projects_created_7d >= 500 {
            result.push("projects_created_7d_500")
        }
        result
    }

    fn item(&self, viewer: i64, usage_ids: &BTreeSet<i64>, current: Option<&Managed>) -> Value {
        let u = current.map(|m| &m.user).unwrap_or(&self.user);
        let mut item = json!(self.counts);
        item["id"] = u.id.into();
        item["name"] = u.name.clone().into();
        item["username"] = u.username.clone().into();
        item["status"] = u.status.into();
        item["is_bot"] = (u.bot_owner_id > 0).into();
        item["is_instance_admin"] = u.is_admin.into();
        item["is_usage_admin"] = is_usage_admin(u, usage_ids).into();
        item["deletion_scheduled"] = u.deletion_scheduled_at.is_some().into();
        item["created"] = created(self.created).into();
        item["anomalies"] = json!(self.anomalies());
        item["ai_scan_complete"] = self.ai_scan_complete.into();
        if let Some(m) = current {
            let flags = u.flags(viewer);
            item["is_superadmin"] = configured(u.id).into();
            item["is_protected"] = (!flags.revoke && !flags.status).into();
            item["can_change_status"] = flags.status.into();
            item["can_revoke_access"] = flags.revoke.into();
            item["protected_reason"] = flags.reason.into();
            item["sessions"] = m.sessions.into();
            item["api_tokens"] = m.api_tokens.into();
            item["bots"] = m.bots.into();
        }
        item
    }
}

fn usage_ids() -> BTreeSet<i64> {
    std::env::var("ASTERING_USAGE_ADMIN_IDS")
        .unwrap_or_default()
        .split(',')
        .filter_map(|s| s.trim().parse::<i64>().ok())
        .filter(|id| *id > 0)
        .collect()
}
fn is_usage_admin(user: &User, ids: &BTreeSet<i64>) -> bool {
    user.status == 0
        && user.bot_owner_id == 0
        && user.deletion_scheduled_at.is_none()
        && ids.contains(&user.id)
}

pub(crate) async fn access(State(app): State<Application>, actor: Actor) -> Result<Json<Value>> {
    let mut tx = app.0.auth.begin_authorized(&actor.0).await?;
    let allowed = usage_ids().contains(&actor.id()) && eligible(&mut tx, &actor).await?;
    tx.commit().await?;
    Ok(app.envelope(
        "SystemUsageAccessBodyBody",
        json!({"can_view_usage":allowed}),
    ))
}

pub(crate) async fn managed(
    State(app): State<Application>,
    actor: Actor,
    RawQuery(q): RawQuery,
) -> Result<Json<Value>> {
    list(app, actor, q, true).await
}

pub(crate) async fn users(
    State(app): State<Application>,
    actor: Actor,
    RawQuery(q): RawQuery,
) -> Result<Json<Value>> {
    list(app, actor, q, false).await
}

async fn gate(app: &Application, actor: &Actor, manage: bool) -> Result<super::Tx> {
    if manage {
        return authorized(app, actor).await;
    }
    let mut tx = app.0.auth.begin_authorized(&actor.0).await?;
    if !usage_ids().contains(&actor.id()) || !eligible(&mut tx, actor).await? {
        return Err(Problem::Request(
            StatusCode::FORBIDDEN,
            0,
            "operational usage access is not granted",
        ));
    }
    Ok(tx)
}

fn select(
    snapshot: &Snapshot,
    page: &Page,
    usage_ids: &BTreeSet<i64>,
) -> Result<(i64, Vec<usize>)> {
    let needle = page.get("q").trim().to_lowercase();
    let role = page.get("role");
    let sort = page.get("sort_by");
    let order = page.get("order_by");
    let anomaly = page.get("anomaly");
    let status = match page.get("status") {
        "" | "all" => None,
        "active" => Some(0),
        "email_confirmation_required" => Some(1),
        "disabled" => Some(2),
        "account_locked" => Some(3),
        _ => return Err(Problem::invalid()),
    };
    if page.get("q").chars().count() > 250
        || !matches!(order, "" | "asc" | "desc")
        || !matches!(
            role,
            "" | "all" | "human" | "bot" | "instance_admin" | "usage_admin"
        )
        || !matches!(anomaly, "" | "all" | "flagged")
        || !matches!(
            sort,
            "" | "id"
                | "username"
                | "created"
                | "projects_owned"
                | "projects_created_24h"
                | "projects_created_7d"
                | "tasks_owned"
                | "tasks_created"
                | "file_bytes"
                | "ai_bytes"
        )
    {
        return Err(Problem::invalid());
    }
    let rows = &snapshot.rows;
    let mut keys: Vec<_> = (0..rows.len())
        .filter(|&i| {
            let row = &rows[i];
            let u = &row.user;
            if status.is_some_and(|s| s != u.status)
                || (anomaly == "flagged" && row.anomalies().is_empty())
                || (!needle.is_empty()
                    && !u.username.to_lowercase().contains(&needle)
                    && !u.name.to_lowercase().contains(&needle))
            {
                return false;
            }
            match role {
                "human" => u.bot_owner_id == 0,
                "bot" => u.bot_owner_id > 0,
                "instance_admin" => u.is_admin,
                "usage_admin" => is_usage_admin(u, usage_ids),
                _ => true,
            }
        })
        .collect();
    let names: Vec<_> = if sort == "username" {
        rows.iter()
            .map(|r| r.user.username.to_lowercase())
            .collect()
    } else {
        Vec::new()
    };
    keys.sort_unstable_by(|&a, &b| {
        let (x, y) = (&rows[a], &rows[b]);
        let ord = match sort {
            "username" => names[a].cmp(&names[b]),
            "created" => x.created.cmp(&y.created),
            "projects_owned" => x.counts.projects_owned.cmp(&y.counts.projects_owned),
            "projects_created_24h" => x
                .counts
                .projects_created_24h
                .cmp(&y.counts.projects_created_24h),
            "projects_created_7d" => x
                .counts
                .projects_created_7d
                .cmp(&y.counts.projects_created_7d),
            "tasks_owned" => x.counts.tasks_owned.cmp(&y.counts.tasks_owned),
            "tasks_created" => x.counts.tasks_created.cmp(&y.counts.tasks_created),
            "file_bytes" => x.counts.file_bytes.cmp(&y.counts.file_bytes),
            "ai_bytes" => x.counts.ai_bytes.cmp(&y.counts.ai_bytes),
            _ => x.user.id.cmp(&y.user.id),
        };
        (if order == "desc" { ord.reverse() } else { ord }).then_with(|| x.user.id.cmp(&y.user.id))
    });
    let total = keys.len() as i64;
    Ok((
        total,
        keys.into_iter()
            .skip(page.offset as usize)
            .take(page.size as usize)
            .collect(),
    ))
}

async fn list(
    app: Application,
    actor: Actor,
    q: Option<String>,
    manage: bool,
) -> Result<Json<Value>> {
    gate(&app, &actor, manage).await?.commit().await?;
    let page = super::page(q.as_deref(), app.0.page_max)?;
    let snapshot = app.0.usage.get(&app).await?;
    let permissions = usage_ids();
    let (page, permissions, snapshot, total, indexes) = tokio::task::spawn_blocking(move || {
        let (total, indexes) = select(&snapshot, &page, &permissions)?;
        Ok::<_, Problem>((page, permissions, snapshot, total, indexes))
    })
    .await
    .map_err(|_| UNAVAILABLE)??;
    let mut tx = gate(&app, &actor, manage).await?;
    let mut live = BTreeMap::new();
    if manage && !indexes.is_empty() {
        let ids = indexes
            .iter()
            .map(|i| snapshot.rows[*i].user.id)
            .collect::<Vec<_>>();
        let people = sqlx::query_as::<_, Managed>(include_str!("usage/credentials.sql"))
            .bind(ids)
            .fetch_all(&mut *tx)
            .await?;
        for entry in people {
            live.insert(entry.user.id, entry);
        }
    }
    let items = indexes
        .into_iter()
        .filter_map(|i| {
            let row = &snapshot.rows[i];
            let current = live.get(&row.user.id);
            if manage && current.is_none() {
                return None;
            }
            Some(row.item(actor.id(), &permissions, current))
        })
        .collect();
    tx.commit().await?;
    let mut result = page.response(
        &app,
        if manage {
            "AccountManagementSnapshot"
        } else {
            "AccountUsageSnapshot"
        },
        items,
        total,
    );
    result.0["as_of"] = snapshot.as_of.clone().into();
    result.0["overview"] = snapshot.overview.clone();
    result.0["definitions"] = json!([
        "overview_account_attribution_only: persisted accounts only; orphaned resources excluded",
        "projects_current_owner: archived included, recent counts use current owner and created time",
        "tasks_non_deleted: owned by current project owner, created by stored task creator",
        "files_logical_original_bytes: files counted once by uploader, including recycle bin; Drive overlaps",
        "ai_metadata_only: canonical encrypted file lengths, excluding Drive originals and without decryption",
        "storage_not_total_disk: excludes previews, database, backups, orphaned files and block overhead",
        "snapshot_best_effort: 30s cache, 10s collection budget, 100000 accounts and 250000 metadata entries; incomplete values are lower bounds",
        "anomaly_hints_only: projects_owned>=1000, recent24h>=100, recent7d>=500; no automatic action"
    ]);
    Ok(result)
}
