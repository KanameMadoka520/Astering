//! Project files are an index of existing attachments, not a second Drive.
//! No private categories, source chats, uploader preferences or links to an
//! owner's personal download endpoint cross this boundary.
use super::*;
use crate::{access::TaskEvent, mutations::begin_task};

#[derive(Default, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub(super) struct Browse {
    project_id: Option<i64>,
    file_id: Option<i64>,
    page: Option<i64>,
    file_type: String,
    search: String,
}

#[derive(sqlx::FromRow)]
struct Record {
    attachment_id: i64,
    task_id: i64,
    task_title: String,
    project_id: i64,
    project_title: String,
    attached: Option<NaiveDateTime>,
    occurrences: i64,
    file_type: String,
    available: bool,
    #[sqlx(flatten)]
    file: File,
}

impl Record {
    fn json(self, writable: bool) -> Value {
        json!({
            "project_id":self.project_id, "project_title":self.project_title,
            "task_id":self.task_id, "task_title":self.task_title,
            "attachment_id":self.attachment_id, "attached":stamp(self.attached),
            "occurrences":self.occurrences, "file_type":self.file_type,
            "can_reuse":writable && self.available, "file":self.file.json()
        })
    }
}

// One row per (project, original), with a stable representative attachment
// for the existing task download endpoint. A drill-down names *both* project
// and file, and pages individual references without an unbounded JSON array.
const MATCHES: &str = "WITH locations AS (
    SELECT t.project_id, a.file_id, max(a.id) AS recent, count(*) AS occurrences
    FROM task_attachments a JOIN tasks t ON t.id=a.task_id
    JOIN files f ON f.id=a.file_id LEFT JOIN drive_files d ON d.file_id=f.id
    WHERE t.deleted_at IS NULL AND t.project_id=ANY($1)
      AND NOT COALESCE(d.purging,false)
      AND ($2::bigint IS NULL OR a.file_id=$2)
      AND ($3='' OR astering_drive_kind(f.mime,f.name)=$3)
      AND ($4='' OR position(lower($4) IN lower(f.name))>0)
    GROUP BY t.project_id,a.file_id,CASE WHEN $2 IS NOT NULL THEN a.id END
)";

