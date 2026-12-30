use super::*;
use astering_conversations::{DriveUsage, Error, Owner, Uuid};
use std::collections::BTreeMap;

const UNREADABLE: Problem = Problem::Request(StatusCode::CONFLICT, 0, "drive_chat_unreadable");

// All holders, including hidden, historical and soft-deleted objects, count.
// Visibility checks for the response below never determine purge eligibility.
pub(super) async fn used(db: &mut PgConnection, id: i64) -> Result<bool> {
    Ok(sqlx::query_scalar(
        "SELECT EXISTS(SELECT FROM task_attachments WHERE file_id=$1)
           OR EXISTS(SELECT FROM projects WHERE background_file_id=$1)
           OR EXISTS(SELECT FROM users WHERE avatar_file_id=$1 OR export_file_id=$1)
           OR EXISTS(SELECT FROM compass_entry_media WHERE file_id=$1)
           OR EXISTS(SELECT FROM compass_spaces WHERE background_file_id=$1)
           OR EXISTS(SELECT FROM project_version_file_refs WHERE file_id=$1)
           OR EXISTS(SELECT FROM drive_chat_refs WHERE file_id=$1)",
    )
    .bind(id)
    .fetch_one(db)
    .await?)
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
    const QUERY: &str = const_str::concat!("WITH rights AS (SELECT project_id FROM (",astering_project_core::GRANTS,") AS access(project_id,level)
        WHERE level BETWEEN 0 AND 2), spaces AS (
          SELECT s.id,s.title,s.background_file_id,CASE WHEN s.team_id>0 THEN EXISTS(
             SELECT FROM team_members m JOIN teams t ON t.id=m.team_id WHERE t.id=s.team_id AND m.user_id=$1)
            ELSE s.owner_id=$1 END AS visible
          FROM compass_spaces s WHERE s.background_file_id=$2 OR s.id IN(SELECT space_id FROM compass_entry_media WHERE file_id=$2)
        ), links AS (
          SELECT CASE WHEN t.cover_image_attachment_id=a.id AND r.project_id IS NOT NULL AND t.deleted_at IS NULL
              THEN 'task_cover' ELSE 'attachment' END AS kind,
             t.title,'/tasks/'||t.id AS url,t.deleted_at IS NULL AND r.project_id IS NOT NULL AS visible
          FROM task_attachments a LEFT JOIN tasks t ON t.id=a.task_id LEFT JOIN rights r ON r.project_id=t.project_id
          WHERE a.file_id=$2
          UNION ALL SELECT 'project_cover',p.title,'/projects/'||p.id,r.project_id IS NOT NULL
              FROM projects p LEFT JOIN rights r ON r.project_id=p.id WHERE p.background_file_id=$2
          UNION ALL SELECT 'avatar',username,'/user/settings/avatar',id=$1 FROM users WHERE avatar_file_id=$2
          UNION ALL SELECT CASE WHEN NOT m.current THEN 'compass_history' WHEN e.state='trashed'
                 THEN 'compass_trash' ELSE 'compass_entry' END,e.title,
                 '/compass/entries/'||e.id||CASE WHEN m.current THEN '' ELSE '/history' END,s.visible
              FROM compass_entry_media m LEFT JOIN compass_entries e ON e.id=m.entry_id AND e.space_id=m.space_id
              LEFT JOIN spaces s ON s.id=e.space_id WHERE m.file_id=$2 AND
                  (NOT EXISTS(SELECT FROM astering_compass_audiences acl WHERE acl.entry_id=e.id)
                      OR s.visible AND astering_compass_entry_visible(e.id,e.created_by_id,$1))
          UNION ALL SELECT 'compass_background',title,'/compass/spaces/'||id||'/settings',visible
              FROM spaces WHERE background_file_id=$2
          UNION ALL SELECT 'project_history',p.title||' · '||v.name,'/projects/'||p.id||'/versions?version='||v.id,
               r.project_id IS NOT NULL AND v.id IS NOT NULL
              FROM project_version_file_refs f LEFT JOIN project_versions v ON v.id=f.version_id AND v.project_id=f.project_id
              LEFT JOIN projects p ON p.id=f.project_id LEFT JOIN rights r ON r.project_id=p.id WHERE f.file_id=$2
        ) SELECT jsonb_build_object('kind',kind,'restricted',NOT COALESCE(visible,false),
             'title',CASE WHEN visible THEN COALESCE(title,'') ELSE '' END,
             'url',CASE WHEN visible THEN COALESCE(url,'') ELSE '' END) FROM links");
    let mut rows: Vec<Value> = sqlx::query_scalar(QUERY)
        .bind(actor.id())
        .bind(id)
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
