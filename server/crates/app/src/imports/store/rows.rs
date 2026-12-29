use super::*;
use crate::access::ProjectId;
pub(super) struct Lanes {
    board: i64,
    ids: Vec<i64>,
    default: i64,
    done: i64,
}

pub(super) async fn lanes(
    db: &mut PgConnection,
    user: i64,
    project: ProjectId,
    names: &[String],
) -> Result<Lanes> {
    let (board,mut default,mut done)=sqlx::query_as::<_,(i64,i64,i64)>(
        "SELECT id,default_bucket_id,done_bucket_id FROM project_views WHERE project_id=$1 AND view_kind=3 AND bucket_configuration_mode=1"
    ).bind(project).fetch_one(&mut *db).await?;
    let mut ids = Vec::new();
    if !names.is_empty() {
        // Remove only the new project's automatically seeded lanes.
        sqlx::query("DELETE FROM buckets WHERE project_view_id=$1")
            .bind(board)
            .execute(&mut *db)
            .await?;
        ids=sqlx::query_scalar("WITH lanes AS (
           INSERT INTO buckets(project_view_id,title,position,created_by_id,created,updated)
           SELECT $1,name,ord*65536.0,$2,now(),now() FROM unnest($3::text[]) WITH ORDINALITY AS lane(name,ord)
           RETURNING id,position) SELECT id FROM lanes ORDER BY position")
            .bind(board).bind(user).bind(names).fetch_all(&mut *db).await?;
        default = *ids.first().ok_or_else(Problem::invalid)?;
        done = 0;
        sqlx::query("UPDATE project_views SET default_bucket_id=$2,done_bucket_id=0 WHERE id=$1")
            .bind(board)
            .bind(default)
            .execute(&mut *db)
            .await?;
    }
    Ok(Lanes {
        board,
        ids,
        default,
        done,
    })
}

/// Allocate from the destination's sequences only. Parent-first insertion
/// and view order do not necessarily follow the exported numeric keys.
async fn fresh_keys(db: &mut PgConnection, table: &'static str, count: usize) -> Result<Vec<i64>> {
    if count == 0 {
        return Ok(Vec::new());
    }
    let mut fresh = sqlx::query_scalar::<_, i64>(
        "SELECT nextval(pg_get_serial_sequence($1,'id')) FROM generate_series(1,$2)",
    )
    .bind(table)
    .bind(count as i32)
    .fetch_all(db)
    .await?;
    if fresh.len() != count {
        return Err(Problem::conflict());
    }
    fresh.sort_unstable();
    Ok(fresh)
}

pub(super) async fn reserve_projects(
    db: &mut PgConnection,
    projects: &[Project],
) -> Result<HashMap<i64, i64>> {
    let mut source: Vec<_> = projects.iter().map(|p| p.id).collect();
    source.sort_unstable();
    let fresh = fresh_keys(db, "projects", source.len()).await?;
    Ok(source.into_iter().zip(fresh).collect())
}

/// Allocate fresh IDs in the order of the original global task keys, even
/// when task indices, project traversal and per-view positions disagree.
/// A saved "id > X" rule then still separates the same two sets of cards.
pub(super) async fn reserve_ids(
    db: &mut PgConnection,
    projects: &[Project],
) -> Result<HashMap<i64, Vec<i64>>> {
    let mut keys = Vec::new();
    let mut ids = HashMap::new();
    for project in projects {
        ids.insert(project.id, vec![0; project.tasks.len()]);
        keys.extend(
            project
                .tasks
                .iter()
                .enumerate()
                .map(|(i, task)| (task.id, project.id, i)),
        );
    }
    keys.sort_unstable();
    let fresh = fresh_keys(db, "tasks", keys.len()).await?;
    for ((_, project, i), id) in keys.into_iter().zip(fresh) {
        ids.get_mut(&project).ok_or_else(Problem::invalid)?[i] = id;
    }
    Ok(ids)
}

