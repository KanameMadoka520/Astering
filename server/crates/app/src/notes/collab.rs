//! One document lock orders grants, writes, segment appends and actor receipts.
//! A member sees the current document and transcript, never pre-grant deltas.
use super::*;
use axum::routing::put;
use sqlx::PgConnection;
use std::collections::BTreeMap;

mod activity;
mod edit;
mod members;
mod presence;
mod splice;

pub(crate) use activity::speech;
pub(super) use activity::{announce, created};
pub(super) use edit::replace;
pub(crate) use presence::Rooms;

pub(super) fn routes() -> Router<Application> {
    Router::new()
        .route("/notes/{id}/collaboration", get(members::list))
        .route("/notes/{id}/members", put(members::change))
        .route("/notes/{id}/leave", post(members::leave))
        .route("/notes/{id}/activity", get(activity::page))
        .route("/notes/{id}/updates", get(edit::updates))
        .route("/notes/{id}/presence", post(presence::exchange))
        .layer(DefaultBodyLimit::max(16 * 1024))
        .route(
            "/notes/{id}/edits",
            post(edit::submit).layer(DefaultBodyLimit::max(10 * 1024 * 1024)),
        )
}

pub(super) async fn snapshot(
    app: &Application,
    actor: &Actor,
) -> Result<sqlx::Transaction<'static, sqlx::Postgres>> {
    let mut tx = app.0.pool.begin().await?;
    sqlx::query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ")
        .execute(&mut *tx)
        .await?;
    actor.0.revalidate(&mut tx).await?;
    Ok(tx)
}

#[derive(sqlx::FromRow)]
struct Rights {
    owner_id: i64,
    role: String,
    revision: i64,
    collab_version: i64,
    joined_revision: i64,
    joined_activity_id: i64,
}

async fn rights(db: &mut PgConnection, id: i64, actor: i64, lock: bool) -> Result<Rights> {
    if lock {
        // A waiter may have read the former membership in its first snapshot.
        // Look up the role again in a separate statement after acquiring the lock.
        sqlx::query_scalar::<_,i64>("SELECT id FROM aster_notes WHERE id=$1
            AND (owner_id=$2 OR EXISTS(SELECT FROM astering_note_members WHERE note_id=$1 AND user_id=$2)) FOR UPDATE")
            .bind(id).bind(actor).fetch_optional(&mut *db).await?.ok_or(ABSENT)?;
    }
    sqlx::query_as::<_,Rights>("SELECT n.owner_id, n.revision, n.collab_version,
        coalesce(m.joined_revision,1) joined_revision, coalesce(m.joined_activity_id,0) joined_activity_id,
        CASE WHEN n.owner_id=$2 THEN 'owner' ELSE m.role END AS role
        FROM aster_notes n LEFT JOIN astering_note_members m ON m.note_id=n.id AND m.user_id=$2
        WHERE n.id=$1 AND astering_note_role(n.id,n.owner_id,$2) IS NOT NULL")
        .bind(id).bind(actor).fetch_optional(db).await?.ok_or(ABSENT)
}

pub(crate) async fn access(
    db: &mut PgConnection,
    note_id: i64,
    user_id: i64,
    write: bool,
    lock: bool,
) -> Result<i64> {
    let scope = rights(db, note_id, user_id, lock).await?;
    if write && scope.role == "viewer" {
        return Err(Problem::denied());
    }
    Ok(scope.owner_id)
}

pub(crate) fn contributor(id: i64, name: &str, username: &str) -> Value {
    // A login can itself be an email address. No account email or profile
    // attributes are needed by a collaborator.
    let safe = |s: &str| !s.contains('@') && !s.chars().any(char::is_control);
    let username = if safe(username) { username } else { "" };
    let name = if safe(name) { name.trim() } else { "" };
    json!({"id":id,"name":name,"username":username})
}

#[derive(Default)]
struct People(BTreeMap<i64, Value>);
impl People {
    async fn load(db: &mut PgConnection, ids: Vec<i64>) -> Result<Self> {
        if ids.is_empty() {
            return Ok(Self::default());
        }
        let users = sqlx::query_as::<_, (i64, String, String)>(
            "SELECT id,coalesce(name,''),username FROM users WHERE id=ANY($1)",
        )
        .bind(ids)
        .fetch_all(db)
        .await?;
        Ok(Self(
            users
                .into_iter()
                .map(|(id, name, username)| (id, contributor(id, &name, &username)))
                .collect(),
        ))
    }
    fn get(&self, id: i64) -> Value {
        self.0
            .get(&id)
            .cloned()
            .unwrap_or_else(|| contributor(id, "", ""))
    }
}

// One bounded page and one contributor query, not one lookup per document.
pub(super) async fn decorate(db: &mut PgConnection, actor: i64, items: &mut [Value]) -> Result<()> {
    if items.is_empty() {
        return Ok(());
    }
    let ids: Vec<_> = items
        .iter()
        .filter_map(|item| item["id"].as_i64())
        .collect();
    let rows=sqlx::query_as::<_,(i64,i64,i64,i64,String,i64)>("SELECT n.id,n.owner_id,coalesce(nullif(n.last_editor_id,0),n.owner_id),n.collab_version,
        astering_note_role(n.id,n.owner_id,$1),1+(SELECT count(*) FROM astering_note_members m WHERE m.note_id=n.id)
        FROM aster_notes n WHERE n.id=ANY($2) AND astering_note_role(n.id,n.owner_id,$1) IS NOT NULL ORDER BY array_position($2,n.id)")
        .bind(actor).bind(&ids).fetch_all(&mut *db).await?;
    if items.len() != rows.len() {
        return Err(ABSENT);
    }
    let people = People::load(db, rows.iter().flat_map(|r| [r.1, r.2]).collect()).await?;
    for (item, (id, owner, editor, version, role, people_count)) in items.iter_mut().zip(rows) {
        if item["id"] != id {
            return Err(ABSENT);
        }
        item["role"] = role.into();
        item["owner"] = people.get(owner);
        item["last_editor"] = people.get(editor);
        item["shared"] = (people_count > 1).into();
        item["member_count"] = people_count.into();
        item["collab_version"] = version.into();
    }
    Ok(())
}
