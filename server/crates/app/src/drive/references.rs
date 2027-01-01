use super::*;
use astering_conversations::{DriveUsage, Error, Owner, Uuid};
use std::collections::BTreeMap;

const UNREADABLE: Problem = Problem::Request(StatusCode::CONFLICT, 0, "drive_chat_unreadable");

pub(super) async fn legacy_chat(
    State(app): State<Application>,
    actor: Actor,
) -> Result<Json<Value>> {
    let owner = Owner::new(actor.id()).map_err(|_| Problem::denied())?;
    let page = app
        .0
        .conversations
        .legacy_chat_files(owner)
        .await
        .map_err(|_| UNREADABLE)?;
    app.0
        .auth
        .begin_authorized(&actor.0)
        .await?
        .commit()
        .await?;
    Ok(app.envelope("DriveLegacyChatPage", json!(page)))
}

// Always use the same set for filtering, reversible trash and final purge.
// It includes hidden, historical, pending and soft-deleted objects. Do not
// join to the viewer's grants here. Every source is indexed by file ID.
pub(super) const HOLDERS: &str = "SELECT file_id FROM task_attachments
    UNION ALL SELECT background_file_id FROM projects WHERE background_file_id>0
    UNION ALL SELECT avatar_file_id FROM users WHERE avatar_file_id>0
    UNION ALL SELECT export_file_id FROM users WHERE export_file_id>0
    UNION ALL SELECT file_id FROM compass_entry_media
    UNION ALL SELECT file_id FROM compass_media
    UNION ALL SELECT background_file_id FROM compass_spaces WHERE background_file_id>0
    UNION ALL SELECT file_id FROM project_version_file_refs
    UNION ALL SELECT file_id FROM astering_wellness_photos
    UNION ALL SELECT upload_file_id FROM migration_status WHERE upload_file_id>0
    UNION ALL SELECT file_id FROM drive_chat_refs";

pub(super) async fn used(db: &mut PgConnection, id: i64) -> Result<bool> {
    Ok(sqlx::query_scalar(const_str::concat!(
        "SELECT EXISTS(SELECT FROM (",
        HOLDERS,
        ") h WHERE h.file_id=$1)"
    ))
    .bind(id)
    .fetch_one(db)
    .await?)
}

pub(super) async fn linked_chats(app: &Application, actor: &Actor) -> Result<Vec<i64>> {
    let owner = Owner::new(actor.id()).map_err(|_| Problem::denied())?;
    app.0
        .conversations
        .drive_linked_ids(owner)
        .await
        .map_err(|_| UNREADABLE)
}

pub(super) async fn check_chats(app: &Application, actor: &Actor, id: i64) -> Result<bool> {
    let owner = Owner::new(actor.id()).map_err(|_| Problem::denied())?;
    let found = app
        .0
        .conversations
        .drive_references(owner, id)
        .await
        .map_err(|_| UNREADABLE)?;
    let live = reconcile(
        app,
        actor,
        id,
        found.iter().map(|use_at| use_at.id).collect(),
    )
    .await?;
    Ok(!found.is_empty() || !live.is_empty())
}

async fn reconcile(
    app: &Application,
    actor: &Actor,
    id: i64,
    found: Vec<Uuid>,
) -> Result<Vec<DriveUsage>> {
    app.0
        .conversations
        .reconcile_drive_pins(app.0.auth.clone(), actor.0.clone(), id, found)
        .await
        .map_err(|error| match error {
            Error::Forbidden => Problem::denied(),
            Error::Missing => MISSING,
            _ => UNREADABLE,
        })
}

fn restricted(kind: &str) -> Value {
    json!({"kind":kind,"title":"","url":"","restricted":true})
}

// Only an active use can link to the journal. Keep personal notes and food
// descriptions out of Drive, even when building a link for the owner.
pub(super) const MEAL_LINK: &str = "to_char(we.local_day,'YYYY-MM-DD')||' · #'||we.id,
    '/wellness?day='||to_char(we.local_day,'YYYY-MM-DD')||'&entry='||we.id";

