use super::*;
use crate::access::Access;
use remote::Report;
use std::time::Duration;

impl Delivery {
    fn pending(id: i64, now: DateTime<Utc>) -> Self {
        Self {
            notification_id: id,
            status: "pending".into(),
            attempts: 0,
            updated: now,
            next: zero(),
            error: String::new(),
        }
    }
    fn reserve(&mut self, now: DateTime<Utc>) {
        self.updated = now;
        self.attempts += 1;
        // Longer than the network deadline. Other processes must skip this
        // delivery until the lease expires, including after a worker crash.
        self.next = now + TimeDelta::seconds(30);
        self.error.clear();
    }
    pub(super) fn settle(&mut self, result: Report, repeat: bool) {
        self.updated = Utc::now();
        self.next = zero();
        self.error.clear();
        match result {
            Report::Accepted => self.status = "accepted".into(),
            Report::Failure(reason, transient) => {
                self.error = reason;
                if repeat && transient && self.attempts < 8 {
                    self.status = "pending".into();
                    self.next =
                        self.updated + TimeDelta::seconds((15_i64 << self.attempts).min(3600))
                } else {
                    self.status = "failed".into()
                }
            }
        }
    }
}

struct Ticket {
    settings: Settings,
    delivery: Delivery,
    body: Value,
}
impl Record {
    fn add(&mut self, events: Vec<(i64, String, Value)>, now: DateTime<Utc>) {
        for (id, name, body) in events {
            if id <= self.cursor {
                continue;
            }
            if self
                .deliveries
                .iter()
                .filter(|d| d.status == "pending")
                .count()
                >= 30
            {
                break;
            }
            self.cursor = id;
            if self.settings.scope == "reminders" && !remote::reminder(&name, &body) {
                continue;
            }
            self.push(Delivery::pending(id, now))
        }
    }
    async fn reserve(
        &mut self,
        uid: i64,
        db: &mut PgConnection,
        base: &str,
    ) -> Result<Option<Ticket>> {
        if !self.settings.enabled || self.settings.device_key.is_empty() {
            return Ok(None);
        }
        let now = Utc::now();
        let events=sqlx::query_as::<_,(i64,String,Value)>(
            "SELECT id,name,CASE WHEN name='ai.automation' THEN jsonb_build_object('kind',notification->>'kind')
             ELSE '{}'::jsonb END FROM notifications WHERE notifiable_id=$1 AND id>$2 ORDER BY id LIMIT 30"
        ).bind(uid).bind(self.cursor).fetch_all(&mut *db).await?;
        self.add(events, now);
        let mut projects = None;
        for d in self
            .deliveries
            .iter_mut()
            .filter(|d| d.status == "pending" && d.next <= now)
        {
            if d.attempts >= 8 || d.notification_id <= 0 {
                d.settle(Report::Failure("NETWORK_ERROR".into(), false), false);
                continue;
            }
            if projects.is_none() {
                projects = Some(Access::for_user(db, uid).await?.ids());
            }
            let event = sqlx::query_as::<_, (String, Value)>(
                "SELECT name,notification FROM notifications WHERE notifiable_id=$1 AND id=$2
                  AND (project_id=0 OR project_id=ANY($3))",
            )
            .bind(uid)
            .bind(d.notification_id)
            .bind(&projects)
            .fetch_optional(&mut *db)
            .await?;
            if let Some((kind, body)) = event
                && (self.settings.scope == "all" || remote::reminder(&kind, &body))
            {
                d.reserve(now);
                return Ok(Some(Ticket {
                    settings: self.settings.clone(),
                    delivery: d.clone(),
                    body: remote::message(base, &self.settings, Some((&kind, &body))),
                }));
            }
            d.status = "skipped".into();
            d.updated = now;
            d.next = zero();
        }
        Ok(None)
    }
    fn complete(&mut self, revision: i64, claim: &Delivery, result: Report) {
        let Some(d) = self.deliveries.iter_mut().find(|d| {
            d.notification_id == claim.notification_id
                && d.status == "pending"
                && d.attempts == claim.attempts
                && d.updated == claim.updated
        }) else {
            return;
        };
        if self.settings.revision == revision {
            d.settle(result, true)
        } else {
            // A destination change already invalidated every pending entry.
            // A presentation-only edit must not cause another accepted push.
            d.settle(result, false)
        }
    }
}

