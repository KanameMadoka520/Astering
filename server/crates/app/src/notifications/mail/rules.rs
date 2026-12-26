use super::*;

// .81 reminder and overdue audiences are the union of assignees, the task
// creator and effective subscribers. Explicit mute overrides the nearest
// subscription, but cannot turn off a creator's personal reminder preference.
#[derive(sqlx::FromRow)]
pub(super) struct Target {
    pub id: i64,
    pub email: String,
    pub language: String,
    pub timezone: String,
    pub daily: String,
    pub reminders: bool,
    pub overdue: bool,
}
impl Target {
    pub async fn current(db: &mut PgConnection, id: i64) -> Result<Option<Self>> {
        Ok(sqlx::query_as(
            "SELECT id,coalesce(email,'') AS email,coalesce(language,'') AS language,
        coalesce(timezone,'') AS timezone,overdue_tasks_reminders_time AS daily,
        coalesce(email_reminders_enabled,false) AS reminders,
        coalesce(overdue_tasks_reminders_enabled,false) AS overdue
        FROM users WHERE id=$1 AND status=0 AND coalesce(bot_owner_id,0)=0
        AND nullif(deletion_scheduled_at,timestamp '0001-01-01') IS NULL",
        )
        .bind(id)
        .fetch_optional(db)
        .await?)
    }
    pub fn zone(&self, default: Tz) -> Option<Tz> {
        if self.timezone.is_empty() {
            Some(default)
        } else {
            self.timezone.parse().ok()
        }
    }
    pub fn zh(&self) -> bool {
        self.language.to_ascii_lowercase().starts_with("zh")
    }
}
#[derive(sqlx::FromRow)]
pub(super) struct Row {
    pub id: i64,
    pub project_id: i64,
    pub title: String,
    pub project: String,
    pub due_date: NaiveDateTime,
    pub assigned: bool,
}
pub(super) async fn overdue(
    db: &mut PgConnection,
    target: &Target,
    at: NaiveDateTime,
    subset: Option<&[i64]>,
) -> Result<Vec<Row>> {
    let visible = Access::for_user(db, target.id).await?.ids();
    if visible.is_empty() {
        return Ok(vec![]);
    }
    Ok(sqlx::query_as("WITH inherited AS (
      SELECT DISTINCT ON(a.project_id) a.project_id,s.muted
      FROM project_ancestors a JOIN subscriptions s ON s.entity_type=2 AND s.entity_id=a.ancestor_id
      WHERE a.project_id=ANY($2) AND s.user_id=$1 ORDER BY a.project_id,a.depth)
    SELECT t.id,t.project_id,left(t.title,250) AS title,left(p.title,250) AS project,t.due_date,
        assignee.user_id IS NOT NULL AS assigned
    FROM tasks t JOIN projects p ON t.project_id=p.id
    LEFT JOIN inherited s ON s.project_id=t.project_id
    LEFT JOIN subscriptions ds ON ds.user_id=$1 AND ds.entity_type=3 AND ds.entity_id=t.id
    LEFT JOIN task_assignees assignee ON assignee.user_id=$1 AND assignee.task_id=t.id
    WHERE t.project_id=ANY($2) AND NOT p.is_archived AND t.deleted_at IS NULL
      AND NOT coalesce(t.done,false) AND t.due_date>timestamp '0001-01-01' AND t.due_date<$3
      AND ($4::bigint[] IS NULL OR t.id=ANY($4))
      AND (t.created_by_id=$1 OR assignee.user_id IS NOT NULL OR NOT coalesce(ds.muted,s.muted,true))
    ORDER BY t.due_date,t.id LIMIT 10000")
      .bind(target.id).bind(&visible).bind(at).bind(subset).fetch_all(db).await?)
}

// Re-check current access, membership and delivery context even though the
// .81 row was valid when created. Build no email from a stale project grant.
pub(super) async fn allowed(
    db: &mut PgConnection,
    target: &Target,
    pid: i64,
    event: &Event,
) -> Result<bool> {
    let e = &event.notification;
    let uid = target.id;
    if event.name == "team.member.added" {
        let team = e["team"]["id"].as_i64().unwrap_or_default();
        return Ok(team > 0
            && e["member"]["id"] == uid
            && sqlx::query_scalar(
                "SELECT EXISTS(SELECT FROM team_members WHERE user_id=$1 AND team_id=$2)",
            )
            .bind(uid)
            .bind(team)
            .fetch_one(db)
            .await?);
    }
    if pid <= 0
        || Access::for_user(db, uid)
            .await?
            .permission(ProjectId(pid))
            .is_err()
    {
        return Ok(false);
    }
    if event.name == "project.created" {
        return Ok(e["project"]["id"] == pid
            && subscriptions::projects(db, uid, &[pid])
                .await?
                .contains_key(&pid));
    }
    let Some(task) = e["task"]["id"].as_i64().filter(|v| *v > 0) else {
        return Ok(false);
    };
    if e["task"]["project_id"] != pid {
        return Ok(false);
    }
    let subscribed=sqlx::query_as::<_,(bool,bool,bool,bool)>(
    "SELECT NOT coalesce((
        SELECT muted FROM subscriptions WHERE user_id=$1 AND entity_type=3 AND entity_id=$3 LIMIT 1
      ),(
        SELECT s.muted FROM subscriptions s JOIN project_ancestors a ON a.ancestor_id=s.entity_id
        WHERE s.user_id=$1 AND s.entity_type=2 AND a.project_id=$2 ORDER BY a.depth LIMIT 1
      ),true), t.deleted_at IS NOT NULL, coalesce(t.done,false) OR p.is_archived,
      coalesce(t.created_by_id=$1,false) OR EXISTS(SELECT FROM task_assignees WHERE task_id=$3 AND user_id=$1)
      FROM tasks t JOIN projects p ON p.id=t.project_id WHERE t.id=$3 AND t.project_id=$2")
    .bind(uid).bind(pid).bind(task).fetch_optional(&mut *db).await?;
    let Some((following, deleted, finished, personal)) = subscribed else {
        return Ok(false);
    };
    if deleted || event.name == "task.deleted" {
        return Ok(following && deleted && event.name == "task.deleted");
    }
    Ok(match event.name.as_str() {
        "task.reminder" => {
            let id = e["reminder_key"]
                .as_str()
                .and_then(|s| s.strip_prefix("reminder:"))
                .and_then(|s| s.parse::<i64>().ok())
                .unwrap_or_default();
            target.reminders
                && !finished
                && (personal || following)
                && id > 0
                && sqlx::query_scalar(
                    "SELECT EXISTS(SELECT FROM task_reminders WHERE id=$1 AND task_id=$2)",
                )
                .bind(id)
                .bind(task)
                .fetch_one(db)
                .await?
        }
        "task.comment" => {
            let comment = e["comment"]["id"].as_i64().unwrap_or_default();
            (following || e["mentioned"] == true)
                && comment > 0
                && sqlx::query_scalar(
                    "SELECT EXISTS(SELECT FROM task_comments WHERE task_id=$1 AND id=$2)",
                )
                .bind(task)
                .bind(comment)
                .fetch_one(db)
                .await?
        }
        "task.mentioned" => true,
        "task.created" | "task.assigned" => following,
        _ => false,
    })
}