// A page of old originals and the detailed inspector must apply the same
// visibility rules. The list returns only coarse, current use, never titles.
const LINKS: &str = const_str::concat!("WITH rights AS (SELECT project_id FROM (",astering_project_core::GRANTS,") AS access(project_id,level)
        WHERE level BETWEEN 0 AND 2), spaces AS (
          SELECT s.id,s.title,s.background_file_id,CASE WHEN s.team_id>0 THEN EXISTS(
             SELECT FROM team_members m JOIN teams t ON t.id=m.team_id WHERE t.id=s.team_id AND m.user_id=$1)
            ELSE s.owner_id=$1 END AS visible
          FROM compass_spaces s WHERE s.background_file_id=ANY($2) OR s.id IN(SELECT space_id FROM compass_entry_media WHERE file_id=ANY($2))
        ), links AS (
          SELECT a.file_id,CASE WHEN t.cover_image_attachment_id=a.id AND r.project_id IS NOT NULL AND t.deleted_at IS NULL
              THEN 'task_cover' ELSE 'attachment' END AS kind,
             t.title,'/tasks/'||t.id AS url,t.deleted_at IS NULL AND r.project_id IS NOT NULL AS visible
          FROM task_attachments a LEFT JOIN tasks t ON t.id=a.task_id LEFT JOIN rights r ON r.project_id=t.project_id
          WHERE a.file_id=ANY($2)
          UNION ALL SELECT p.background_file_id,'project_cover',p.title,'/projects/'||p.id,r.project_id IS NOT NULL
              FROM projects p LEFT JOIN rights r ON r.project_id=p.id WHERE p.background_file_id=ANY($2)
          UNION ALL SELECT avatar_file_id,'avatar',username,'/user/settings/avatar',id=$1 FROM users WHERE avatar_file_id=ANY($2)
          UNION ALL SELECT wp.file_id,'wellness',",MEAL_LINK,", we.owner_id=$1
              FROM astering_wellness_photos wp JOIN astering_wellness_entries we ON we.id=wp.entry_id
              WHERE wp.file_id=ANY($2)
          UNION ALL SELECT m.file_id,CASE WHEN NOT m.current THEN 'compass_history' WHEN e.state='trashed'
                 THEN 'compass_trash' ELSE 'compass_entry' END,e.title,
                 '/compass/entries/'||e.id||CASE WHEN m.current THEN '' ELSE '/history' END,s.visible
              FROM compass_entry_media m LEFT JOIN compass_entries e ON e.id=m.entry_id AND e.space_id=m.space_id
              LEFT JOIN spaces s ON s.id=e.space_id WHERE m.file_id=ANY($2) AND
                  (NOT EXISTS(SELECT FROM astering_compass_audiences acl WHERE acl.entry_id=e.id)
                      OR s.visible AND astering_compass_entry_visible(e.id,e.created_by_id,$1))
          UNION ALL SELECT background_file_id,'compass_background',title,'/compass/spaces/'||id||'/settings',visible
              FROM spaces WHERE background_file_id=ANY($2)
          UNION ALL SELECT f.file_id,'project_history',p.title||' · '||v.name,'/projects/'||p.id||'/versions?version='||v.id,
               r.project_id IS NOT NULL AND v.id IS NOT NULL
              FROM project_version_file_refs f LEFT JOIN project_versions v ON v.id=f.version_id AND v.project_id=f.project_id
              LEFT JOIN projects p ON p.id=f.project_id LEFT JOIN rights r ON r.project_id=p.id WHERE f.file_id=ANY($2)
        )");

