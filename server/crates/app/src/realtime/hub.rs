//! PostgreSQL only fans out invalidations. Never treat a NOTIFY payload as
//! identity, authority, a session or message content. All consumer payloads
//! are loaded through the subscriber's current authorization.
use super::Signal;
use sqlx::{
    PgPool,
    postgres::{PgListener, PgPoolOptions},
};
use std::{
    collections::BTreeMap,
    sync::{Arc, Mutex},
    time::Duration,
};
use tokio::sync::{Semaphore, broadcast};

const CHANNEL: &str = "astering_live_v1";
const CAPACITY: usize = 64;
const PER_USER: usize = 16;
const DETECT: &str =
    "SELECT count(*) FROM pg_trigger WHERE tgfoid=to_regprocedure('astering_realtime_signal()')
    AND tgenabled IN ('A','O') AND (tgname,tgrelid) IN (
    ('astering_live_users','users'::regclass),
    ('astering_live_sessions','sessions'::regclass),
    ('astering_live_grants','ai_connection_shares'::regclass),
    ('astering_live_notifications','notifications'::regclass))";

#[derive(Default)]
struct Rooms {
    alive: bool,
    project_access: bool,
    users: BTreeMap<i64, broadcast::Sender<Signal>>,
}

#[derive(Clone)]
pub(crate) struct Hub {
    rooms: Arc<Mutex<Rooms>>,
    pub(super) connecting: Arc<Semaphore>,
    pub(super) capacity: Arc<Semaphore>,
}
impl Default for Hub {
    fn default() -> Self {
        Self {
            rooms: Arc::default(),
            connecting: Arc::new(Semaphore::new(128)),
            capacity: Arc::new(Semaphore::new(2048)),
        }
    }
}

pub(super) struct Membership {
    rooms: Arc<Mutex<Rooms>>,
    uid: i64,
    pub rx: Option<broadcast::Receiver<Signal>>,
}

impl Drop for Membership {
    fn drop(&mut self) {
        let mut rooms = self.rooms.lock().unwrap_or_else(|e| e.into_inner());
        // Release the receiver while still holding the registry mutex. Two
        // sessions exiting concurrently must not both see a nonempty room.
        self.rx.take();
        if let Some(tx) = rooms.users.get(&self.uid)
            && tx.receiver_count() == 0
        {
            rooms.users.remove(&self.uid);
        }
    }
}

pub(crate) struct NoteWatcher(Option<Membership>);
impl NoteWatcher {
    pub(crate) async fn changed(&mut self) {
        while let Some(rx) = self.0.as_mut().and_then(|room| room.rx.as_mut()) {
            match rx.recv().await {
                Ok(Signal::NoteMembers | Signal::Session)
                | Err(broadcast::error::RecvError::Lagged(_)) => return,
                Err(broadcast::error::RecvError::Closed) => {
                    self.0 = None;
                    return;
                }
                Ok(_) => {}
            }
        }
        // The socket also performs an independent, periodic rights check.
        std::future::pending::<()>().await;
    }
}

impl Hub {
    pub(crate) fn watch_note_members(&self, user: i64) -> NoteWatcher {
        NoteWatcher(self.join(user))
    }
    pub(crate) async fn start(&self, app: &PgPool) -> Result<(), &'static str> {
        let present: bool =
            sqlx::query_scalar("SELECT to_regprocedure('astering_realtime_signal()') IS NOT NULL")
                .fetch_one(app)
                .await
                .map_err(|_| "Cannot inspect realtime migration")?;
        if !present {
            return Ok(());
        }
        let n: i64 = sqlx::query_scalar(DETECT)
            .fetch_one(app)
            .await
            .map_err(|_| "Cannot inspect realtime triggers")?;
        if n != 4 {
            return Err("Incomplete realtime migration 0004");
        }
        let project_access = sqlx::query_scalar(crate::schema::PROJECT_ACCESS)
            .fetch_one(app)
            .await
            .map_err(|_| "Cannot inspect project access triggers")?;
        self.rooms
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .project_access = project_access;
        // Do not permanently borrow a worker slot, even in a one-connection
        // deployment. No polling and no idle per-user database connections.
        let pool = PgPoolOptions::new()
            .max_connections(1)
            .idle_timeout(None)
            .max_lifetime(None)
            .acquire_timeout(Duration::from_secs(5))
            .connect_lazy_with((*app.connect_options()).clone());
        let mut listener = PgListener::connect_with(&pool)
            .await
            .map_err(|_| "Cannot connect realtime listener")?;
        listener
            .listen(CHANNEL)
            .await
            .map_err(|_| "Cannot listen for realtime signals")?;
        listener.eager_reconnect(false);
        let app = app.clone();
        let hub = self.clone();
        self.online(true);
        tokio::spawn(async move {
            let mut delay = 1;
            loop {
                tokio::select! {
                    _=app.close_event()=>break,
                    result=listener.try_recv()=>{
                        if let Ok(Some(note))=result{
                            if let Some((uid,signal))=signal(note.payload()){hub.notify(uid,signal)}
                            continue
                        }
                    }
                }
                // A disconnected listener can miss a revocation. Force all
                // sockets to reauthenticate once LISTEN is restored.
                hub.online(false);
                tracing::warn!("Realtime database link lost. Closing subscriptions.");
                drop(listener);
                loop {
                    tokio::select! {
                        _=app.close_event()=>return,
                        _=tokio::time::sleep(Duration::from_secs(delay))=>{}
                    }
                    delay = (delay * 2).min(30);
                    if let Ok(mut next) = PgListener::connect_with(&pool).await
                        && next.listen(CHANNEL).await.is_ok()
                    {
                        next.eager_reconnect(false);
                        listener = next;
                        hub.online(true);
                        delay = 1;
                        break;
                    }
                }
            }
            hub.online(false);
        });
        Ok(())
    }
    fn online(&self, enabled: bool) {
        let mut rooms = self.rooms.lock().unwrap_or_else(|e| e.into_inner());
        rooms.alive = enabled;
        if !enabled {
            rooms.users.clear()
        }
    }
    pub(super) fn ready(&self) -> bool {
        self.rooms.lock().unwrap_or_else(|e| e.into_inner()).alive
    }
    pub(super) fn watches_project_access(&self) -> bool {
        self.rooms
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .project_access
    }
    pub(super) fn join(&self, uid: i64) -> Option<Membership> {
        let mut rooms = self.rooms.lock().unwrap_or_else(|e| e.into_inner());
        if !rooms.alive || uid <= 0 {
            return None;
        }
        let tx = rooms
            .users
            .entry(uid)
            .or_insert_with(|| broadcast::channel(CAPACITY).0);
        if tx.receiver_count() >= PER_USER {
            return None;
        }
        Some(Membership {
            rooms: self.rooms.clone(),
            uid,
            rx: Some(tx.subscribe()),
        })
    }
    pub(super) fn notify(&self, uid: i64, signal: Signal) {
        let rooms = self.rooms.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(tx) = rooms.users.get(&uid) {
            let _ = tx.send(signal);
        }
    }
}

