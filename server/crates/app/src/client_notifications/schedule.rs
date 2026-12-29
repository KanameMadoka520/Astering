//! Only personal, visible tasks contribute to any count, projection or alarm.
//! Resolve nearest ancestor once per project; direct task rows override it.
use crate::{Result, tasks::routine::reminder_windows};
use chrono::{DateTime, Duration, NaiveDateTime, Utc};
use chrono_tz::Tz;
use serde::Serialize;
use serde_json::{Value, json};
use sqlx::PgConnection;

const TASK_LIMIT: usize = 200;
const REMINDER_LIMIT: usize = 512;
const PERSONAL:&str="WITH inherited AS (
    SELECT DISTINCT ON(a.project_id) a.project_id,s.muted FROM project_ancestors a
    JOIN subscriptions s ON s.entity_type=2 AND s.entity_id=a.ancestor_id AND s.user_id=$1
    WHERE a.project_id=ANY($2) ORDER BY a.project_id,a.depth
),personal AS (
    SELECT t.id,t.project_id,SUBSTR(t.title,1,100) title,t.start_date,t.end_date,t.due_date,
        t.all_day,t.all_day_start,t.all_day_end,t.updated
    FROM tasks t JOIN projects p ON t.project_id=p.id
    LEFT JOIN inherited s ON s.project_id=t.project_id
    LEFT JOIN subscriptions ds ON ds.user_id=$1 AND ds.entity_type=3 AND ds.entity_id=t.id
    WHERE t.project_id=ANY($2) AND NOT p.is_archived AND t.deleted_at IS NULL AND NOT coalesce(t.done,false)
    AND (t.created_by_id=$1 OR EXISTS(SELECT FROM task_assignees a WHERE a.task_id=t.id AND a.user_id=$1)
        OR NOT coalesce(ds.muted,s.muted,true))
)";
const CLASSIFY: &str = ",classified AS (
    SELECT *, due_date>timestamp '0001-01-01' AND due_date<$3 AS overdue,
        due_date>=$3 AND due_date<$4 AS due,
        ((start_date>=$3 AND start_date<$4) OR (end_date>=$3 AND end_date<$4)
        OR (all_day AND all_day_start<=$5 AND all_day_end>$6)) AS upcoming
    FROM personal
)";

pub(super) struct Window<'a> {
    pub uid: i64,
    pub projects: &'a [i64],
    pub now: DateTime<Utc>,
    pub end: DateTime<Utc>,
}

#[derive(sqlx::FromRow)]
struct Task {
    id: i64,
    project_id: i64,
    title: String,
    updated: NaiveDateTime,
    start_date: Option<NaiveDateTime>,
    end_date: Option<NaiveDateTime>,
    due_date: Option<NaiveDateTime>,
    all_day: bool,
    all_day_start: String,
    all_day_end: String,
}
fn instant(t: Option<NaiveDateTime>) -> Option<DateTime<Utc>> {
    t.map(|t| t.and_utc())
        .filter(|t| *t >= DateTime::UNIX_EPOCH)
}
impl Task {
    fn payload(self) -> Value {
        json!({"id":self.id,"project_id":self.project_id,"title":self.title,
            "start_at":instant(self.start_date),"end_at":instant(self.end_date),"due_at":instant(self.due_date),
            "all_day":self.all_day,"all_day_start":self.all_day_start,"all_day_end":self.all_day_end,
            "updated_at":self.updated.and_utc()})
    }
}

#[derive(Serialize)]
pub(super) struct Reminder {
    key: String,
    source: &'static str,
    task_id: i64,
    project_id: i64,
    title: String,
    trigger_at: DateTime<Utc>,
    task_updated_at: DateTime<Utc>,
}

#[derive(sqlx::FromRow)]
struct Explicit {
    id: i64,
    task_id: i64,
    project_id: i64,
    title: String,
    updated: NaiveDateTime,
    reminder: NaiveDateTime,
    routine: bool,
    offset_seconds: i64,
}

pub(crate) fn routine_at(
    (start, end): (NaiveDateTime, NaiveDateTime),
    offset: i64,
) -> Option<NaiveDateTime> {
    if !(-315_360_000..=0).contains(&offset) {
        return None;
    }
    end.checked_add_signed(Duration::seconds(offset))
        .filter(|at| *at >= start)
}