pub(super) async fn current_areas(
    db: &mut PgConnection,
    owner: i64,
    keys: Vec<i64>,
) -> Result<BTreeMap<i64, Vec<String>>> {
    if keys.is_empty() {
        return Ok(BTreeMap::new());
    }
    const SQL: &str = const_str::concat!(
        LINKS,
        " SELECT file_id, array_agg(DISTINCT area ORDER BY area)
          FROM (
            SELECT file_id, CASE
                WHEN kind IN ('attachment','task_cover') THEN 'task'
                WHEN kind IN ('project_cover','project_history') THEN 'project'
                WHEN kind='avatar' THEN 'avatar'
                WHEN kind='wellness' THEN 'wellness'
                ELSE 'compass' END AS area
            FROM links WHERE visible
            UNION ALL
            SELECT file_id,'chat' FROM drive_chat_refs WHERE owner_id=$1 AND file_id=ANY($2)
          ) locations GROUP BY file_id"
    );
    Ok(sqlx::query_as::<_, (i64, Vec<String>)>(SQL)
        .bind(owner)
        .bind(keys)
        .fetch_all(db)
        .await?
        .into_iter()
        .collect())
}

pub(super) async fn usages(
    State(app): State<Application>,
    actor: AccountActor,
    Path(id): Path<i64>,
) -> Result<Json<Vec<Value>>> {
    Ok(Json(locations_for(&app, &actor, id).await?))
}

pub(super) async fn locations(app: &Application, actor: &Actor, id: i64) -> Result<Vec<Value>> {
    locations_for(app, &AccountActor::from(actor), id).await
}

async fn locations_for(app: &Application, actor: &AccountActor, id: i64) -> Result<Vec<Value>> {
    lookup(app, actor, id).await?;
    let pinned: bool = sqlx::query_scalar(
        "SELECT EXISTS(SELECT FROM drive_chat_refs WHERE file_id=$1 AND owner_id=$2)",
    )
    .bind(id)
    .bind(actor.id())
    .fetch_one(&app.0.pool)
    .await?;
    let mut chat = BTreeMap::new();
    // Mirror DriveUsagesForAPIToken. No Key scope admits private chat
    // decryption. Keep each pin as a restricted record without identifiers.
    if pinned && let AccountActor::Human(actor) = actor {
        for c in reconcile(app, actor, id, Vec::new()).await? {
            chat.insert(c.id.to_string(), c);
        }
    }
    // A user could have signed out or lost access during the encrypted scan.
    let mut tx = actor.begin(app).await?;
    owned(&mut tx, actor.id(), id, false).await?;
    const QUERY: &str = const_str::concat!(
        LINKS,
        " SELECT jsonb_build_object('kind',kind,'restricted',NOT COALESCE(visible,false),
             'title',CASE WHEN visible THEN COALESCE(title,'') ELSE '' END,
             'url',CASE WHEN visible THEN COALESCE(url,'') ELSE '' END) FROM links
          WHERE kind<>'wellness' OR $3"
    );
    let mut rows: Vec<Value> = sqlx::query_scalar(QUERY)
        .bind(actor.id())
        .bind([id])
        .bind(matches!(actor, AccountActor::Human(_)))
        .fetch_all(&mut *tx)
        .await?;
    let pins: Vec<Option<String>> = sqlx::query_scalar(
        "SELECT CASE WHEN owner_id=$2 THEN conversation_id END
        FROM drive_chat_refs WHERE file_id=$1 ORDER BY id",
    )
    .bind(id)
    .bind(actor.id())
    .fetch_all(&mut *tx)
    .await?;
    // Hidden entries, unmatched import leases and export handles still block
    // deletion. Do not reveal their IDs, names, number or containing space.
    if rows.is_empty() && pins.is_empty() && used(&mut tx, id).await? {
        rows.push(restricted("protected"));
    }
    tx.commit().await?;
    for pin in pins {
        let Some(c) = pin.and_then(|key| chat.remove(&key)) else {
            rows.push(restricted("chat"));
            continue;
        };
        rows.push(
            json!({"kind":if c.draft && !c.sent{"chat_draft"}else{"chat"},
            "title":c.title,"url":format!("/ai?chat={}",c.id),"restricted":false}),
        );
    }
    Ok(rows)
}
