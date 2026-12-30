//! Ephemeral positions only. The revision is required: a selection from an
//! older copy may point at unrelated text in the current document.
use super::*;
use std::sync::Mutex;
use std::time::{Duration, Instant};
use uuid::Uuid;

const TTL: Duration = Duration::from_secs(30);

#[derive(Default)]
pub(crate) struct Rooms(Mutex<BTreeMap<(i64, i64, Uuid), Cursor>>);

#[derive(Clone, Copy)]
struct Cursor {
    seen: Instant,
    membership: i64,
    revision: i64,
    editing: bool,
    range: Option<(i64, i64)>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Update {
    session: String,
    revision: i64,
    anchor: Option<i64>,
    head: Option<i64>,
    #[serde(default)]
    editing: bool,
    #[serde(default)]
    leave: bool,
}
impl Rooms {
    pub(super) fn forget(&self, id: i64, actor: i64) {
        self.0
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .retain(|(doc, user, _), _| *doc != id || *user != actor);
    }
    fn exchange(
        &self,
        id: i64,
        actor: i64,
        session: Uuid,
        scope: &Rights,
        input: Update,
    ) -> (bool, BTreeMap<i64, Cursor>) {
        let now = Instant::now();
        let mut all = self.0.lock().unwrap_or_else(|e| e.into_inner());
        all.retain(|_, c| now.saturating_duration_since(c.seen) < TTL);
        let key = (id, actor, session);
        let changed = if input.leave {
            all.remove(&key).is_some()
        } else if all.contains_key(&key)
            || (all.len() < 4096
                && all
                    .keys()
                    .filter(|(doc, user, _)| *doc == id && *user == actor)
                    .count()
                    < 4)
        {
            let cursor = Cursor {
                seen: now,
                membership: scope.collab_version,
                revision: input.revision,
                editing: scope.role != "viewer" && input.editing,
                range: if scope.role == "viewer" {
                    None
                } else {
                    input.anchor.zip(input.head)
                },
            };
            all.insert(key, cursor).is_none()
        } else {
            false
        };
        let mut peers = BTreeMap::<i64, Cursor>::new();
        for ((doc, user, _), cursor) in all.iter() {
            if *doc == id
                && *user != actor
                && cursor.membership == scope.collab_version
                && peers.get(user).is_none_or(|old| old.seen < cursor.seen)
            {
                peers.insert(*user, *cursor);
            }
        }
        (changed, peers)
    }
}

pub(super) async fn exchange(
    State(app): State<Application>,
    actor: Actor,
    Key(id): Key,
    NamedJson(input): NamedJson<Update>,
) -> Result<Json<Value>> {
    let session = Uuid::parse_str(&input.session).map_err(|_| Problem::invalid())?;
    if session.is_nil()
        || input.revision <= 0
        || input.anchor.is_some() != input.head.is_some()
        || [input.anchor, input.head]
            .into_iter()
            .flatten()
            .any(|offset| !(0..=ARTICLE as i64).contains(&offset))
    {
        return Err(Problem::invalid());
    }
    let mut tx = snapshot(&app, &actor).await?;
    let scope = rights(&mut tx, id, actor.id(), false).await?;
    let (count, shared) = sqlx::query_as::<_, (i64, bool)>(
        "SELECT segment_count,EXISTS(SELECT FROM astering_note_members WHERE note_id=$1)
        FROM aster_notes WHERE id=$1",
    )
    .bind(id)
    .fetch_one(&mut *tx)
    .await?;
    let mut peers = vec![];
    if shared {
        let (changed, online) = app
            .0
            .note_rooms
            .exchange(id, actor.id(), session, &scope, input);
        if changed {
            announce(&mut tx, id, None).await?;
        }
        if !online.is_empty() {
            let users=sqlx::query_as::<_,(i64,String,String)>("SELECT u.id,coalesce(u.name,''),u.username FROM users u
                WHERE u.id=ANY($1) AND u.status=0 AND (u.id=$2 OR EXISTS
                (SELECT FROM astering_note_members m WHERE m.note_id=$3 AND m.user_id=u.id)) ORDER BY u.id")
                .bind(online.keys().copied().collect::<Vec<_>>()).bind(scope.owner_id).bind(id)
                .fetch_all(&mut *tx).await?;
            for (uid, name, username) in users {
                if let Some(position) = online.get(&uid) {
                    let mut peer = json!({"user":contributor(uid,&name,&username),"revision":position.revision,
                        "editing":position.editing && position.seen.elapsed()<Duration::from_secs(6)});
                    if position.revision == scope.revision
                        && let Some((a, b)) = position.range
                    {
                        peer["anchor"] = a.into();
                        peer["head"] = b.into();
                    }
                    peers.push(peer);
                }
            }
        }
    }
    tx.commit().await?;
    Ok(Json(
        json!({"peers":peers,"revision":scope.revision,"version":scope.collab_version,"segment_count":count}),
    ))
}
