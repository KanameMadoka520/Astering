use super::schedule::{Kind, Schedule};
use super::{Fault, Result};
use astering_agent_runtime::Options;
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};
use uuid::Uuid;

#[derive(Serialize, Deserialize, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub(super) enum Type {
    Agent,
    Reminder,
}

#[derive(Serialize, Deserialize, Clone)]
pub(super) struct Spec {
    pub title: String,
    pub prompt: String,
    pub kind: Type,
    pub enabled: bool,
    pub timezone: String,
    pub schedule: Schedule,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub options: Option<Options>,
    #[serde(default)]
    pub max_runtime_seconds: u32,
    pub notify_on_success: bool,
    pub notify_on_failure: bool,
}
impl Spec {
    fn normalize(&mut self) {
        if self.max_runtime_seconds == 0 {
            self.max_runtime_seconds = 3600;
        }
    }

    pub fn validate(&self) -> Result<()> {
        if self.title.trim().is_empty()
            || self.title.chars().count() > 120
            || self.title.contains(['\n', '\r', '\0'])
            || self.prompt.trim().is_empty()
            || self.prompt.chars().count() > 12000
            || self.timezone.len() > 80
            || !(60..=86400).contains(&self.max_runtime_seconds)
        {
            return Err(Fault::Invalid);
        }
        if self.kind == Type::Agent {
            let options = self.options.as_ref().ok_or(Fault::Invalid)?;
            options.validate().map_err(|_| Fault::Invalid)?;
            if options
                .write_project_ids
                .iter()
                .collect::<BTreeSet<_>>()
                .len()
                != options.write_project_ids.len()
            {
                return Err(Fault::Invalid);
            }
        }
        Ok(())
    }
}
#[derive(Serialize, Deserialize, Clone)]
pub(super) struct Plan {
    #[serde(flatten)]
    pub spec: Spec,
    pub id: Uuid,
    pub revision: i64,
    pub created: DateTime<Utc>,
    pub updated: DateTime<Utc>,
    pub next_run: Option<DateTime<Utc>>,
    pub last_run_at: Option<DateTime<Utc>>,
    pub last_status: String,
}
#[derive(Serialize, Deserialize, Clone)]
pub(super) struct Receipt {
    pub id: Uuid,
    pub status: String,
    pub trigger: String,
    pub scheduled_for: DateTime<Utc>,
    pub started: DateTime<Utc>,
    pub finished: Option<DateTime<Utc>>,
    pub conversation_id: String,
    pub error_code: String,
    pub error: String,
    pub automation_revision: i64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub options: Option<Options>,
    pub prompt_sha256: String,
    pub notification_status: String,
}

#[derive(Serialize, Deserialize)]
pub(super) struct Entry {
    #[serde(flatten)]
    pub plan: Plan,
    pub runs: Vec<Receipt>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    manual_requests: BTreeMap<String, Uuid>,
}
#[derive(Serialize, Deserialize)]
struct Creation {
    plan: Uuid,
    expires: DateTime<Utc>,
}

const CREATION_CAPACITY: usize = 1024;
#[derive(Serialize, Deserialize)]
pub(super) struct Book {
    pub schema: u32,
    pub items: Vec<Entry>,
    // Keep a short tombstone on removal, never a second copy of the user's prompt.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    creations: BTreeMap<Uuid, Creation>,
}