fn signal(payload: &str) -> Option<(i64, Signal)> {
    let mut parts = payload.split(':');
    let kind = parts.next()?;
    let uid = parts.next()?.parse::<i64>().ok().filter(|n| *n > 0)?;
    let notice = match kind {
        "s" => Signal::Session,
        "a" => Signal::Connections,
        "u" => Signal::Preferences,
        "c" => Signal::ModelPreferences,
        "p" => Signal::ProjectAccess,
        "b" => Signal::Notes,
        "d" => Signal::NoteMembers,
        "n" => Signal::Notification(parts.next()?.parse::<i64>().ok().filter(|n| *n > 0)?),
        _ => return None,
    };
    parts.next().is_none().then_some((uid, notice))
}

#[cfg(test)]
mod tests {
    #[test]
    fn preferences_contain_only_valid_account_hints() {
        use super::{Signal, signal};
        assert!(matches!(signal("u:42"), Some((42, Signal::Preferences))));
        assert!(matches!(
            signal("c:17"),
            Some((17, Signal::ModelPreferences))
        ));
        for malformed in ["u:0", "u:1:private", "c:-1", "c:1:target", "c:"] {
            assert!(signal(malformed).is_none());
        }
    }

    use super::*;
    #[test]
    fn hints_never_accept_credentials_or_text() {
        assert!(matches!(signal("b:17"), Some((17, Signal::Notes))));
        assert!(matches!(signal("d:17"), Some((17, Signal::NoteMembers))));
        assert!(signal("b:17:content").is_none());
        assert!(matches!(signal("p:17"), Some((17, Signal::ProjectAccess))));
        assert!(matches!(
            signal("n:7:5"),
            Some((7, Signal::Notification(5)))
        ));
        for bad in [
            "n:7:5:body",
            "n:-5:5",
            "s:2:sid",
            "a:1:",
            "p:1:4",
            "p:0",
            "timer:1",
            "n:5:0",
        ] {
            assert!(signal(bad).is_none());
        }
    }
    #[tokio::test]
    async fn private_fanout_is_bounded_and_reconnect_starts_empty() {
        let hub = Hub::default();
        assert!(hub.join(2).is_none());
        hub.online(true);
        let mut first = hub.join(2).unwrap();
        let mut second = hub.join(3).unwrap();
        hub.notify(2, Signal::Connections);
        assert!(matches!(
            first.rx.as_mut().unwrap().recv().await,
            Ok(Signal::Connections)
        ));
        assert!(second.rx.as_mut().unwrap().try_recv().is_err());
        let rest = (1..PER_USER)
            .map(|_| hub.join(2).unwrap())
            .collect::<Vec<_>>();
        assert!(hub.join(2).is_none());
        hub.online(false);
        assert!(first.rx.as_mut().unwrap().recv().await.is_err());
        hub.online(true);
        let next = hub.join(2).unwrap();
        drop((first, second, rest));
        assert_eq!(hub.rooms.lock().unwrap().users.len(), 1);
        drop(next);
        assert_eq!(hub.rooms.lock().unwrap().users.len(), 0);
    }
}