pub(super) async fn create(
    db: &mut PgConnection,
    user: i64,
    project: ProjectId,
    tasks: &[Task],
    lanes: Option<&Lanes>,
    reserved: Option<Vec<i64>>,
) -> Result<Vec<i64>> {
    let mut ids = Vec::with_capacity(tasks.len());
    for block in tasks.chunks(256) {
        let first = ids.len() as i64 + 1;
        let mut sql = sqlx::QueryBuilder::new(
            "INSERT INTO tasks(id,title,description,project_id,done,done_at,due_date,repeat_after,priority,start_date,end_date,hex_color,percent_done,index,uid,created,updated,created_by_id) ",
        );
        sql.push_values(block.iter().enumerate(), |mut row, (i, t)| {
            let created = t.created.unwrap_or_else(chrono::Utc::now);
            let done_at = t.done.then(|| t.done_at.unwrap_or(created).naive_utc());
            if let Some(keys) = &reserved {
                row.push_bind(keys[ids.len() + i]);
            } else {
                row.push("DEFAULT");
            }
            row.push_bind(&t.title)
                .push_bind(&t.description)
                .push_bind(project)
                .push_bind(t.done)
                .push_bind(done_at)
                .push_bind(t.due.map(|d| d.naive_utc()))
                .push("0")
                .push_bind(t.priority)
                .push_bind(t.start.map(|d| d.naive_utc()))
                .push_bind(t.end.map(|d| d.naive_utc()))
                .push_bind(&t.hex_color)
                .push_bind(t.percent_done)
                .push_bind(t.index.unwrap_or(first + i as i64))
                .push_bind(uuid::Uuid::new_v4().to_string())
                .push_bind(created.naive_utc())
                .push_bind(
                    t.updated
                        .map(|d| d.naive_utc())
                        .unwrap_or_else(|| chrono::Utc::now().naive_utc()),
                )
                .push_bind(user);
        });
        let mut rows = sql
            .push(" RETURNING index,id")
            .build_query_as::<(i64, i64)>()
            .fetch_all(&mut *db)
            .await?;
        rows.sort_unstable_by_key(|r| r.0);
        if rows.len() != block.len() {
            return Err(Problem::conflict());
        }
        ids.extend(rows.into_iter().map(|(_, id)| id));
    }
    if ids.is_empty() {
        return Ok(ids);
    }
    let buckets = lanes.map(|lanes| {
        tasks
            .iter()
            .map(|t| {
                t.bucket
                    .map(|idx| lanes.ids[idx])
                    .unwrap_or(if t.done && lanes.done > 0 {
                        lanes.done
                    } else {
                        lanes.default
                    })
            })
            .collect::<Vec<_>>()
    });
    let favorites = tasks.iter().map(|t| t.favorite).collect::<Vec<_>>();
    let last_index = tasks
        .last()
        .and_then(|task| task.index)
        .unwrap_or(ids.len() as i64);
    sqlx::query("WITH staged AS (
        SELECT id,bucket,favorite,ord FROM unnest($1::bigint[],$2::bigint[],$6::boolean[])
        WITH ORDINALITY AS t(id,bucket,favorite,ord)
        ), counter AS (
        UPDATE project_task_counters SET last_index=$7 WHERE project_id=$3
        ), slots AS (
        INSERT INTO task_positions(task_id,project_view_id,position)
        SELECT s.id,v.id,s.ord*65536.0 FROM staged s CROSS JOIN project_views v WHERE v.project_id=$3
        ), follows AS (
        INSERT INTO subscriptions(entity_type,entity_id,user_id,created,muted)
        SELECT 3,id,$5,now(),false FROM staged ON CONFLICT DO NOTHING
        ), stars AS (
        INSERT INTO favorites(entity_id,user_id,kind)
        SELECT id,$5,1 FROM staged WHERE favorite ON CONFLICT DO NOTHING
        ) INSERT INTO task_buckets(task_id,bucket_id,project_view_id)
        SELECT id,bucket,$4::bigint FROM staged WHERE $4::bigint IS NOT NULL")
        .bind(&ids).bind(buckets).bind(project).bind(lanes.map(|lane|lane.board)).bind(user).bind(favorites).bind(last_index)
        .execute(&mut *db).await?;
    // Period-end reminders need the restored schedule to be present before
    // computing the next trigger. Historical windows remain at their dates.
    crate::tasks::routine::archive::save(
        db,
        ids.iter()
            .zip(tasks)
            .filter_map(|(&id, task)| task.routine.as_deref().map(|routine| (id, routine))),
    )
    .await?;
    for (&id, task) in ids.iter().zip(tasks) {
        if !task.all_day
            && task.all_day_start.is_empty()
            && task.all_day_end.is_empty()
            && task.repeat_after == 0
            && task.repeat_mode == 0
            && task.reminders.is_empty()
            && task.reminder.is_none()
            && task.reminder_at.is_none()
        {
            continue;
        }
        use crate::mutations::schedule::{Reminder, Schedule};
        let mut reminders = task.reminders.clone();
        if let Some(offset) = task.reminder {
            reminders.push(Reminder {
                relative_period: offset,
                relative_to: "due_date".to_string(),
                reminder: None,
            });
        }
        if let Some(at) = task.reminder_at {
            reminders.push(Reminder {
                reminder: Some(at),
                ..Default::default()
            });
        }
        let schedule = Schedule {
            start_date: task.start,
            end_date: task.end,
            due_date: task.due,
            all_day: task.all_day,
            all_day_start: task.all_day_start.clone(),
            all_day_end: task.all_day_end.clone(),
            reminders: Some(reminders),
        };
        schedule.validate(task.repeat_after, task.repeat_mode)?;
        schedule
            .save(db, TaskId(id), task.repeat_after, task.repeat_mode)
            .await?;
    }
    Ok(ids)
}

pub(super) async fn rewrite(
    db: &mut PgConnection,
    app: &Application,
    user: i64,
    task: &Task,
    id: i64,
    links: crate::drive::import::Links,
) -> Result<()> {
    let html = links.rewrite(app, &task.description, task.id, id)?;
    if html != task.description || links.cover.is_some() {
        sqlx::query("UPDATE tasks SET description=$2,cover_image_attachment_id=$3 WHERE id=$1")
            .bind(id)
            .bind(html)
            .bind(links.cover.unwrap_or_default())
            .execute(&mut *db)
            .await?;
    }
    for comment in &task.comments {
        let text = links.rewrite(app, &comment.text, task.id, id)?;
        sqlx::query("INSERT INTO task_comments(comment,author_id,task_id,created,updated) VALUES($1,$2,$3,coalesce($4,now()),coalesce($4,now()))")
            .bind(text).bind(user).bind(id).bind(comment.created.map(|d|d.naive_utc())).execute(&mut *db).await?;
    }
    Ok(())
}