pub(super) async fn list(
    State(app): State<Application>,
    actor: Actor,
    Query(q): Query<Browse>,
) -> Result<Json<Value>> {
    let page = q.page.unwrap_or(1);
    if !(1..=1_000_000).contains(&page)
        || q.project_id.is_some_and(|id| id <= 0)
        || q.file_id
            .is_some_and(|id| id <= 0 || q.project_id.is_none())
        || q.search.contains('\0')
        || q.search.chars().count() > 255
    {
        return Err(Problem::invalid());
    }
    let kind = library::file_type(&q.file_type)?;
    let (mut tx, scope) = app.snapshot(&actor).await?;
    let ids = if let Some(id) = q.project_id {
        scope.permission(ProjectId(id))?;
        vec![id]
    } else {
        scope.ids()
    };
    // Keep the counts from grouping. Only expand the selected 60 rows,
    // without probing all references again for every displayed attachment.
    let (keys, counts, total): (Vec<i64>, Vec<i64>, i64) = sqlx::query_as(const_str::concat!(
        MATCHES, ", page AS (SELECT recent,occurrences FROM locations ORDER BY recent DESC LIMIT 60 OFFSET $5)
              SELECT ARRAY(SELECT recent FROM page ORDER BY recent DESC),
                     ARRAY(SELECT occurrences FROM page ORDER BY recent DESC),
                     (SELECT COUNT(*) FROM locations)"
    ))
        .bind(&ids).bind(q.file_id).bind(&kind).bind(&q.search).bind((page - 1) * 60)
        .fetch_one(&mut *tx).await?;
    let mut files = Vec::with_capacity(keys.len());
    if !keys.is_empty() {
        let records = sqlx::query_as::<_, Record>(
            "SELECT a.id AS attachment_id,t.id AS task_id,t.title AS task_title,
                p.id AS project_id,p.title AS project_title,a.created AS attached,
                page.occurrences,
                astering_drive_kind(f.mime,f.name) AS file_type,
                NOT COALESCE(d.trashed_at>TIMESTAMP '1971-01-01',false)
                AND NOT EXISTS(SELECT FROM project_ancestors pa JOIN projects parent ON parent.id=pa.ancestor_id
                    WHERE pa.project_id=p.id AND parent.is_archived) AS available,
                f.id,f.name,COALESCE(f.mime,'') AS mime,f.size,f.created
             FROM unnest($1::bigint[], $2::bigint[]) AS page(id, occurrences)
             JOIN task_attachments a ON a.id=page.id JOIN tasks t ON t.id=a.task_id
             JOIN projects p ON p.id=t.project_id JOIN files f ON f.id=a.file_id
             LEFT JOIN drive_files d ON d.file_id=f.id
             WHERE t.project_id=ANY($3) ORDER BY a.id DESC")
            .bind(keys).bind(counts).bind(&ids)
            .fetch_all(&mut *tx).await?;
        for row in records {
            let writable = scope.permission(ProjectId(row.project_id))? >= 1;
            files.push(row.json(writable));
        }
    }
    tx.commit().await?;
    Ok(app.envelope("ProjectFilePage", json!({"files":files,"total":total})))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Reuse {
    #[serde(rename = "$schema")]
    _schema: Option<serde::de::IgnoredAny>,
    project_id: ProjectId,
    file_id: i64,
    attachment_id: i64,
    source_task_id: TaskId,
    task_id: TaskId,
}

pub(super) async fn reuse(
    State(app): State<Application>,
    actor: Actor,
    NamedJson(request): NamedJson<Reuse>,
) -> Result<Json<Value>> {
    let Reuse {
        project_id,
        file_id,
        attachment_id,
        source_task_id,
        task_id,
        ..
    } = request;
    if [
        project_id.0,
        file_id,
        attachment_id,
        source_task_id.0,
        task_id.0,
    ]
    .iter()
    .any(|id| *id < 1)
    {
        return Err(Problem::invalid());
    }
    // begin_task locks the project and rechecks membership and all ancestors.
    // The source is re-resolved under that same gate. Never accept a raw
    // file id or a task which moved to a different audience.
    let (mut tx, _) = begin_task(&app, &actor, task_id, Some(project_id)).await?;
    let source = sqlx::query_scalar::<_, i64>(
        "SELECT a.file_id FROM task_attachments a JOIN tasks t ON t.id=a.task_id
         WHERE t.project_id=$1 AND t.deleted_at IS NULL AND t.id=$2 AND a.id=$3 AND a.file_id=$4
         FOR SHARE OF t,a",
    )
    .bind(project_id)
    .bind(source_task_id)
    .bind(attachment_id)
    .bind(file_id)
    .fetch_optional(&mut *tx)
    .await?;
    if source.is_none() {
        return Err(MISSING);
    }
    // Originals from a link-share may have no personal Drive row. Existing
    // links keep their download rights even for older items in the trash,
    // but no new attachments are allowed until the owner restores them.
    let blocked: Option<bool> = sqlx::query_scalar(
        "SELECT purging OR COALESCE(trashed_at>TIMESTAMP '1971-01-01',false)
         FROM drive_files WHERE file_id=$1 FOR UPDATE",
    )
    .bind(file_id)
    .fetch_optional(&mut *tx)
    .await?;
    if blocked == Some(true) {
        return Err(TRASHED);
    }
    let size: i64 = sqlx::query_scalar("SELECT size FROM files WHERE id=$1 FOR SHARE")
        .bind(file_id)
        .fetch_optional(&mut *tx)
        .await?
        .ok_or(MISSING)?;
    if size < 0 || size as usize > app.0.drive.limit {
        return Err(LARGE);
    }
    let (value, inserted) = attachments::link(&mut tx, actor.id(), task_id, file_id).await?;
    if inserted {
        crate::mutations::sync_task_activity(&mut tx, task_id).await?;
    }
    actor.0.revalidate(&mut tx).await?;
    tx.commit().await?;
    if inserted && let Some(attachment) = value["id"].as_i64() {
        app.audit(
            &actor,
            TaskEvent::Attached {
                task: task_id.0,
                attachment,
            },
        );
    }
    Ok(app.envelope("TaskAttachment", value))
}