impl Window<'_> {
    pub async fn tasks(&self, db: &mut PgConnection, tz: Tz) -> Result<(Vec<Value>, bool, Value)> {
        let first = self.now.with_timezone(&tz).date_naive().to_string();
        let last = self.end.with_timezone(&tz).date_naive().to_string();
        let (open, overdue, due, upcoming) =
            sqlx::query_as::<_, (i64, i64, i64, i64)>(const_str::concat!(
                PERSONAL,
                CLASSIFY,
                " SELECT count(*),count(*) FILTER(WHERE overdue),
            count(*) FILTER(WHERE due),count(*) FILTER(WHERE upcoming) FROM classified"
            ))
            .bind(self.uid)
            .bind(self.projects)
            .bind(self.now.naive_utc())
            .bind(self.end.naive_utc())
            .bind(&last)
            .bind(&first)
            .fetch_one(&mut *db)
            .await?;
        let rows = sqlx::query_as::<_, Task>(const_str::concat!(
            PERSONAL,
            CLASSIFY,
            "
            SELECT * FROM classified WHERE overdue OR due OR upcoming ORDER BY id LIMIT $7"
        ))
        .bind(self.uid)
        .bind(self.projects)
        .bind(self.now.naive_utc())
        .bind(self.end.naive_utc())
        .bind(last)
        .bind(first)
        .bind((TASK_LIMIT + 1) as i64)
        .fetch_all(db)
        .await?;
        let complete = rows.len() <= TASK_LIMIT;
        Ok((
            rows.into_iter()
                .take(TASK_LIMIT)
                .map(Task::payload)
                .collect(),
            complete,
            json!({"personal_open":open,"overdue":overdue,"due_in_window":due,"upcoming":upcoming}),
        ))
    }

    pub async fn reminders(&self, db: &mut PgConnection) -> Result<(Vec<Reminder>, bool)> {
        let (mut out, mut complete) = self.explicit(db).await?;
        // A saved reminder anywhere on the task disables both fallback dates.
        let dates=sqlx::query_as::<_,Task>(const_str::concat!(PERSONAL, "
            SELECT * FROM personal t WHERE NOT EXISTS (SELECT FROM task_reminders r WHERE r.task_id=t.id)
            AND ((NOT all_day AND start_date>=$3 AND start_date<$4) OR (due_date>=$3 AND due_date<$4))
            ORDER BY id LIMIT $5"))
            .bind(self.uid).bind(self.projects).bind(self.now.naive_utc()).bind(self.end.naive_utc())
            .bind((REMINDER_LIMIT+1) as i64).fetch_all(&mut *db).await?;
        complete &= dates.len() <= REMINDER_LIMIT;
        for t in dates.into_iter().take(REMINDER_LIMIT) {
            for (source, date) in [
                ("start", t.start_date.filter(|_| !t.all_day)),
                ("due", t.due_date),
            ] {
                if let Some(trigger_at) =
                    instant(date).filter(|at| (self.now..self.end).contains(at))
                {
                    out.push(Reminder {
                        key: format!("task:{}:{source}", t.id),
                        source,
                        task_id: t.id,
                        project_id: t.project_id,
                        title: t.title.clone(),
                        trigger_at,
                        task_updated_at: t.updated.and_utc(),
                    });
                }
            }
        }
        out.sort_unstable_by(|a, b| {
            a.trigger_at
                .cmp(&b.trigger_at)
                .then_with(|| a.key.cmp(&b.key))
        });
        complete &= out.len() <= REMINDER_LIMIT;
        out.truncate(REMINDER_LIMIT);
        Ok((out, complete))
    }

    // Keyset pages avoid starvation behind completed or stale routine rows.
    // Evaluate every page at one clock instant and in one database snapshot.
    async fn explicit(&self, db: &mut PgConnection) -> Result<(Vec<Reminder>, bool)> {
        let mut out = Vec::new();
        let mut cursor = 0i64;
        const EXPLICIT:&str=const_str::concat!(PERSONAL, "
            SELECT r.id,r.task_id,t.project_id,t.title,t.updated,r.reminder,
                r.relative_to IS NOT DISTINCT FROM 'routine_period_end' AS routine,
                coalesce(r.relative_period,0) AS offset_seconds
            FROM task_reminders r JOIN personal t ON t.id=r.task_id
            WHERE r.id>$5 AND (
                (r.relative_to IS DISTINCT FROM 'routine_period_end' AND r.reminder>=$3 AND r.reminder<$4) OR
                (r.relative_to='routine_period_end' AND EXISTS(
                 SELECT FROM task_routines tr WHERE tr.task_id=t.id AND tr.enabled AND NOT tr.paused)))
            ORDER BY r.id LIMIT 200");
        loop {
            let rows = sqlx::query_as::<_, Explicit>(EXPLICIT)
                .bind(self.uid)
                .bind(self.projects)
                .bind(self.now.naive_utc())
                .bind(self.end.naive_utc())
                .bind(cursor)
                .fetch_all(&mut *db)
                .await?;
            let more = rows.len() == 200;
            let ids: Vec<_> = rows
                .iter()
                .filter(|r| r.routine)
                .map(|r| r.task_id)
                .collect();
            let windows = if ids.is_empty() {
                Default::default()
            } else {
                reminder_windows(db, &ids, self.now).await?
            };
            for r in rows {
                cursor = r.id;
                let trigger_at = if r.routine {
                    let Some(at) = windows
                        .get(&r.task_id)
                        .and_then(|w| routine_at(*w, r.offset_seconds))
                    else {
                        continue;
                    };
                    at.and_utc()
                } else {
                    r.reminder.and_utc()
                };
                if !(self.now..self.end).contains(&trigger_at) {
                    continue;
                }
                if out.len() == REMINDER_LIMIT {
                    return Ok((out, false));
                }
                out.push(Reminder {
                    key: format!("reminder:{}", r.id),
                    source: "explicit",
                    task_id: r.task_id,
                    project_id: r.project_id,
                    title: r.title,
                    trigger_at,
                    task_updated_at: r.updated.and_utc(),
                });
            }
            if !more {
                return Ok((out, true));
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn shorter_dst_period_rejects_stale_alarms() {
        let start = DateTime::UNIX_EPOCH.naive_utc();
        let end = start + Duration::hours(23);
        assert_eq!(routine_at((start, end), -86400), None);
        assert_eq!(routine_at((start, end), -82800), Some(start));
        assert_eq!(routine_at((start, end), 0), Some(end));
        assert_eq!(routine_at((start, end), i64::MIN), None);
        assert_eq!(instant(Some(start - Duration::seconds(1))), None);
    }
}
