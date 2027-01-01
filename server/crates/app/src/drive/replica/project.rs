use super::*;
use crate::access::{Access, AccountActor, Subject};

/// A zero attachment identifies the optional background. Keep its ownership
/// policy separate from attachments, including for Unsplash-backed images.
async fn references(db: &mut PgConnection, project: ProjectId) -> Result<Vec<Original>> {
    let refs = sqlx::query_as::<_, Original>(
        "WITH refs AS (
            SELECT 0::bigint AS attachment,background_file_id AS fid FROM projects
            WHERE id=$1 AND background_file_id>0
            UNION ALL
            SELECT a.id,a.file_id FROM task_attachments a JOIN tasks t ON t.id=a.task_id
            WHERE t.project_id=$1 AND t.deleted_at IS NULL
        )
        SELECT r.attachment, r.fid AS id,COALESCE(f.name,'') AS name,COALESCE(f.mime,'') mime,
            CASE WHEN d.purging THEN -1 ELSE COALESCE(f.size,-1) END AS size,f.created
        FROM refs r LEFT JOIN files f ON f.id=r.fid LEFT JOIN drive_files d ON d.file_id=r.fid
        ORDER BY r.attachment",
    )
    .bind(project)
    .fetch_all(db)
    .await?;
    if refs.iter().any(|r| r.file.size < 0) {
        return Err(Problem::conflict());
    }
    Ok(refs)
}

pub(crate) struct ProjectCopies {
    refs: Vec<Original>,
    batch: Replicas,
}
pub(crate) struct Attachments {
    pub originals: Vec<i64>,
    pub copies: Vec<i64>,
    pub background: i64,
}

impl ProjectCopies {
    pub(crate) async fn stage(
        app: &Application,
        actor: &AccountActor,
        p: ProjectId,
        parent: Option<ProjectId>,
    ) -> Result<Self> {
        let mut tx = actor.begin(app).await?;
        let scope = Access::load(&mut tx, actor).await?;
        scope.permission(p)?;
        if let Some(target) = parent
            && scope.permission(target)? < 1
        {
            return Err(Problem::denied());
        }
        let refs = references(&mut tx, p).await?;
        let mut seen = std::collections::BTreeSet::new();
        let records = refs
            .iter()
            .filter(|r| seen.insert(r.file.id))
            .cloned()
            .collect::<Vec<_>>();
        let ids = Replicas::allocate(&mut tx, records.len()).await?;
        tx.commit().await?;
        let batch = Replicas::stage_records(app, TaskId(0), p, records, ids).await?;
        Ok(Self { refs, batch })
    }
    pub(crate) async fn persist(
        &self,
        db: &mut PgConnection,
        actor: &AccountActor,
    ) -> Result<Attachments> {
        let batch = &self.batch;
        if self.refs != references(db, batch.project).await? {
            return Err(Problem::conflict());
        }
        let originals = batch.records.iter().map(|r| r.file.id).collect::<Vec<_>>();
        let mut background = 0;
        if !originals.is_empty() {
            let locked = sqlx::query_scalar::<_, i64>(
                "SELECT id FROM files WHERE id=ANY($1) ORDER BY id FOR SHARE",
            )
            .bind(&originals)
            .fetch_all(&mut *db)
            .await?;
            if locked.len() != originals.len() {
                return Err(Problem::conflict());
            }
            sqlx::query(
                "INSERT INTO files(id,name,mime,size,created,created_by_id)
                SELECT m.dest,f.name,f.mime,f.size,now(),$3
                FROM unnest($1::bigint[],$2::bigint[]) AS m(src,dest) JOIN files f ON f.id=m.src",
            )
            .bind(&originals)
            .bind(&batch.files)
            .bind(actor.id())
            .execute(&mut *db)
            .await?;
            if let Some(first) = batch.records.first().filter(|r| r.attachment == 0) {
                background = batch.files[0];
                sqlx::query(
                    "INSERT INTO unsplash_photos(file_id,unsplash_id,author,author_name)
                    SELECT $1,unsplash_id,author,author_name FROM unsplash_photos WHERE file_id=$2",
                )
                .bind(background)
                .bind(first.file.id)
                .execute(&mut *db)
                .await?;
            }
            sqlx::query(
                "INSERT INTO drive_files(file_id,owner_id,category,pinned,revision,purging,origin_kind)
               SELECT id,$2,'',false,1,false,'copy' FROM unnest($1::bigint[]) AS cp(id)
               WHERE NOT EXISTS(SELECT FROM unsplash_photos u WHERE u.file_id=cp.id)",
            )
            .bind(&batch.files)
            .bind(actor.id())
            .execute(db)
            .await?;
        }
        Ok(Attachments {
            originals,
            copies: batch.files.clone(),
            background,
        })
    }
    pub(crate) async fn commit(self, tx: crate::access::Tx) -> Result<()> {
        self.batch.commit(tx).await
    }
}

type Images = BTreeMap<(i64, i64), (i64, i64)>;
#[derive(sqlx::FromRow)]
struct Body {
    kind: String,
    id: i64,
    body: String,
}
pub(crate) async fn rebase(
    app: &Application,
    db: &mut PgConnection,
    p: ProjectId,
    images: Images,
) -> Result<()> {
    if images.is_empty() {
        return Ok(());
    }
    let rows=sqlx::query_as::<_,Body>("SELECT 'task' AS kind,id,description AS body FROM tasks
            WHERE project_id=$1 AND description LIKE '%/attachments/%'
        UNION ALL SELECT 'comment',c.id,c.comment FROM task_comments c JOIN tasks t ON t.id=c.task_id
            WHERE t.project_id=$1 AND c.comment LIKE '%/attachments/%'
        UNION ALL SELECT 'project',id,description FROM projects WHERE id=$1 AND description LIKE '%/attachments/%'
        UNION ALL SELECT 'notice',project_id,content FROM project_announcements WHERE project_id=$1 AND content LIKE '%/attachments/%'")
        .bind(p).fetch_all(&mut *db).await?;
    if rows.is_empty() {
        return Ok(());
    }
    let app = app.clone();
    let updates = tokio::task::spawn_blocking(move || {
        let mut out: BTreeMap<String, (Vec<i64>, Vec<String>)> = BTreeMap::new();
        for r in rows {
            let next = rewrite_matching(&app.0.drive.roots, &r.body, |task, id| {
                images.get(&(task, id)).copied().map(Some)
            })?;
            if next != r.body {
                let (ids, text) = out.entry(r.kind).or_default();
                ids.push(r.id);
                text.push(next);
            }
        }
        Ok::<_, Problem>(out)
    })
    .await
    .map_err(|_| STORAGE)??;
    for (kind, (ids, values)) in updates {
        let query = match kind.as_str() {
            "task" => {
                "UPDATE tasks t SET description=m.body FROM unnest($1::bigint[],$2::text[]) m(id,body) WHERE t.id=m.id"
            }
            "comment" => {
                "UPDATE task_comments c SET comment=m.body FROM unnest($1::bigint[],$2::text[]) m(id,body) WHERE c.id=m.id"
            }
            "notice" => {
                "UPDATE project_announcements a SET content=m.body FROM unnest($1::bigint[],$2::text[]) m(id,body) WHERE a.project_id=m.id"
            }
            "project" => {
                "UPDATE projects p SET description=m.body FROM unnest($1::bigint[],$2::text[]) m(id,body) WHERE p.id=m.id"
            }
            _ => return Err(STORAGE),
        };
        sqlx::query(query)
            .bind(ids)
            .bind(values)
            .execute(&mut *db)
            .await?;
    }
    Ok(())
}