async fn process(app: &Application, uid: i64) -> Result<()> {
    // One account may use at most four requests per pass. Do not retain a
    // file handle, database connection, authorization guard or lock during HTTP.
    for _ in 0..4 {
        let base = app.0.public_url.clone();
        let next = access(app, uid, None, true, move |r, db| {
            Handle::current().block_on(r.reserve(uid, db, &base))
        })
        .await?;
        let Some(Ticket {
            settings,
            delivery,
            body,
        }) = next
        else {
            break;
        };
        let revision = settings.revision;
        let result = remote::send(&settings, body).await;
        access(app, uid, None, true, move |r, _| {
            r.complete(revision, &delivery, result);
            Ok(())
        })
        .await?;
    }
    Ok(())
}
impl Application {
    pub async fn start_bark(
        &self,
    ) -> std::result::Result<Option<tokio::task::JoinHandle<()>>, &'static str> {
        match std::env::var("ASTERING_JOBS_BARK") {
            Err(std::env::VarError::NotPresent) => return Ok(None),
            Ok(s) if s == "0" || s.eq_ignore_ascii_case("false") => return Ok(None),
            Ok(s) if s == "1" || s.eq_ignore_ascii_case("true") => {}
            _ => return Err("Expected ASTERING_JOBS_BARK=0 or 1"),
        }
        let app = self.clone();
        Ok(Some(tokio::spawn(async move {
            use futures_util::{StreamExt, stream};
            loop {
                match app.0.conversations.push_owners().await {
                    Ok(users) => {
                        stream::iter(users)
                            .for_each_concurrent(4, |uid| {
                                let app = app.clone();
                                async move {
                                    if process(&app, uid).await.is_err() {
                                        tracing::warn!("Bark queue unavailable for an account")
                                    }
                                }
                            })
                            .await;
                    }
                    Err(_) => tracing::warn!("Bark queue scan unavailable"),
                }
                tokio::select! {
                    _=tokio::time::sleep(Duration::from_secs(10))=>{},
                    _=app.0.pool.close_event()=>break,
                }
            }
        })))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn cursor_backpressure_claim_and_old_receipts() {
        let mut r = Record::default();
        let now = Utc::now();
        r.add(
            (1..=35)
                .map(|id| {
                    (
                        id,
                        if id == 2 {
                            "ai.automation"
                        } else {
                            "task.reminder"
                        }
                        .into(),
                        json!({}),
                    )
                })
                .collect(),
            now,
        );
        assert_eq!((r.cursor, r.deliveries.len()), (31, 30));
        r.deliveries[0].reserve(now);
        let expired = r.deliveries[0].clone();
        r.deliveries[0].reserve(now + TimeDelta::seconds(40));
        let current = r.deliveries[0].clone();
        r.complete(0, &expired, Report::Accepted);
        assert_eq!(r.deliveries[0].status, "pending");
        r.complete(0, &current, Report::Accepted);
        assert_eq!(r.deliveries[0].status, "accepted");
        r.add(vec![(32, "task.reminder".into(), json!({}))], now);
        assert_eq!(r.cursor, 32);
        assert_eq!(r.deliveries.len(), 30);
        assert_eq!(r.deliveries[0].notification_id, 3);
    }
    #[test]
    fn retry_time_is_bounded() {
        let mut d = Delivery::pending(12, Utc::now());
        for attempt in 1..=8 {
            d.reserve(Utc::now());
            d.settle(Report::Failure("HTTP_429".into(), true), true);
            if attempt == 8 {
                assert_eq!(d.status, "failed");
                break;
            }
            assert_eq!(d.status, "pending");
            assert_eq!(
                (d.next - d.updated).num_seconds(),
                (15_i64 << attempt).min(3600)
            )
        }
    }
}
