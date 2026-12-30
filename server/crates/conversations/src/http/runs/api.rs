use super::*;
type Actor = Extension<(Owner, Principal)>;
type ChatPath = std::result::Result<Path<String>, PathRejection>;

pub(super) fn routes() -> Router<Api> {
    Router::new()
        .route("/ai/run", post(standalone::run))
        .route("/ai/conversations/{id}/messages", post(send))
        .route("/ai/conversations/{id}/compact", post(compact::start))
        .route("/ai/conversations/{id}/stop", post(stop))
        .route("/ai/conversations/{id}/steer", post(steer))
        .route("/ai/conversations/{id}/review", post(review))
        .route("/ai/conversations/{id}/events", get(events))
        .layer(DefaultBodyLimit::max(384 * 1024))
}

async fn send(
    State(api): State<Api>,
    actor: Actor,
    path: ChatPath,
    headers: HeaderMap,
    body: Body<Value>,
) -> Response {
    let (Some(id), Ok(NamedJson(raw))) = (resources::id_of(path), body) else {
        return api.invalid();
    };
    let fp = resources::attachments::fingerprint(raw.to_string().as_bytes());
    let (Ok(mut input), Some(expected)) =
        (Request::parse(raw), precondition::Scope::read(&headers))
    else {
        return api.invalid();
    };
    input.expected = expected;
    let Extension((owner, _)) = &actor;
    if let Err(error) = owned_chat(&api, *owner, id).await {
        return api.error(error);
    }
    start(api, actor, id, Command::New(Box::new(input), fp)).await
}
async fn review(
    State(api): State<Api>,
    actor: Actor,
    path: ChatPath,
    body: Body<Review>,
) -> Response {
    let (Some(id), Ok(NamedJson(input))) = (resources::id_of(path), body) else {
        return api.invalid();
    };
    if !matches!(
        input.decision.as_str(),
        "approve" | "reject" | "edit" | "answer" | "continue" | "retry"
    ) || input.arguments.chars().count() > 64_000
        || input.answer.chars().count() > 12_000
    {
        return api.invalid();
    }
    start(api, actor, id, Command::Review(input)).await
}
enum Command {
    New(Box<Request>, String),
    Review(Review),
}

