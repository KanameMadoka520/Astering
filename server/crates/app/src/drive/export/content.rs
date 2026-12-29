//! .81 project graph and personal notes. No auth, login, server path or
//! provider credential columns are serialized. User IDs only come from the SID.
use super::{archive::Archive, *};
use crate::{access::Access, projects, tasks};
use std::collections::BTreeSet;

const PROJECT:&str="SELECT jsonb_build_object(
    'id',p.id,'title',p.title,'identifier',coalesce(p.identifier,''),'description',coalesce(p.description,''),
    'hex_color',coalesce(p.hex_color,''),'position',p.position,'parent_project_id',coalesce(p.parent_project_id,0),
    'is_archived',p.is_archived,'is_completed',p.is_completed,'completed_at',p.completed_at AT TIME ZONE 'UTC',
    'created',p.created AT TIME ZONE 'UTC','updated',p.updated AT TIME ZONE 'UTC',
    'is_favorite',EXISTS(SELECT FROM favorites f WHERE f.entity_id=p.id AND f.user_id=$2 AND kind=2),
    'background_file_id',coalesce(p.background_file_id,0),'background_blur_hash',coalesce(p.background_blur_hash,''),
    'background_information',CASE WHEN p.background_file_id>0 THEN jsonb_build_object('id',p.background_file_id) END,
    'buckets',(SELECT jsonb_agg(jsonb_build_object('id',b.id,'project_view_id',b.project_view_id,'title',b.title,
        'limit',b.\"limit\",'position',b.position,'created',b.created AT TIME ZONE 'UTC',
        'updated',b.updated AT TIME ZONE 'UTC') ORDER BY b.id)
        FROM buckets b JOIN project_views v ON v.id=b.project_view_id WHERE v.project_id=p.id)
    ) FROM projects p WHERE p.id=$1";
const GROUPS:&str="SELECT jsonb_build_object('task_id',t.id,'bucket_id',b.bucket_id,'project_view_id',b.project_view_id,
    'repeat_return_mode',b.repeat_return_mode,'repeat_return_bucket_id',b.repeat_return_bucket_id)
    FROM task_buckets b JOIN tasks t ON t.id=b.task_id JOIN project_views v ON v.id=b.project_view_id
    WHERE t.project_id=$1 AND t.deleted_at IS NULL AND v.project_id=$1 ORDER BY t.id,v.id";
const POSITIONS:&str="SELECT jsonb_build_object('task_id',t.id,'project_view_id',b.project_view_id,'position',b.position)
    FROM task_positions b JOIN tasks t ON t.id=b.task_id JOIN project_views v ON v.id=b.project_view_id
    WHERE t.project_id=$1 AND t.deleted_at IS NULL AND v.project_id=$1 ORDER BY t.id,v.id";
async fn records(
    archive: &Archive,
    db: &mut PgConnection,
    sql: &'static str,
    id: i64,
) -> Result<()> {
    use futures_util::TryStreamExt;
    let mut rows = sqlx::query_scalar::<_, Value>(sql).bind(id).fetch(db);
    let mut comma = false;
    while let Some(row) = rows.try_next().await? {
        if comma {
            archive.bytes(b",").await?
        }
        archive.json(row).await?;
        comma = true;
    }
    Ok(())
}

