use super::super::{mcp, resources, runs, settings, tools::Tools};
use super::*;
use crate::storage::{
    Stamp,
    automations::{books, lease},
};
use astering_agent_runtime::Network;
use astering_identity::Identity;
use chrono::DateTime;
use model::{Receipt, Type};
use std::os::fd::OwnedFd;
use std::{
    collections::{BTreeMap, BTreeSet},
    sync::Arc,
    time::Duration,
};
use tokio::{
    sync::{Mutex, OnceCell},
    task::JoinHandle,
    time::{Instant, MissedTickBehavior},
};

#[derive(Default)]
pub(crate) struct Jobs {
    lease: OnceCell<OwnedFd>,
    admission: Mutex<()>,
    active: parking_lot::Mutex<BTreeSet<(i64, Uuid)>>,
}
impl Directory {
    async fn own_scheduler(&self) -> Result<()> {
        let root = self.0.base.clone();
        self.0
            .jobs
            .lease
            .get_or_try_init(|| async move {
                tokio::task::spawn_blocking(move || lease(&root))
                    .await
                    .map_err(|_| Error::Unknown)?
            })
            .await?;
        Ok(())
    }
    /// Explicit startup, never from schema generation or router construction.
    pub async fn start_automations(
        &self,
        identity: Identity,
        tools: Arc<dyn Tools>,
        stopping: tokio_util::sync::CancellationToken,
    ) -> std::result::Result<JoinHandle<()>, &'static str> {
        self.own_scheduler()
            .await
            .map_err(|_| "Automation scheduler lease unavailable")?;
        let api = Api {
            identity,
            tools,
            operators: Arc::new(settings::service::operators()),
            gateway: Arc::new(Network),
            commands: Default::default(),
            directory: self.clone(),
        };
        Ok(tokio::spawn(schedule(api, stopping)))
    }
}
struct Ticket {
    directory: Directory,
    key: (i64, Uuid),
}
impl Drop for Ticket {
    fn drop(&mut self) {
        self.directory.0.jobs.active.lock().remove(&self.key);
    }
}

pub(super) async fn launch(
    api: Api,
    owner: Owner,
    id: Uuid,
    input: Option<(Principal, Request)>,
) -> Result<Receipt> {
    api.directory.own_scheduler().await?;
    let jobs = &api.directory.0.jobs;
    let admission = jobs.admission.lock().await;
    let key = (owner.0, id);
    // Duplicate request IDs still return the original receipt when all slots
    // are busy. The marker survives trimming of the 50 visible summaries.
    if let Some((actor, request)) = &input {
        let lookup = request.request_id.clone();
        if let Some(prior) = store::access(
            &api,
            owner,
            Some(actor.clone()),
            store::Mode::Read,
            move |book| book.entry(id)?.find(&lookup),
        )
        .await?
        {
            if prior.status != "running" || jobs.active.lock().contains(&key) {
                return Ok(prior);
            }
            // With the scheduler lease and admission lock held, a running
            // receipt without a local ticket is orphaned. Manual-only hosts
            // have no clock tick to reconcile it. Re-read under the book lock
            // in case completion raced the first lookup. Never replay work.
            let request = request.request_id.clone();
            return store::access(
                &api,
                owner,
                Some(actor.clone()),
                store::Mode::Write,
                move |book| {
                    let entry = book.entry(id)?;
                    entry.reconcile(Utc::now());
                    entry.find(&request)?.ok_or(Fault::Missing)
                },
            )
            .await;
        }
    }
    {
        let active = jobs.active.lock();
        if active.len() >= 4 || active.contains(&key) {
            return Err(Fault::Busy);
        }
    }
    let (principal, request) = input.unzip();
    let (plan, receipt) = store::access(&api, owner, principal, store::Mode::Claim, move |book| {
        let entry = book.entry(id)?;
        // Existing receipts were resolved first, even for an older revision.
        // A lost request with no receipt must not launch an edited plan.
        if let Some(expected) = request.as_ref().and_then(|r| r.plan_revision)
            && expected != entry.plan.revision
        {
            return Err(Fault::Changed);
        }
        let now = Utc::now();
        entry.reconcile(now);
        let receipt = entry.claim(request.as_ref().map(|r| r.request_id.as_str()), now)?;
        Ok((entry.plan.clone(), receipt))
    })
    .await?;
    jobs.active.lock().insert(key);
    let ticket = Ticket {
        directory: api.directory.clone(),
        key,
    };
    drop(admission);
    let row = receipt.clone();
    let active = api.directory.0.active.clone();
    active.spawn(async move {
        let _ticket = ticket;
        execute(api, owner, plan, row).await
    });
    Ok(receipt)
}

