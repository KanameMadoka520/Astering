use super::*;

const CHANGED: Problem = Problem::Request(StatusCode::CONFLICT, 0, "note_members_changed");
const UNAVAILABLE: Problem = Problem::Request(
    StatusCode::UNPROCESSABLE_ENTITY,
    0,
    "note_member_unavailable",
);

async fn roster(db: &mut PgConnection, id: i64, scope: &Rights) -> Result<Json<Value>> {
    let rows=sqlx::query_as::<_,(i64,String,NaiveDateTime)>("SELECT owner_id AS user_id,'owner'::text AS role,created AS joined_at FROM aster_notes WHERE id=$1
        UNION ALL SELECT user_id,role,joined_at FROM astering_note_members WHERE note_id=$1")
        .bind(id).fetch_all(&mut *db).await?;
    let people = People::load(db, rows.iter().map(|r| r.0).collect()).await?;
    let mut rows = rows;
    rows.sort_unstable_by_key(|r| (r.0 != scope.owner_id, r.2, r.0));
    let members=rows.into_iter().map(|(id,role,joined)|json!({"user":people.get(id),"role":role,"joined_at":stamp(Some(joined))})).collect::<Vec<_>>();
    Ok(Json(
        json!({"version":scope.collab_version,"role":scope.role,"members":members}),
    ))
}

pub(super) async fn list(
    State(app): State<Application>,
    actor: Actor,
    Key(id): Key,
) -> Result<Json<Value>> {
    let mut tx = snapshot(&app, &actor).await?;
    let scope = rights(&mut tx, id, actor.id(), false).await?;
    let result = roster(&mut tx, id, &scope).await?;
    tx.commit().await?;
    Ok(result)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Change {
    username: String,
    user_id: Option<i64>,
    role: String,
    expected_version: i64,
}

async fn target(db: &mut PgConnection, id: i64, input: &Change) -> Result<i64> {
    let name = input.username.trim();
    if let Some(target) = input.user_id {
        // An ID is accepted only to maintain an existing grant, never to
        // enumerate people or add someone the owner hasn't named.
        return sqlx::query_scalar("SELECT m.user_id FROM astering_note_members m JOIN users u ON u.id=m.user_id
            WHERE m.note_id=$1 AND m.user_id=$2 AND ($3::text='' OR u.username=$3)
            AND ($4 OR (u.status=0 AND coalesce(u.bot_owner_id,0)=0
                AND nullif(u.deletion_scheduled_at,TIMESTAMP '0001-01-01') IS NULL)) FOR SHARE OF u")
            .bind(id).bind(target).bind(name).bind(input.role=="remove")
            .fetch_optional(db).await?.ok_or(UNAVAILABLE);
    }
    if name.is_empty()
        || name.chars().count() > 250
        || name.chars().any(char::is_control)
        || input.role == "remove"
    {
        return Err(UNAVAILABLE);
    }
    sqlx::query_scalar(
        "SELECT id FROM users WHERE username=$1 AND status=0 AND coalesce(bot_owner_id,0)=0
        AND nullif(deletion_scheduled_at,TIMESTAMP '0001-01-01') IS NULL FOR SHARE",
    )
    .bind(name)
    .fetch_optional(db)
    .await?
    .ok_or(UNAVAILABLE)
}

async fn membership(
    db: &mut PgConnection,
    id: i64,
    actor: i64,
    member: i64,
    role: &str,
    scope: &mut Rights,
) -> Result<()> {
    let current = sqlx::query_scalar::<_, String>(
        "SELECT role FROM astering_note_members WHERE note_id=$1 AND user_id=$2",
    )
    .bind(id)
    .bind(member)
    .fetch_optional(&mut *db)
    .await?;
    if current.as_deref() == Some(role) {
        return Ok(());
    }
    if current.is_none() {
        let n = sqlx::query_scalar::<_, i64>(
            "SELECT count(*) FROM astering_note_members WHERE note_id=$1",
        )
        .bind(id)
        .fetch_one(&mut *db)
        .await?;
        if n >= 49 {
            return Err(invalid("note_member_limit"));
        }
    }
    let kind = if actor == member {
        "leave"
    } else if role == "remove" {
        "revoke"
    } else {
        "grant"
    };
    let mut details = json!({"subject_id":member});
    if role != "remove" {
        details["role"] = role.into();
    }
    let event = activity::record(db, id, actor, scope.revision, kind, details).await?;
    if role == "remove" {
        sqlx::query("DELETE FROM astering_note_members WHERE note_id=$1 AND user_id=$2")
            .bind(id)
            .bind(member)
            .execute(&mut *db)
            .await?;
    } else {
        // Upgrading or downgrading an existing grant keeps its original
        // history boundary. Revoking and re-inviting creates a new boundary.
        sqlx::query("INSERT INTO astering_note_members(note_id,user_id,role,joined_revision,joined_activity_id)
            VALUES($1,$2,$3,$4,$5) ON CONFLICT(note_id,user_id) DO UPDATE SET role=excluded.role")
            .bind(id).bind(member).bind(role).bind(scope.revision).bind(event).execute(&mut *db).await?;
    }
    if role != "editor" {
        sqlx::query("DELETE FROM aster_note_organizations WHERE note_id=$1 AND owner_id=$2")
            .bind(id)
            .bind(member)
            .execute(&mut *db)
            .await?;
    }
    scope.collab_version=sqlx::query_scalar("UPDATE aster_notes SET collab_version=collab_version+1 WHERE id=$1 RETURNING collab_version")
        .bind(id).fetch_one(&mut *db).await?;
    announce(db, id, Some(member)).await
}

pub(super) async fn change(
    State(app): State<Application>,
    actor: Actor,
    Key(id): Key,
    NamedJson(input): NamedJson<Change>,
) -> Result<Json<Value>> {
    if !matches!(input.role.as_str(), "editor" | "viewer" | "remove") {
        return Err(invalid("note_invalid_member"));
    }
    let mut tx = app.0.auth.begin_authorized(&actor.0).await?;
    let mut scope = rights(&mut tx, id, actor.id(), true).await?;
    if scope.owner_id != actor.id() {
        return Err(Problem::denied());
    }
    if scope.collab_version != input.expected_version {
        return Err(CHANGED);
    }
    if input.user_id == Some(actor.id()) {
        return Err(invalid("note_invalid_member"));
    }
    let uid = target(&mut tx, id, &input).await?;
    if uid == actor.id() {
        return Err(invalid("note_invalid_member"));
    }
    membership(&mut tx, id, actor.id(), uid, &input.role, &mut scope).await?;
    let result = roster(&mut tx, id, &scope).await?;
    tx.commit().await?;
    app.0.note_rooms.forget(id, uid);
    Ok(result)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Leave {
    expected_version: i64,
}

pub(super) async fn leave(
    State(app): State<Application>,
    actor: Actor,
    Key(id): Key,
    NamedJson(input): NamedJson<Leave>,
) -> Result<StatusCode> {
    let mut tx = app.0.auth.begin_authorized(&actor.0).await?;
    let mut scope = rights(&mut tx, id, actor.id(), true).await?;
    if scope.owner_id == actor.id() {
        return Err(Problem::denied());
    }
    if scope.collab_version != input.expected_version {
        return Err(CHANGED);
    }
    membership(&mut tx, id, actor.id(), actor.id(), "remove", &mut scope).await?;
    tx.commit().await?;
    app.0.note_rooms.forget(id, actor.id());
    Ok(StatusCode::NO_CONTENT)
}