pub(super) async fn projects(
    archive: &Archive,
    app: &Application,
    db: &mut PgConnection,
    access: &Access,
    actor: &Actor,
) -> Result<()> {
    let mut files = BTreeSet::<i64>::new();
    archive.entry("data.json").await?;
    archive.bytes(b"[").await?;
    for (i, p) in access.ids().into_iter().enumerate() {
        if i != 0 {
            archive.bytes(b",").await?
        }
        let mut project: Value = sqlx::query_scalar(PROJECT)
            .bind(p)
            .bind(actor.id())
            .fetch_one(&mut *db)
            .await?;
        if let Some(id) = project["background_file_id"].as_i64().filter(|n| *n > 0) {
            files.insert(id);
        }
        project["views"] = projects::fetch_views(db, &[p]).await?.into();
        archive.bytes(b"{").await?;
        for (k, v) in project.as_object_mut().ok_or(STORAGE)?.iter_mut() {
            archive.json(Value::String(k.clone())).await?;
            archive.bytes(b":").await?;
            archive.json(v.take()).await?;
            archive.bytes(b",").await?;
        }
        archive.bytes(br#""task_buckets":["#).await?;
        records(archive, db, GROUPS, p).await?;
        archive.bytes(br#"],"positions":["#).await?;
        records(archive, db, POSITIONS, p).await?;
        archive.bytes(br#"],"tasks":["#).await?;
        let mut cursor = 0;
        let page = Page::parse(None, 128)?;
        loop {
            let ids=sqlx::query_scalar::<_,i64>("SELECT id FROM tasks WHERE project_id=$1 AND id>$2 AND deleted_at IS NULL ORDER BY id LIMIT 128")
                .bind(p).bind(cursor).fetch_all(&mut *db).await?;
            if ids.is_empty() {
                break;
            }
            let mut rows = tasks::hydrate(db, access, actor, &ids, None, &page).await?;
            if rows.len() != ids.len() {
                return Err(STORAGE);
            }
            for (tid,notes) in sqlx::query_as::<_,(i64,Value)>("SELECT task_id,jsonb_agg(jsonb_build_object('id',id,'comment',comment,
                'created',created AT TIME ZONE 'UTC','updated',updated AT TIME ZONE 'UTC') ORDER BY id)
                FROM task_comments WHERE task_id=ANY($1) GROUP BY task_id")
                .bind(&ids).fetch_all(&mut *db).await?{
                rows.get_mut(&tid).ok_or(STORAGE)?["comments"]=notes;
            }
            for (id, row) in rows {
                for file in row["attachments"].as_array().into_iter().flatten() {
                    files.insert(file["file"]["id"].as_i64().ok_or(STORAGE)?);
                }
                if cursor > 0 {
                    archive.bytes(b",").await?
                }
                archive.json(row).await?;
                cursor = id;
            }
        }
        archive.bytes(b"]}").await?;
    }
    archive.bytes(b"]").await?;
    archive.entry("filters.json").await?;
    archive.bytes(b"[").await?;
    records(archive,db,"SELECT jsonb_build_object('id',id,'title',title,'description',description,'filters',filters,
        'is_favorite',is_favorite,'created',created AT TIME ZONE 'UTC','updated',updated AT TIME ZONE 'UTC')
        FROM saved_filters WHERE owner_id=$1 ORDER BY id",actor.id()).await?;
    archive.bytes(b"]").await?;
    for fid in files {
        let item = sqlx::query_as::<_, File>(
            "SELECT id,name,coalesce(mime,'') mime,size,created FROM files WHERE id=$1",
        )
        .bind(fid)
        .fetch_one(&mut *db)
        .await?;
        archive.file(&app.0.drive, &item).await?;
    }
    Ok(())
}

pub(super) async fn notes(archive: &Archive, db: &mut PgConnection, uid: i64) -> Result<()> {
    let mut cursor = 0;
    // Keep .81's optional fields absent when the source has no value.
    while let Some((id,note))=sqlx::query_as::<_,(i64,Value)>("SELECT id,jsonb_strip_nulls(jsonb_build_object(
        'id',id,'title',title,'content',nullif(content,''),'pinned',pinned,'revision',revision,
        'content_bytes',content_bytes,'transcript_bytes',transcript_bytes,'segment_count',segment_count,
        'excerpt',excerpt,'created',created AT TIME ZONE 'UTC','updated',updated AT TIME ZONE 'UTC'))
        FROM aster_notes WHERE owner_id=$1 AND id>$2 ORDER BY id LIMIT 1")
        .bind(uid).bind(cursor).fetch_optional(&mut *db).await?{
        cursor=id;
        archive.entry(format!("notes/{id}/note.json")).await?;
        archive.json(note).await?;
        archive.entry(format!("notes/{id}/transcript.jsonl")).await?;
        {
            use futures_util::TryStreamExt;
            let mut rows=sqlx::query_scalar::<_,Value>("SELECT jsonb_strip_nulls(jsonb_build_object(
                'id',id,'note_id',note_id,'client_id',client_id,'text',text,'start_ms',start_ms,'end_ms',end_ms,
                'timing_estimated',nullif(timing_estimated,false),'recording_id',nullif(recording_id,''),
                'recording_offset_ms',nullif(recording_offset_ms,0),
                'captured_at',captured_at AT TIME ZONE 'UTC','timezone',nullif(timezone,''),
                'recording_started_at',recording_started_at AT TIME ZONE 'UTC','article_appended',article_appended,
                'append_to_article',nullif(append_to_article,false),'created',created AT TIME ZONE 'UTC'))
                FROM aster_note_segments WHERE note_id=$1 ORDER BY id").bind(id).fetch(&mut *db);
            while let Some(segment)=rows.try_next().await?{
                archive.json(segment).await?;
                archive.bytes(b"\n").await?;
            }
        }
        if let Some(job)=sqlx::query_scalar::<_,Value>("SELECT jsonb_build_object(
            'source_article',source_article,'checkpoint',work,'job',jsonb_build_object(
            'id',id,'note_id',note_id,'connection_id',connection_id,'model',model,'source',source,
            'source_revision',source_revision,'source_end_id',source_end_id,'source_bytes',source_bytes,
            'storage_bytes',storage_bytes,'processed_bytes',processed_bytes,
            'status',status,'phase',phase,'completed_steps',completed_steps,'level',level,'attempt',attempt,
            'input_tokens',input_tokens,'output_tokens',output_tokens,'usage_partial',usage_partial,
            'result',result,'error',error,'created',created AT TIME ZONE 'UTC','updated',updated AT TIME ZONE 'UTC'))
            FROM aster_note_organizations WHERE owner_id=$1 AND note_id=$2 ORDER BY id DESC LIMIT 1")
            .bind(uid).bind(id).fetch_optional(&mut *db).await?{
            archive.entry(format!("notes/{id}/organization.json")).await?;
            archive.json(job).await?;
        }
    }
    Ok(())
}