type Index = BTreeMap<i64, (Stamp, Option<DateTime<Utc>>)>;
async fn schedule(api: Api, stopping: tokio_util::sync::CancellationToken) {
    let mut timer = tokio::time::interval(Duration::from_secs(15));
    timer.set_missed_tick_behavior(MissedTickBehavior::Skip);
    let mut index = Index::new();
    let mut cursor = 0;
    loop {
        tokio::select! {
            biased;
            _ = stopping.cancelled() => return,
            _ = timer.tick() => {}
        }
        let _ = api.identity.sweep_automations().await;
        let root = api.directory.0.base.clone();
        let Ok(Ok(mut rows)) = tokio::task::spawn_blocking(move || books(&root)).await else {
            continue;
        };
        let split = rows.partition_point(|(id, _)| *id <= cursor);
        rows.rotate_left(split);
        let mut last = cursor;
        let mut current = Index::new();
        for (uid, stamp) in rows {
            if stopping.is_cancelled() {
                return;
            }
            if let Some(&(old, next)) = index.get(&uid)
                && old == stamp
                && next.is_none_or(|t| t > Utc::now())
            {
                current.insert(uid, (old, next));
                continue;
            }
            if api.directory.0.jobs.active.lock().len() >= 4 {
                continue;
            }
            let Ok(owner) = Owner::new(uid) else { continue };
            let Ok((next, due, orphan)) = inspect(&api, owner).await else {
                continue;
            };
            if !orphan && due.is_empty() {
                current.insert(uid, (stamp, next));
            }
            for id in due {
                if stopping.is_cancelled() {
                    return;
                }
                if launch(api.clone(), owner, id, None).await.is_ok() {
                    last = uid
                }
            }
        }
        cursor = last;
        index = current;
    }
}
async fn inspect(api: &Api, owner: Owner) -> Result<(Option<DateTime<Utc>>, Vec<Uuid>, bool)> {
    let jobs = &api.directory.0.jobs;
    let _admission = jobs.admission.lock().await;
    let active = jobs.active.lock().clone();
    let result = store::access(api, owner, None, store::Mode::Read, move |book| {
        let mut next = None;
        let mut due = vec![];
        let mut orphan = false;
        for item in &book.items {
            let id = item.plan.id;
            if active.contains(&(owner.0, id)) {
                // Recheck even if a worker exits before committing its receipt.
                next = Some(Utc::now());
                continue;
            }
            orphan |= item.runs.iter().any(|r| r.status == "running");
            if item.plan.spec.enabled
                && let Some(t) = item.plan.next_run
            {
                if t <= Utc::now() {
                    due.push(id)
                } else if next.is_none_or(|old| old > t) {
                    next = Some(t)
                }
            }
        }
        Ok((next, due, orphan))
    })
    .await?;
    if result.2 {
        let active = jobs.active.lock().clone();
        store::access(api, owner, None, store::Mode::Write, move |book| {
            for item in &mut book.items {
                if !active.contains(&(owner.0, item.plan.id)) {
                    item.reconcile(Utc::now());
                }
            }
            Ok(())
        })
        .await?;
    }
    Ok(result)
}
async fn amend(
    api: &Api,
    owner: Owner,
    id: Uuid,
    run: Uuid,
    change: impl FnOnce(&mut Receipt) + Send + 'static,
) -> Result<()> {
    store::access(api, owner, None, store::Mode::Write, move |book| {
        let item = book.entry(id)?;
        let row = item
            .runs
            .last_mut()
            .filter(|row| row.id == run)
            .ok_or(Fault::Missing)?;
        change(row);
        item.plan.last_status = row.status.clone();
        Ok(())
    })
    .await
}
type Outcome = (&'static str, &'static str, &'static str);
const SUCCESS: Outcome = ("succeeded", "", "");
const INTERRUPTED: Outcome = (
    "interrupted",
    "INTERRUPTED",
    "Check the conversation before retrying. Some actions may have completed.",
);
const TIMEOUT: Outcome = (
    "canceled",
    "TIMEOUT",
    "Time limit reached. Completed actions are retained.",
);

async fn execute(api: Api, owner: Owner, plan: Plan, mut row: Receipt) {
    let spec = &plan.spec;
    let outcome = match spec.kind {
        Type::Reminder => SUCCESS,
        Type::Agent => {
            let deadline = Instant::now() + Duration::from_secs(spec.max_runtime_seconds.into());
            let expiry = row.started.timestamp() + i64::from(spec.max_runtime_seconds) + 60;
            match api
                .identity
                .automation_session(owner.0, row.id, expiry)
                .await
            {
                Ok(actor) => {
                    let outcome =
                        agent(&api, owner, &plan, &mut row, actor.clone(), deadline).await;
                    let _ = api.identity.finish_automation(&actor).await;
                    outcome
                }
                Err(_) => (
                    "failed",
                    "CREDENTIAL_FAILED",
                    "Could not authorize the background run.",
                ),
            }
        }
    };
    let notify = spec.kind == Type::Reminder
        || if outcome == SUCCESS {
            spec.notify_on_success
        } else {
            spec.notify_on_failure
        };
    // An ambiguous notification commit is never replayed after a restart.
    let saved = amend(&api, owner, plan.id, row.id, move |run| {
        run.status = outcome.0.into();
        run.error_code = outcome.1.into();
        run.error = outcome.2.into();
        run.finished = Some(Utc::now());
        if notify {
            run.notification_status = "unknown".into()
        }
    })
    .await;
    if !notify || saved.is_err() {
        return;
    }
    let message = if spec.kind == Type::Reminder {
        spec.prompt.as_str()
    } else if outcome == SUCCESS {
        "Automation finished. Open Astering to view its result."
    } else {
        "Automation needs attention. Open Astering to view its result."
    };
    let body = json!({"automation_id":plan.id,"run_id":row.id,"title":spec.title,"kind":spec.kind,
        "status":outcome.0,"conversation_id":row.conversation_id,"message":message});
    let status = notify_user(&api, owner, body).await;
    let reminder = spec.kind == Type::Reminder;
    let _ = amend(&api, owner, plan.id, row.id, move |run| {
        run.notification_status = status.into();
        if reminder && status == "failed" {
            run.status = "failed".into();
            run.error_code = "NOTIFICATION_FAILED".into();
            run.error = "The reminder could not be saved to notifications.".into();
        }
    })
    .await;
}

async fn notify_user(api: &Api, owner: Owner, body: Value) -> &'static str {
    let Ok(mut tx) = api.identity.automation_account(owner.0).await else {
        return "failed";
    };
    if sqlx::query(
        "INSERT INTO notifications(notifiable_id,name,notification,project_id,created)
        VALUES($1,'ai.automation',$2::text::jsonb,0,now() AT TIME ZONE 'UTC')",
    )
    .bind(owner.0)
    .bind(body.to_string())
    .execute(&mut *tx)
    .await
    .is_err()
    {
        return "failed";
    }
    if tx.commit().await.is_ok() {
        "sent"
    } else {
        "unknown"
    }
}