async fn start(api: Api, actor: Actor, id: Uuid, command: Command) -> Response {
    dispatch(api, actor, id, command, None).await
}
type WorkerHandle = (Arc<Slot>, tokio::task::JoinHandle<()>);
pub(in crate::http) async fn automated(
    api: Api,
    owner: Owner,
    principal: Principal,
    id: Uuid,
    input: Value,
    deadline: tokio::time::Instant,
) -> Result<String> {
    if !principal.is_automation() || principal.user_id.get() != owner.0 {
        return Err(Error::Forbidden);
    }
    let hash = resources::attachments::fingerprint(input.to_string().as_bytes());
    let command = Command::New(Box::new(Request::parse(input)?), hash);
    let (sender, receiver) = tokio::sync::oneshot::channel();
    let response = dispatch(
        api,
        Extension((owner, principal)),
        id,
        command,
        Some(sender),
    )
    .await;
    if !response.status().is_success() {
        return Err(Error::Changed);
    }
    let (slot, mut job) = receiver.await.map_err(|_| Error::Unknown)?;
    if tokio::time::timeout_at(deadline, &mut job).await.is_err() {
        // Cancel only the admitted execution, never a later human continuation.
        slot.cancel.cancel();
        let _ = tokio::time::timeout(std::time::Duration::from_secs(30), job).await;
        return Ok("timeout".into());
    }
    let status = slot
        .turn
        .lock()
        .as_ref()
        .and_then(|v| v.get("status")?.as_str().map(str::to_owned))
        .ok_or(Error::Unknown)?;
    Ok(status)
}
async fn dispatch(
    api: Api,
    Extension((owner, actor)): Actor,
    id: Uuid,
    mut command: Command,
    automation: Option<tokio::sync::oneshot::Sender<WorkerHandle>>,
) -> Response {
    let bindings = if let Command::New(input, _) = &mut command {
        match revisions(&api, &actor, input).await {
            Ok(grants) => grants,
            Err(_) => return api.failure(StatusCode::BAD_REQUEST, "mcp_connection_unavailable"),
        }
    } else {
        Default::default()
    };
    let mut profile = ProfileVersion::default();
    let key = match &mut command {
        Command::New(input, _) => {
            // New child grants require direct user action in a durable chat.
            // Neither old saved profiles nor unattended jobs may grant them.
            if !input.subagent_access.empty()
                && (actor.is_automation()
                    || input.expected.profile.settings.is_none()
                    || (!input.subagent_access.mcp_server_ids.is_empty()
                        && input.expected.servers.is_none()))
            {
                return api.invalid();
            }
            if let Some(selected) = input.expected.servers.take()
                && selected != bindings
            {
                return api.failure(StatusCode::CONFLICT, "mcp_selection_changed");
            }
            profile = std::mem::take(&mut input.expected.profile);
            input.options.connection_id.clone()
        }
        Command::Review(input) => {
            let turn_id = input.turn_id;
            let key = api
                .directory
                .job(&api.directory.0.readers, move |inner, _| {
                    let raw = inner.files(owner)?.load_record(id)?.1;
                    recovery::model_key(&Document::parse(&raw)?, turn_id)
                })
                .await;
            match key {
                Ok(key) => key,
                Err(e) => return api.error(e),
            }
        }
    };
    let (selection, zone) = match api.select_for_run(actor.clone(), key, profile).await {
        Ok(s) => s,
        Err(Error::Changed) => return api.failure(StatusCode::CONFLICT, "ai_selection_changed"),
        Err(_) => return api.failure(StatusCode::BAD_REQUEST, "connection_unavailable"),
    };
    if selection.search.is_none()
        && matches!(&command,Command::New(input,_) if input.options.search_mode==astering_agent_runtime::Search::Required)
    {
        return api.failure(
            StatusCode::UNPROCESSABLE_ENTITY,
            "search_required_unavailable",
        );
    }
    let access = api.access(actor.clone());

    let permit = match api.directory.0.writers.for_actor(&actor).await {
        Ok(p) => p,
        Err(e) => return api.error(e),
    };
    let copy = api.clone();
    let result = api
        .directory
        .dispatch(permit, move |inner, cancel| {
            let account = inner.account(owner);
            let _shared = account.lifecycle.read();
            let writer = account.writer(id);
            let _guard = writer.lock();
            let files = inner.files(owner)?;
            let (stamp, raw) = files.load_record(id)?;
            if let Command::New(input, fp) = &command
                && document::duplicate(&raw, id, input, fp)?
            {
                let active = inner.live.get(owner, id);
                let mut out =
                    Conversation::from_record(&Record::parse(&raw, id, active.is_some())?, &raw)?;
                if let Some(slot) = active {
                    slot.overlay(&mut out)
                } else {
                    recovery::describe(owner, id, &raw, &mut out);
                }
                out.decorate(&files, stamp.size(), &access.drive(out.drive_ids())?)?;
                return Ok(out);
            }
            let lease = worker::Lease::claim(copy, owner, id, actor.clone())?;
            let mut doc = Document::parse(&raw)?;
            lease.slot.load_credentials(&doc)?;
            let append = matches!(command, Command::New(..));
            let source = document::Source {
                inner,
                id,
                selection: &selection,
                zone,
                access: &access,
                files: &files,
                raw: &raw,
            };
            let (turn, mut engine) = match command {
                Command::New(input, fp) => source.start(&mut doc, *input, fp, &lease)?,
                Command::Review(input) => {
                    let mut turn = doc.last()?;
                    let state = recovery::review(&source, owner, &doc, &mut turn, &input)?;
                    turn["status"] = "running".into();
                    turn["finished"] = Value::Null;
                    turn["result"] = state.result.clone();
                    (turn, state)
                }
            };
            if append {
                engine.mcp_revisions = bindings;
            }
            doc.update(&turn, &engine, append)?;
            let bytes = doc.encode()?;
            let record = Record::parse(&bytes, id, true)?;
            let mut out = Conversation::from_record(&record, &bytes)?;
            out.decorate(
                &files,
                (bytes.len() + crate::storage::OVERHEAD) as u64,
                &access.drive(out.drive_ids())?,
            )?;
            account.replace(&files, stamp, &record, bytes, cancel, || access.guard())?;
            lease.slot.set(turn.clone());
            if let Some(last) = out.turns.last_mut() {
                lease.slot.identify(last);
            }
            // The task owns its lifecycle from durable admission onward. Dropping
            // an HTTP response or event subscriber must never cancel the run.
            let watch = lease.slot.clone();
            let job = inner.active.spawn(
                worker::Worker {
                    lease,
                    engine,
                    turn,
                }
                .run(),
            );
            if let Some(sender) = automation {
                let _ = sender.send((watch, job));
            }
            Ok(out)
        })
        .await;
    match result {
        Ok(out) => api.created("Conversation", out),
        Err(e) => api.error(e),
    }
}
async fn stop(
    State(api): State<Api>,
    Extension((owner, actor)): Actor,
    path: ChatPath,
    headers: HeaderMap,
) -> Response {
    let (Some(id), Some(target)) = (resources::id_of(path), precondition::Stop::read(&headers))
    else {
        return api.invalid();
    };
    let access = api.access(actor);
    // Stopping a live run should not wait behind provider I/O. If admission was
    // racing us, check the slot again under this conversation's writer lock.
    if !target.paused()
        && let Some(slot) = api.directory.0.live.get(owner, id)
    {
        return match target.cancel(&slot) {
            Ok(()) => StatusCode::CREATED.into_response(),
            Err(error) => api.error(error),
        };
    }
    let result = api
        .directory
        .job(&api.directory.0.writers, move |inner, cancel| {
            let account = inner.account(owner);
            let _shared = account.lifecycle.read();
            let writer = account.writer(id);
            let _guard = writer.lock();
            cancel.check()?;
            // A paused turn can still have a lease while a provider closes.
            // Its durable checkpoint under this writer is authoritative.
            if !target.paused()
                && let Some(slot) = inner.live.get(owner, id)
            {
                let _auth = access.guard()?;
                return target.cancel(&slot);
            }
            let files = inner.files(owner)?;
            let (stamp, raw) = files.load_record(id)?;
            Record::from_bytes(&raw, id)?;
            let mut doc = Document::parse(&raw)?;
            if doc.stop_paused(&target)? {
                let bytes = doc.encode()?;
                let record = Record::from_bytes(&bytes, id)?;
                account.replace(&files, stamp, &record, bytes, cancel, || access.guard())?;
            }
            Ok(())
        })
        .await;
    match result {
        Ok(()) => StatusCode::CREATED.into_response(),
        Err(e) => api.error(e),
    }
}
#[derive(Deserialize)]
struct Steering {
    turn_id: Uuid,
    request_id: Uuid,
    message: String,
}
async fn steer(
    State(api): State<Api>,
    Extension((owner, principal)): Actor,
    path: ChatPath,
    body: Body<Steering>,
) -> Response {
    let (Some(id), Ok(NamedJson(input))) = (resources::id_of(path), body) else {
        return api.invalid();
    };
    if input.message.trim().is_empty() || input.message.chars().count() > 64_000 {
        return api.invalid();
    }
    let live = api.directory.0.live.get(owner, id);
    let access = api.access(principal.clone());
    let queue = if let Some(slot) = live.as_ref() {
        Some(slot.queue.clone().lock_owned().await)
    } else {
        None
    };
    // Keep ownership of the queue guard in the write job. If the initiating
    // browser disconnects during commit, the worker still receives the
    // durably recorded message before its next checkpoint.
    let result = api
        .directory
        .job(&api.directory.0.writers, move |inner, cancel| {
            let account = inner.account(owner);
            let _shared = account.lifecycle.read();
            let writer = account.writer(id);
            let _guard = writer.lock();
            let files = inner.files(owner)?;
            let (stamp, raw) = files.load_record(id)?;
            let mut doc = Document::parse(&raw)?;
            let mut turns = doc.turns()?;
            let key = input.request_id.to_string();
            let turn_id = input.turn_id.to_string();
            for raw in &turns {
                let turn: ChatTurn = serde_json::from_str(raw.get())?;
                if turn.request_id == key {
                    return Err(Error::Changed);
                }
                if let Some(found) = turn.steering.iter().find(|row| row.request_id == key) {
                    return if turn.id == turn_id && found.message == input.message {
                        Ok(())
                    } else {
                        Err(Error::Changed)
                    };
                }
            }
            let (Some(slot), Some(mut queue)) = (live, queue) else {
                return Err(Error::Changed);
            };
            let mut turn = doc.last()?;
            if slot.cancel.is_cancelled()
                || !inner
                    .live
                    .get(owner, id)
                    .is_some_and(|s| Arc::ptr_eq(&s, &slot))
                || turn["status"] != "running"
                || turn["id"] != turn_id
            {
                return Err(Error::Changed);
            }
            let receipt = json!({
                "id":Uuid::new_v4(),
                "turn_id":input.turn_id,
                "request_id":input.request_id,
                "message":input.message,
                "created":now(),
                "status":"pending"
            });
            if turn["steering"].is_null() {
                turn["steering"] = json!([])
            }
            turn["steering"]
                .as_array_mut()
                .ok_or(Error::Changed)?
                .push(receipt.clone());
            *turns.last_mut().ok_or(Error::Changed)? = serde_json::value::to_raw_value(&turn)?;
            doc.set("turns", turns)?;
            let bytes = doc.encode()?;
            let record = Record::parse(&bytes, id, true)?;
            account.replace(&files, stamp, &record, bytes, cancel, || access.guard())?;
            queue.push(receipt);
            if let Some(overlay) = slot.turn.lock().as_mut() {
                overlay["steering"] = turn["steering"].take();
            }
            slot.changed();
            Ok(())
        })
        .await;
    if let Err(e) = result {
        return api.error(e);
    }
    let mut reply = resources::detail(
        State(api),
        Extension((owner, principal)),
        Ok(Path(id.to_string())),
    )
    .await;
    if reply.status() == StatusCode::OK {
        *reply.status_mut() = StatusCode::CREATED;
    }
    reply
}

