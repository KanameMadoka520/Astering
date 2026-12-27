//! Request-scoped /ai/run. Keep its replay table separate from chat history.
//! One active legacy command per account. Other conversations remain available.
use super::*;
mod durable;
use crate::detail::wire::RunResult;
use crate::storage::commands::{Admission, MAX_ENTRIES, TTL};
use axum::body::Bytes;
use axum::http::header;
use worker::{Lease, Worker};

type Key = (i64, String);

#[derive(Clone, Default)]
pub(in crate::http) struct Ledger(Arc<Mutex<HashMap<Key, Entry>>>);
struct Entry {
    fingerprint: String,
    expires: Option<Instant>,
    known: bool,
}
struct Ticket {
    ledger: Ledger,
    key: Key,
    started: bool,
    done: bool,
}
impl Drop for Ticket {
    fn drop(&mut self) {
        if self.done {
            return;
        }
        if self.started {
            // A panic after dispatch may mean a mutation happened. Refuse a
            // duplicate in that case, even if the receipt was not returned.
            self.finish(false);
        } else {
            self.ledger.0.lock().remove(&self.key);
        }
    }
}
enum Reservation {
    Start(Ticket),
    Replay,
}
impl Ledger {
    fn admit(&self, owner: Owner, id: &str, fingerprint: String) -> Result<Reservation> {
        let now = Instant::now();
        // Keep only hashes, timestamps and status in this bounded map.
        // Entries are expired lazily, without one timer per request.
        let key = (owner.0, resources::attachments::fingerprint(id.as_bytes()));
        let mut entries = self.0.lock();
        entries.retain(|_, v| v.expires.is_none_or(|t| t > now));
        if let Some(entry) = entries.get(&key) {
            if entry.fingerprint != fingerprint || entry.expires.is_none() {
                return Err(Error::Changed);
            }
            return entry
                .known
                .then_some(Reservation::Replay)
                .ok_or(Error::Unknown);
        }
        if entries.len() >= MAX_ENTRIES
            || entries
                .iter()
                .any(|(k, v)| k.0 == owner.0 && v.expires.is_none())
        {
            return Err(Error::Busy);
        }
        entries.insert(
            key.clone(),
            Entry {
                fingerprint,
                expires: None,
                known: false,
            },
        );
        Ok(Reservation::Start(Ticket {
            ledger: self.clone(),
            key,
            started: false,
            done: false,
        }))
    }
}
impl Ticket {
    fn finish(&mut self, known: bool) {
        self.retain(known, TTL);
    }
    // A replay after restarting the service protects against a later missing
    // file too. Reuse its original expiration without extending the window.
    fn retain(&mut self, known: bool, lifetime: Duration) {
        let expires = Instant::now() + lifetime;
        let mut cache = self.ledger.0.lock();
        if let Some(entry) = cache.get_mut(&self.key) {
            entry.expires = Some(expires);
            entry.known = known;
        }
        self.done = true;
    }
}
fn encode(value: RunResult, schema: String) -> Result<Bytes> {
    let mut data = serde_json::to_value(value)?;
    data["$schema"] = schema.into();
    Ok(Bytes::from(serde_json::to_vec(&data)?))
}
fn response(bytes: Bytes) -> Response {
    ([(header::CONTENT_TYPE, "application/json")], bytes).into_response()
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Turn {
    role: String,
    content: String,
}

pub(super) async fn run(
    State(api): State<Api>,
    Extension((owner, actor)): Extension<(Owner, Principal)>,
    headers: HeaderMap,
    input: std::result::Result<Json<Value>, JsonRejection>,
) -> Response {
    let Ok(Json(raw)) = input else {
        return api.invalid();
    };
    let fp = resources::attachments::fingerprint(raw.to_string().as_bytes());
    let Ok(mut input) = Request::parse(raw) else {
        return api.invalid();
    };
    if !input.subagent_access.empty() {
        return api.invalid();
    }
    if !input.attachment_ids.is_empty() {
        return api.error(Error::InvalidAttachment);
    }
    let Ok(bindings) = revisions(&api, &actor, &mut input).await else {
        return api.failure(StatusCode::BAD_REQUEST, "mcp_connection_unavailable");
    };
    let mut history = Vec::new();
    for row in input.history {
        let Ok(item) = serde_json::from_value::<Turn>(row) else {
            return api.invalid();
        };
        if !matches!(item.role.as_str(), "user" | "assistant")
            || item.content.chars().count() > 12000
        {
            return api.invalid();
        }
        history.push(Message::new(&item.role, item.content));
    }
    let model = match api
        .select_for_run(
            actor.clone(),
            input.options.connection_id.clone(),
            ProfileVersion::default(),
        )
        .await
    {
        Ok(s) => Some(s),
        Err(Error::NoAssistant) if input.options.connection_id.is_empty() => None,
        Err(_) => return api.failure(StatusCode::BAD_REQUEST, "connection_unavailable"),
    };
    if input.options.search_mode == astering_agent_runtime::Search::Required
        && model
            .as_ref()
            .is_some_and(|(selection, _)| selection.search.is_none())
    {
        return api.failure(
            StatusCode::UNPROCESSABLE_ENTITY,
            "search_required_unavailable",
        );
    }
    // A replay must match the authenticated session and the same resolved
    // connection. A later default-model change cannot cause redispatch.
    let schema = api.identity.schema("RunResult");
    let fingerprint = resources::attachments::fingerprint(
        &serde_json::to_vec(&(
            fp,
            actor.session_id(),
            &schema,
            &bindings,
            model.as_ref().map(|(selection, _)| {
                (
                    &selection.id,
                    selection.destination.as_ref(),
                    selection.provider.protocol(),
                    selection.provider.model(),
                )
            }),
        ))
        .expect("strings"),
    );
    let mut ticket = match api
        .commands
        .admit(owner, &input.request_id, fingerprint.clone())
    {
        Ok(Reservation::Replay) => {
            return match durable::replay(&api, &actor, owner, input.request_id, fingerprint).await {
                Ok(data) => response(data.into()),
                Err(error) => api.error(error),
            };
        }
        Ok(Reservation::Start(t)) => t,
        Err(e) => return api.error(e),
    };
    let Some((selection, zone)) = model else {
        // .81 returns a RunResult for an unconfigured account. Keep that
        // response idempotent and visibly unsuccessful. A later selection
        // changes the fingerprint, so an old retry cannot run tools.
        let zh = headers
            .get(header::ACCEPT_LANGUAGE)
            .and_then(|value| value.to_str().ok())
            .and_then(|v| v.split([',', ';', '-']).next())
            .is_some_and(|lang| lang.trim().eq_ignore_ascii_case("zh"));
        let prompt = if zh {
            "请先在 AI 与语音设置中选择对应模型"
        } else {
            "Choose a model for this feature in AI and voice settings first."
        };
        let result = RunResult {
            reply: prompt.into(),
            error: prompt.into(),
            error_code: "CONNECTION_UNAVAILABLE".into(),
            stage: "configuration".into(),
            ..Default::default()
        };
        let Ok(wire) = encode(result, schema) else {
            return api.error(Error::Unknown);
        };
        return match durable::admit(
            &api,
            &actor,
            owner,
            input.request_id,
            fingerprint,
            Some(wire.clone()),
        )
        .await
        {
            Ok(Admission::Replay(bytes, remaining)) => {
                ticket.retain(true, remaining);
                response(bytes.into())
            }
            Ok(Admission::Stored) => {
                ticket.finish(true);
                response(wire)
            }
            Ok(Admission::Launch(_)) => api.error(Error::Unknown),
            Err(error) => api.error(error),
        };
    };
    let lease = match Lease::claim(api.clone(), owner, Uuid::new_v4(), actor.clone()) {
        Ok(l) => l,
        Err(e) => return api.error(e),
    };
    input.options.connection_id = selection.id;
    let mut engine = Engine::new_at(
        input.options,
        &selection.provider,
        selection.persona,
        history,
        Message::new("user", input.message),
        &input.page_context,
        Some(anchor(chrono::Utc::now(), zone)),
    );
    engine.mcp_revisions = bindings;
    let worker = Worker {
        lease,
        engine,
        turn: json!({}),
    };
    let service = api.clone();
    // Admission and execution belong to one worker. A dropped connection
    // must not strand a reservation in between these two operations.
    let handle = tokio::spawn(async move {
        let journal =
            match durable::admit(&service, &actor, owner, input.request_id, fingerprint, None)
                .await?
            {
                Admission::Replay(bytes, remaining) => {
                    ticket.retain(true, remaining);
                    return Ok(Bytes::from(bytes));
                }
                Admission::Launch(fence) => fence,
                Admission::Stored => return Err(Error::Unknown),
            };
        ticket.started = true;
        let raw = worker.transient().await.map_err(|_| Error::Unknown)?;
        let result = serde_json::from_value(raw).map_err(|_| Error::Unknown)?;
        let wire = encode(result, schema).map_err(|_| Error::Unknown)?;
        durable::finish(&service, actor, owner, journal, wire.clone())
            .await
            .map_err(|_| Error::Unknown)?;
        ticket.finish(true);
        Ok::<_, Error>(wire)
    });
    match handle.await {
        Ok(Ok(bytes)) => response(bytes),
        Ok(Err(error)) => api.error(error),
        Err(_) => api.error(Error::Unknown),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn reservations_are_scoped_bounded_and_fail_closed() {
        let ledger = Ledger::default();
        let admit = |id: &str, user| ledger.admit(Owner(user), id, "same".into());
        let Ok(Reservation::Start(ticket)) = admit("A", 1) else {
            panic!()
        };
        assert!(matches!(admit("A", 1), Err(Error::Changed)));
        assert!(matches!(admit("B", 1), Err(Error::Busy)));
        assert!(matches!(admit("A", 2), Ok(Reservation::Start(_))));
        // Admission failure before dispatch allows an immediate retry.
        drop(ticket);
        let Ok(Reservation::Start(mut ticket)) = admit("A", 1) else {
            panic!()
        };
        ticket.started = true;
        drop(ticket);
        assert!(matches!(admit("A", 1), Err(Error::Unknown)));
        ledger
            .0
            .lock()
            .values_mut()
            .for_each(|e| e.expires = Some(Instant::now()));
        let Ok(Reservation::Start(mut ticket)) = admit("A", 1) else {
            panic!()
        };
        ticket.finish(true);
        assert!(matches!(admit("A", 1), Ok(Reservation::Replay)));
        assert!(matches!(
            ledger.admit(Owner(1), "A", "changed".into()),
            Err(Error::Changed)
        ));
        for _ in 1..MAX_ENTRIES {
            let Ok(Reservation::Start(mut t)) = admit(&Uuid::new_v4().to_string(), 1) else {
                panic!()
            };
            t.finish(false)
        }
        assert!(matches!(admit("another", 3), Err(Error::Busy)));
    }
}