async fn agent(
    api: &Api,
    owner: Owner,
    plan: &Plan,
    row: &mut Receipt,
    actor: Principal,
    deadline: Instant,
) -> Outcome {
    let Some(options) = &row.options else {
        return (
            "failed",
            "INVALID_OPTIONS",
            "No model preferences. Edit the automation.",
        );
    };
    if let Err(failure) = api
        .select(actor.clone(), options.connection_id.clone())
        .await
    {
        if failure == Error::AutomationDenied {
            return (
                "failed",
                "MODEL_AUTOMATION_DENIED",
                "The model owner has not shared this connection for scheduled use.",
            );
        }
        return (
            "failed",
            "MODEL_NOT_CONFIGURED",
            "Select a model available for background use.",
        );
    }
    if !options.mcp_server_ids.is_empty()
        && mcp::selected(api, &actor, &options.mcp_server_ids)
            .await
            .is_err()
    {
        return (
            "failed",
            "MCP_CONNECTION_UNAVAILABLE",
            "Check the selected MCP connections.",
        );
    }
    let mut input = json!(options);
    input["message"] = plan.spec.prompt.clone().into();
    input["request_id"] = row.id.to_string().into();
    if Instant::now() >= deadline {
        return TIMEOUT;
    }
    let id =
        match resources::automated_conversation(api, owner, actor.clone(), plan.spec.title.clone())
            .await
        {
            Ok(id) => id,
            Err(Error::Limit) => {
                return (
                    "failed",
                    "CONVERSATION_LIMIT",
                    "Conversation limit reached. Review stored conversations.",
                );
            }
            Err(_) => {
                return (
                    "failed",
                    "CONVERSATION_UNAVAILABLE",
                    "Cannot open a private conversation.",
                );
            }
        };
    row.conversation_id = id.to_string();
    if amend(api, owner, plan.id, row.id, move |saved| {
        saved.conversation_id = id.to_string()
    })
    .await
    .is_err()
    {
        return INTERRUPTED;
    }
    if Instant::now() >= deadline {
        return TIMEOUT;
    }
    let result = runs::automated(api.clone(), owner, actor, id, input, deadline).await;
    match result.as_deref() {
        Ok("completed") => SUCCESS,
        Ok("stopped") => (
            "canceled",
            "STOPPED",
            "Stopped. Completed actions are retained.",
        ),
        Ok("awaiting_approval" | "awaiting_input" | "paused") => (
            "needs_attention",
            "NEEDS_ATTENTION",
            "Open the conversation to review or continue.",
        ),
        Ok("timeout") => TIMEOUT,
        Ok("failed") => (
            "failed",
            "AGENT_FAILED",
            "The model or tool did not finish. Check the conversation.",
        ),
        _ => INTERRUPTED,
    }
}