async fn snapshot(api: &Api, owner: Owner, id: Uuid) -> Result<Value> {
    api.directory
        .job(&api.directory.0.readers, move |inner, cancel| {
            let account = inner.account(owner);
            let writer = account.writer(id);
            let _guard = writer.lock();
            let (stamp, raw) = inner.files(owner)?.load_record(id)?;
            let slot = inner.live.get(owner, id);
            let record = Record::parse(&raw, id, slot.is_some())?;
            let mut chat = Conversation::from_record(&record, &raw)?;
            if let Some(slot) = slot {
                slot.overlay(&mut chat)
            } else {
                recovery::describe(owner, id, &raw, &mut chat);
            }
            cancel.check()?;
            if stamp != inner.files(owner)?.stamp(id)? {
                return Err(Error::Changed);
            }
            Ok(json!({
                "turn":chat.turns.last(),
                "compactions":chat.compactions,
                "compacting":chat.compacting,
                "compact_error":chat.compact_error,
                "compact_text":chat.compact_text,
                "compact_progress":chat.compact_progress,
                "latest_reply_id":chat.latest_reply_id,
                "unread":chat.unread
            }))
        })
        .await
}

// A live snapshot can be taken from memory. Reload the durable snapshot on
// completion, interruption, or a switch to another turn.
pub(super) fn live_snapshot(slot: &Slot, previous: &Value) -> Option<Value> {
    if let Some(active) = slot.compact.lock().as_ref() {
        let mut next = previous.clone();
        next["compact_progress"] = active["compact_progress"].clone();
        next["compact_text"] = active["compact_text"].clone();
        next["compacting"] = true.into();
        return Some(next);
    }
    let raw = slot.turn.lock().clone()?;
    if raw["status"] != "running" || raw["id"] != previous["turn"]["id"] {
        return None;
    }
    let mut turn = serde_json::from_value::<ChatTurn>(raw).ok()?;
    slot.identify(&mut turn);
    Some(json!({
        "turn":turn,
        "compactions":previous["compactions"],
        "compacting":false,
        "latest_reply_id":previous["latest_reply_id"],
        "unread":previous["unread"]
    }))
}