impl Book {
    pub fn empty() -> Self {
        Self {
            schema: 1,
            items: Vec::new(),
            creations: BTreeMap::new(),
        }
    }
    pub fn check(&self) -> Result<()> {
        if self.schema != 1 || self.items.len() > 100 || self.creations.len() > CREATION_CAPACITY {
            return Err(Fault::Storage);
        }
        let mut ids = BTreeSet::new();
        for entry in &self.items {
            if !ids.insert(entry.plan.id)
                || entry.plan.revision < 1
                || entry.runs.len() > 50
                || entry.manual_requests.len() > 4096
            {
                return Err(Fault::Storage);
            }
            for run in &entry.runs {
                if !ids.insert(run.id) {
                    return Err(Fault::Storage);
                }
            }
        }
        Ok(())
    }
    pub fn entry(&mut self, id: Uuid) -> Result<&mut Entry> {
        self.items
            .iter_mut()
            .find(|p| p.plan.id == id)
            .ok_or(Fault::Missing)
    }
    // The per-account file lock spans this lookup and the atomic encrypted save.
    // Resolve a previous submission before evaluating a now-past one-shot time.
    pub fn create_once(&mut self, mut spec: Spec, key: Uuid, now: DateTime<Utc>) -> Result<Plan> {
        if let Some(prior) = self.creations.get(&key) {
            let plan = self
                .items
                .iter()
                .find(|entry| entry.plan.id == prior.plan)
                .map(|entry| &entry.plan)
                .ok_or(Fault::CreationChanged)?;
            if prior.expires <= now || plan.revision != 1 {
                return Err(Fault::CreationChanged);
            }
            spec.normalize();
            if serde_json::to_value(&spec).map_err(|_| Fault::Invalid)?
                != serde_json::to_value(&plan.spec).map_err(|_| Fault::Storage)?
            {
                return Err(Fault::CreationChanged);
            }
            return Ok(plan.clone());
        }
        // A live plan keeps its key even after the client retry window. A late
        // packet must never schedule a second recurring job after cleanup.
        let live: BTreeSet<_> = self.items.iter().map(|entry| entry.plan.id).collect();
        self.creations
            .retain(|_, prior| prior.expires > now || live.contains(&prior.plan));
        if self.creations.len() >= CREATION_CAPACITY {
            return Err(Fault::Limit);
        }
        let plan = self.save(spec, None, now)?;
        self.creations.insert(
            key,
            Creation {
                plan: plan.id,
                expires: now + chrono::Duration::minutes(15),
            },
        );
        Ok(plan)
    }

    pub fn save(
        &mut self,
        mut spec: Spec,
        edit: Option<(Uuid, i64)>,
        now: DateTime<Utc>,
    ) -> Result<Plan> {
        spec.normalize();
        spec.validate()?;
        let next = spec
            .schedule
            .next(&spec.timezone, now)
            .ok_or(Fault::Invalid)?;
        let next_run = if spec.enabled { next } else { None };
        let expired = spec.enabled && next_run.is_none();
        if let Some((id, rev)) = edit {
            let record = self.entry(id)?;
            let previous = &mut record.plan;
            if previous.revision != rev {
                return Err(Fault::Changed);
            }
            if expired
                && (previous.last_run_at.is_none()
                    || previous.spec.schedule.kind != Kind::Once
                    || spec.schedule.kind != Kind::Once
                    || spec.schedule.at != previous.spec.schedule.at)
            {
                return Err(Fault::Invalid);
            }
            previous.revision = rev.checked_add(1).ok_or(Fault::Limit)?;
            previous.spec = spec;
            previous.updated = now;
            previous.next_run = next_run;
            return Ok(previous.clone());
        }
        if expired {
            return Err(Fault::Invalid);
        }
        if self.items.len() >= 100 {
            return Err(Fault::Limit);
        }
        let plan = Plan {
            spec,
            id: Uuid::new_v4(),
            revision: 1,
            created: now,
            updated: now,
            next_run,
            last_run_at: None,
            last_status: String::new(),
        };
        self.items.push(Entry {
            plan: plan.clone(),
            runs: vec![],
            manual_requests: BTreeMap::new(),
        });
        Ok(plan)
    }
    pub fn remove(&mut self, id: Uuid, expected: i64) -> Result<()> {
        if self.entry(id)?.plan.revision != expected {
            return Err(Fault::Changed);
        }
        self.items.retain(|entry| entry.plan.id != id);
        Ok(())
    }
}

