//! Only typed, verified entities from the transaction's checkpoint can reach
//! these writes. IDs, permissions and command arguments are never SQL text.
use super::*;
use crate::mutations::schedule::Schedule;
use preview::Review;

type Ids = BTreeMap<i64, i64>;
const VERIFY: Problem = conflict("project_version_verification");

#[derive(Serialize)]
pub(super) struct Mapping {
    tasks: Ids,
    views: Ids,
    buckets: Ids,
    attachments: Ids,
    #[serde(skip)]
    indexes: Ids,
    #[serde(skip)]
    attachment_tasks: Ids,
}
fn number(v: &Value, key: &str) -> Result<i64> {
    v[key].as_i64().ok_or(CORRUPT)
}
fn string<'a>(v: &'a Value, key: &str) -> Result<&'a str> {
    v[key].as_str().ok_or(CORRUPT)
}
fn remap(v: &mut Value, key: &str, mapping: &Ids, optional: bool) -> Result<()> {
    let id = number(v, key)?;
    if id == 0 && optional {
        return Ok(());
    }
    v[key] = (*mapping.get(&id).ok_or(CORRUPT)?).into();
    Ok(())
}

impl Mapping {
    async fn prepare(db: &mut PgConnection, s: &Snapshot) -> Result<Self> {
        let tasks: Ids = s.tasks.iter().map(|&id| (id, id)).collect();
        let ids: Vec<_> = tasks.keys().copied().collect();
        let mut indexes: Ids = sqlx::query_as(
            "SELECT id,index FROM tasks WHERE project_id=$1 AND id=ANY($2) ORDER BY id FOR UPDATE",
        )
        .bind(s.project)
        .bind(&ids)
        .fetch_all(&mut *db)
        .await?
        .into_iter()
        .collect();
        let count = (tasks.len() - indexes.len()) as i64;
        if count > 0 {
            // A genuinely absent task regains its stable ID and UID, never an
            // old project-local index that may belong to a newer task now.
            let last:i64=sqlx::query_scalar("INSERT INTO project_task_counters(project_id,last_index)
                SELECT $1,$2::bigint+greatest(coalesce((SELECT max(index) FROM tasks WHERE project_id=$1),0),
                        coalesce((SELECT max(index) FROM task_index_aliases WHERE project_id=$1),0))
                ON CONFLICT(project_id) DO UPDATE SET last_index=greatest(project_task_counters.last_index+$2,
                    EXCLUDED.last_index) RETURNING last_index").bind(s.project).bind(count).fetch_one(&mut *db).await?;
            let mut next = last - count;
            for &id in &ids {
                indexes.entry(id).or_insert_with(|| {
                    next += 1;
                    next
                });
            }
        }
        let views: Ids = sqlx::query_as(
            "SELECT src,coalesce(v.id,nextval(pg_get_serial_sequence('project_views','id')))
            FROM unnest($1::bigint[]) AS src LEFT JOIN project_views v ON src=v.id",
        )
        .bind(s.ids("view")?)
        .fetch_all(&mut *db)
        .await?
        .into_iter()
        .collect();
        let buckets: Ids = sqlx::query_as(
            "SELECT src,coalesce(b.id,nextval(pg_get_serial_sequence('buckets','id')))
            FROM unnest($1::bigint[]) AS src LEFT JOIN buckets b ON src=b.id",
        )
        .bind(s.ids("bucket")?)
        .fetch_all(&mut *db)
        .await?
        .into_iter()
        .collect();
        let mut attachment_tasks = Ids::new();
        let mut originals = Vec::new();
        for entry in s.kinds("attachment") {
            let a = entry.value()?;
            attachment_tasks.insert(entry.number()?, number(&a, "task_id")?);
            originals.push(number(&a, "file_id")?);
        }
        let attachments:Ids=sqlx::query_as("SELECT src.id,coalesce(a.id,nextval(pg_get_serial_sequence('task_attachments','id')))
            FROM unnest($1::bigint[],$2::bigint[],$3::bigint[]) AS src(id,task,file)
            LEFT JOIN LATERAL (SELECT id FROM task_attachments WHERE task_id=src.task AND file_id=src.file ORDER BY id LIMIT 1) a ON true")
            .bind(attachment_tasks.keys().copied().collect::<Vec<_>>())
            .bind(attachment_tasks.values().copied().collect::<Vec<_>>()).bind(originals)
            .fetch_all(&mut *db).await?.into_iter().collect();
        Ok(Self {
            tasks,
            views,
            buckets,
            attachments,
            indexes,
            attachment_tasks,
        })
    }
    fn map(&self, app: &Application, e: &Entry) -> Result<Value> {
        let mut v = e.value()?;
        if v.get("task_id").is_some() {
            remap(&mut v, "task_id", &self.tasks, false)?;
        }
        match e.kind.as_str() {
            "task" => {
                let id = e.number()?;
                let cover = number(&v, "cover_image_attachment_id")?;
                if cover != 0 && self.attachment_tasks.get(&cover) != Some(&id) {
                    return Err(CORRUPT);
                }
                remap(&mut v, "cover_image_attachment_id", &self.attachments, true)?;
                let desc = string(&v, "description")?;
                if desc.contains('<') {
                    v["description"] = history::rewrite(&app.0.drive, desc, |task, id| {
                        (self.attachment_tasks.get(&id) == Some(&task)).then_some(())?;
                        Some(format!(
                            "/api/v2/tasks/{task}/attachments/{}",
                            self.attachments.get(&id)?
                        ))
                    })?
                    .into();
                }
            }
            "view" => {
                remap(&mut v, "id", &self.views, false)?;
                remap(&mut v, "default_bucket_id", &self.buckets, true)?;
                remap(&mut v, "done_bucket_id", &self.buckets, true)?;
            }
            "bucket" => {
                remap(&mut v, "id", &self.buckets, false)?;
                remap(&mut v, "project_view_id", &self.views, false)?;
            }
            "attachment" => remap(&mut v, "id", &self.attachments, false)?,
            "position" => {
                remap(&mut v, "view_id", &self.views, false)?;
                remap(&mut v, "bucket_id", &self.buckets, true)?;
                remap(&mut v, "repeat_return_bucket_id", &self.buckets, true)?;
            }
            "relation" => remap(&mut v, "other_id", &self.tasks, false)?,
            _ => {}
        }
        Ok(v)
    }
    fn row(&self, app: &Application, e: &Entry) -> Result<Value> {
        let mut value = self.map(app, e)?;
        if e.kind == "task" {
            if string(&value, "title")?.is_empty() {
                return Err(CORRUPT);
            }
            serde_json::from_value::<Schedule>(value.clone())
                .map_err(|_| CORRUPT)?
                .validate(
                    number(&value, "repeat_after")?,
                    number(&value, "repeat_mode")?,
                )?;
            value["index"] = (*self.indexes.get(&e.number()?).ok_or(CORRUPT)?).into();
            value["uid"] = value["calendar_uid"].take();
            value["created_by_id"] = value["creator_id"].take();
        }
        Ok(value)
    }
}

async fn clear(
    db: &mut PgConnection,
    s: &Snapshot,
    kept: &BTreeSet<i64>,
    m: &Mapping,
    actor: i64,
) -> Result<()> {
    let p = s.project;
    let ids: Vec<_> = s.tasks.iter().copied().collect();
    sqlx::query(
        "UPDATE tasks SET deleted_at=clock_timestamp(),updated=clock_timestamp()
        WHERE project_id=$1 AND deleted_at IS NULL AND NOT(id=ANY($2))",
    )
    .bind(p)
    .bind(&ids)
    .execute(&mut *db)
    .await?;
    // Only the *target* tasks' local links are being replaced. Soft-deleted
    // tasks keep comment media, and cross-project relationships stay intact.
    for stmt in [
        "DELETE FROM task_assignees WHERE task_id=ANY($1)",
        "DELETE FROM label_tasks WHERE task_id=ANY($1)",
        "DELETE FROM task_reminders WHERE task_id=ANY($1)",
        "DELETE FROM task_relations WHERE task_id=ANY($1) AND other_task_id=ANY($1)",
    ] {
        sqlx::query(stmt).bind(&ids).execute(&mut *db).await?;
    }
    sqlx::query("DELETE FROM task_attachments WHERE task_id=ANY($1) AND NOT(id=ANY($2))")
        .bind(&ids)
        .bind(
            kept.iter()
                .chain(m.attachments.values())
                .copied()
                .collect::<Vec<_>>(),
        )
        .execute(&mut *db)
        .await?;
    sqlx::query("UPDATE task_routines SET enabled=false,paused=true,revision=revision+1,updated=clock_timestamp()
        WHERE task_id=ANY($1) AND NOT(task_id=ANY($2))").bind(&ids).bind(s.ids("routine")?).execute(&mut *db).await?;
    if s.kinds("announcement").next().is_none() {
        sqlx::query("UPDATE project_announcements SET title='',content='',revision=revision+1,updated_by_id=$1,
            updated=clock_timestamp() WHERE project_id=$2").bind(actor).bind(p).execute(&mut *db).await?;
    }
    for stmt in [
        "DELETE FROM task_positions WHERE project_view_id IN (SELECT id FROM project_views WHERE project_id=$1)",
        "DELETE FROM task_buckets WHERE project_view_id IN (SELECT id FROM project_views WHERE project_id=$1)",
    ] {
        sqlx::query(stmt).bind(p).execute(&mut *db).await?;
    }
    sqlx::query("DELETE FROM buckets WHERE project_view_id IN(SELECT id FROM project_views WHERE project_id=$1) AND NOT(id=ANY($2))")
        .bind(p).bind(m.buckets.values().copied().collect::<Vec<_>>()).execute(&mut *db).await?;
    sqlx::query("DELETE FROM project_views WHERE project_id=$1 AND NOT(id=ANY($2))")
        .bind(p)
        .bind(m.views.values().copied().collect::<Vec<_>>())
        .execute(db)
        .await?;
    Ok(())
}

pub(super) async fn write(
    app: &Application,
    db: &mut PgConnection,
    review: &Review,
    uid: i64,
) -> Result<Mapping> {
    let s = &review.target;
    let m = Mapping::prepare(db, s).await?;
    clear(db, s, &review.kept, &m, uid).await?;
    for block in include_str!("restore.sql").split("-- ").skip(1) {
        let (op, sql) = block.split_once('\n').ok_or(CORRUPT)?;
        let kind = if op == "placement" { "position" } else { op };
        let entries = s.kinds(kind).collect::<Vec<_>>();
        for batch in entries.chunks(256) {
            let rows = batch
                .iter()
                .map(|entry| m.row(app, entry))
                .collect::<Result<Vec<_>>>()?;
            let mut stmt = sqlx::query(sql).bind(sqlx::types::Json(rows));
            if sql.contains("$2") {
                stmt = stmt.bind(uid);
            }
            let count = stmt.execute(&mut *db).await?.rows_affected();
            if !matches!(op, "attachment" | "placement") && count != batch.len() as u64 {
                return Err(VERIFY);
            }
        }
    }
    let project = s.project_data()?;
    sqlx::query(
        "UPDATE projects SET title=$2,description=$3,identifier=$4,hex_color=$5,
        background_file_id=$6,background_blur_hash=$7,updated=clock_timestamp() WHERE id=$1",
    )
    .bind(s.project)
    .bind(string(&project, "title")?)
    .bind(string(&project, "description")?)
    .bind(string(&project, "identifier")?)
    .bind(string(&project, "hex_color")?)
    .bind(number(&project, "background_file_id")?)
    .bind(string(&project, "background_blur_hash")?)
    .execute(db)
    .await?;
    Ok(m)
}

fn semantic(kind: &str, mut v: Value) -> Result<String> {
    let map = v.as_object_mut().ok_or(CORRUPT)?;
    for key in [
        "created",
        "creator_id",
        "created_by_id",
        "calendar_uid",
        "index",
    ] {
        map.remove(key);
    }
    if kind == "attachment" {
        for key in ["name", "mime", "size"] {
            map.remove(key);
        }
    }
    Ok(snapshot::digest(&codec::encode(&(kind, v))?))
}
/// Compare multisets rather than just counts. Reminders have volatile row
/// IDs, so matching their full canonical values is essential.
pub(super) fn verify(
    app: &Application,
    review: &Review,
    actual: &Snapshot,
    m: &Mapping,
) -> Result<()> {
    let target = &review.target;
    if actual.tasks != target.tasks {
        return Err(VERIFY);
    }
    let mut wanted = BTreeMap::new();
    for e in target.entries.values() {
        *wanted
            .entry(semantic(&e.kind, m.map(app, e)?)?)
            .or_insert(0_u32) += 1;
    }
    for e in actual.entries.values() {
        let value = e.value()?;
        let hash = semantic(&e.kind, value.clone())?;
        if let Some(count) = wanted.get_mut(&hash)
            && *count > 0
        {
            *count -= 1;
            continue;
        }
        match e.kind.as_str() {
            "attachment" if review.kept.contains(&e.number()?) => {}
            "routine"
                if !target.entries.contains_key(&e.key())
                    && value["paused"] == true
                    && value["enabled"] == false => {}
            "announcement"
                if !target.entries.contains_key(&e.key())
                    && value["title"] == ""
                    && value["content"] == "" => {}
            _ => return Err(VERIFY),
        }
    }
    if wanted.values().any(|&count| count != 0) {
        return Err(VERIFY);
    }
    Ok(())
}