async fn events(
    State(api): State<Api>,
    Extension((owner, actor)): Actor,
    path: ChatPath,
    headers: HeaderMap,
) -> Response {
    let Some(id) = resources::id_of(path) else {
        return api.invalid();
    };
    let mut value = match snapshot(&api, owner, id).await {
        Ok(v) => v,
        Err(e) => return api.error(e),
    };
    let delta = headers
        .get("accept")
        .and_then(|v| v.to_str().ok())
        .is_some_and(events::accepts);
    let stream = async_stream::stream! {
        let deadline = tokio::time::Instant::now() + Duration::from_secs(25);
        let mut revision = 0u64;
        let mut seen = 0;
        let mut previous = Value::Null;
        loop {
            if previous != value {
                if api.identity.begin_authorized(&actor).await.is_err() { break }
                revision += 1;
                let (name, data) = events::frame(delta, revision, &previous, &value);
                let Ok(event) = Event::default().event(name).json_data(data) else { break };
                yield Ok::<_, std::convert::Infallible>(event);
            }
            if value["turn"]["status"] != "running" && value["compacting"] != true { break }
            previous = value;
            loop {
                tokio::time::sleep(Duration::from_millis(120)).await;
                if tokio::time::Instant::now() >= deadline { return }
                if let Some(slot) = api.directory.0.live.get(owner, id) {
                    let current = slot.sequence.load(std::sync::atomic::Ordering::Acquire);
                    if current == seen { continue }
                    seen = current;
                    if let Some(next) = live_snapshot(&slot, &previous) {
                        value = next;
                        break
                    }
                }
                let Ok(fresh) = snapshot(&api, owner, id).await else { return };
                value = fresh;
                break
            }
        }
    };
    let mut response = Sse::new(stream).into_response();
    response
        .headers_mut()
        .insert("x-accel-buffering", "no".parse().unwrap());
    response
        .headers_mut()
        .insert("cache-control", "no-store, no-transform".parse().unwrap());
    response
}