impl Entry {
    pub fn find(&self, key: &str) -> Result<Option<Receipt>> {
        if !(8..=80).contains(&key.len()) {
            return Err(Fault::Invalid);
        }
        self.manual_requests
            .get(key)
            .map(|id| {
                self.runs
                    .iter()
                    .find(|r| r.id == *id)
                    .cloned()
                    .ok_or(Fault::Expired)
            })
            .transpose()
    }
    pub fn reconcile(&mut self, now: DateTime<Utc>) -> bool {
        let mut changes = false;
        for r in &mut self.runs {
            if r.status == "running" {
                r.status = "interrupted".to_owned();
                r.error_code = "INTERRUPTED".to_owned();
                r.error="Execution ended without a confirmed result. Check the conversation before retrying.".to_owned();
                r.finished = Some(now);
                changes = true;
            }
        }
        if changes && let Some(r) = self.runs.last() {
            self.plan.last_status = r.status.clone()
        }
        changes
    }
    pub fn claim(&mut self, manual: Option<&str>, now: DateTime<Utc>) -> Result<Receipt> {
        if self.runs.iter().any(|r| r.status == "running") {
            return Err(Fault::Busy);
        }
        let spec = &self.plan.spec;
        spec.validate()?;
        let next = spec
            .schedule
            .next(&spec.timezone, now)
            .ok_or(Fault::Invalid)?;
        let scheduled_for = if let Some(key) = manual {
            if self.find(key)?.is_some() {
                return Err(Fault::Changed);
            }
            if self.manual_requests.len() >= 4096 {
                return Err(Fault::Limit);
            }
            now
        } else {
            let due = self
                .plan
                .next_run
                .filter(|t| spec.enabled && *t <= now)
                .ok_or(Fault::Changed)?;
            self.plan.next_run = next;
            due
        };
        let row = Receipt {
            id: Uuid::new_v4(),
            status: "running".into(),
            trigger: if manual.is_some() {
                "manual"
            } else {
                "schedule"
            }
            .into(),
            scheduled_for,
            started: now,
            finished: None,
            conversation_id: String::new(),
            error_code: String::new(),
            error: String::new(),
            automation_revision: self.plan.revision,
            options: spec.options.clone(),
            prompt_sha256: super::super::resources::attachments::fingerprint(
                spec.prompt.as_bytes(),
            ),
            notification_status: "none".into(),
        };
        self.plan.last_run_at = Some(now);
        self.plan.last_status = row.status.clone();
        if self.runs.len() >= 50 {
            self.runs.remove(0);
        }
        self.runs.push(row.clone());
        if let Some(key) = manual {
            self.manual_requests.insert(key.into(), row.id);
        }
        Ok(row)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    fn plan(schedule: serde_json::Value) -> Spec {
        serde_json::from_value(
            json!({"title":"Schedule", "prompt":"Check","kind":"reminder",
            "enabled":true,"timezone":"Asia/Shanghai","schedule":schedule,
            "notify_on_success":true,"notify_on_failure":false}),
        )
        .unwrap()
    }
    #[test]
    fn creation_replay_is_persistent_and_does_not_rearm_a_completed_reminder() {
        let mut book: Book = serde_json::from_value(json!({"schema":1,"items":[]})).unwrap();
        let now = Utc::now();
        let key = Uuid::new_v4();
        let due = now + chrono::Duration::minutes(1);
        let body = plan(json!({"kind":"once","at":due}));
        let id = book.create_once(body.clone(), key, now).unwrap().id;
        book.entry(id).unwrap().claim(None, due).unwrap();
        let mut loaded: Book = serde_json::from_slice(&serde_json::to_vec(&book).unwrap()).unwrap();
        let result = loaded.create_once(body.clone(), key, due).unwrap();
        assert_eq!(result.id, id);
        assert!(result.next_run.is_none());
        assert_eq!(loaded.items.len(), 1);
        assert_eq!(loaded.items[0].runs.len(), 1);
        let mut other = body.clone();
        other.prompt = "different".into();
        assert!(matches!(
            loaded.create_once(other, key, due),
            Err(Fault::CreationChanged)
        ));
        loaded.remove(id, 1).unwrap();
        assert!(matches!(
            loaded.create_once(body, key, due),
            Err(Fault::CreationChanged)
        ));
        assert!(loaded.items.is_empty());
    }
    #[test]
    fn creation_replay_rejects_revisions_and_reclaims_expired_slots() {
        let now = Utc::now();
        let mut book = Book::empty();
        let key = Uuid::new_v4();
        let spec = plan(json!({"kind":"once","at":now+chrono::Duration::days(1)}));
        let id = book.create_once(spec.clone(), key, now).unwrap().id;
        book.save(spec.clone(), Some((id, 1)), now).unwrap();
        assert!(matches!(
            book.create_once(spec.clone(), key, now),
            Err(Fault::CreationChanged)
        ));
        let later = now + chrono::Duration::minutes(16);
        assert!(matches!(
            book.create_once(spec.clone(), key, later),
            Err(Fault::CreationChanged)
        ));
        book.create_once(spec.clone(), Uuid::new_v4(), later)
            .unwrap();
        assert!(book.creations.contains_key(&key));
        assert!(matches!(
            book.create_once(spec.clone(), key, later),
            Err(Fault::CreationChanged)
        ));
        book.remove(id, 2).unwrap();
        book.create_once(spec, Uuid::new_v4(), later).unwrap();
        assert!(!book.creations.contains_key(&key));
        assert_eq!(book.creations.len(), 2);
        book.check().unwrap();
    }
    #[test]
    fn one_shot_not_rearmed_and_unknown_write_never_replayed() {
        let mut book = Book::empty();
        let now = Utc::now();
        let due = now + chrono::Duration::minutes(1);
        let spec = plan(json!({"kind":"once","at":due}));
        let id = book.save(spec.clone(), None, now).unwrap().id;
        assert!(matches!(
            book.entry(id).unwrap().claim(None, now),
            Err(Fault::Changed)
        ));
        let claimed = book.entry(id).unwrap().claim(None, due).unwrap();
        let mut recovered: Book =
            serde_json::from_slice(&serde_json::to_vec(&book).unwrap()).unwrap();
        let entry = recovered.entry(id).unwrap();
        assert!(entry.reconcile(due));
        assert_eq!(entry.runs[0].status, "interrupted");
        assert_eq!(entry.runs[0].id, claimed.id);
        assert!(matches!(entry.claim(None, due), Err(Fault::Changed)));
        assert!(
            recovered
                .save(spec, Some((id, 1)), due)
                .unwrap()
                .next_run
                .is_none()
        );
        assert!(matches!(recovered.remove(id, 1), Err(Fault::Changed)));
    }
    #[test]
    fn missed_intervals_coalesce_and_receipt_eviction_preserves_dedupe() {
        let now = Utc::now();
        let mut book = Book::empty();
        let row = book
            .save(
                plan(json!({"kind":"interval","interval_minutes":2,"weekdays":null})),
                None,
                now,
            )
            .unwrap();
        let later = now + chrono::Duration::days(10);
        let entry = book.entry(row.id).unwrap();
        let claimed = entry.claim(None, later).unwrap();
        assert_eq!(claimed.scheduled_for, now + chrono::Duration::minutes(2));
        let next = Some(later + chrono::Duration::minutes(2));
        assert_eq!(entry.plan.next_run, next);
        assert!(matches!(
            entry.claim(Some("manual-1"), later),
            Err(Fault::Busy)
        ));
        for i in 1..=51 {
            assert!(entry.reconcile(later));
            let key = format!("manual-{i}");
            let cur = entry.claim(Some(&key), later).unwrap();
            assert_eq!(entry.find(&key).unwrap().unwrap().id, cur.id);
            assert_eq!(entry.plan.next_run, next);
        }
        assert_eq!(entry.runs.len(), 50);
        assert!(matches!(entry.find("manual-1"), Err(Fault::Expired)));
        assert!(entry.reconcile(later));
        assert!(matches!(
            entry.claim(Some("manual-1"), later),
            Err(Fault::Expired)
        ));
        book.check().unwrap();
    }
}
