//! Civil all-day dates and instants are independent .81 fields. Never infer
//! an all-day task from midnight or carry a stale reminder across rescheduling.
mod advance;
use super::{Deserialize, PgConnection, Problem, Result, StatusCode, TaskId};
use chrono::{DateTime, Datelike, Duration, NaiveDate, NaiveDateTime, Utc};
use std::collections::BTreeMap;

#[derive(Default, Deserialize)]
#[serde(default)]
pub(crate) struct Schedule {
    pub(crate) start_date: Option<DateTime<Utc>>,
    pub(crate) end_date: Option<DateTime<Utc>>,
    pub(crate) due_date: Option<DateTime<Utc>>,
    pub(crate) all_day: bool,
    pub(crate) all_day_start: String,
    pub(crate) all_day_end: String,
    #[serde(default, deserialize_with = "crate::object::optional_array")]
    pub(crate) reminders: Option<Vec<Reminder>>,
}
#[derive(Clone, Debug, Default, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub(crate) struct Reminder {
    pub(crate) reminder: Option<DateTime<Utc>>,
    pub(crate) relative_period: i64,
    pub(crate) relative_to: String,
}
fn zero() -> NaiveDateTime {
    NaiveDate::from_ymd_opt(1, 1, 1)
        .unwrap()
        .and_time(chrono::NaiveTime::MIN)
}
fn civil(text: &str) -> Result<NaiveDate> {
    text.parse::<NaiveDate>()
        .ok()
        .filter(|d| (1970..=9998).contains(&d.year()) && text == d.to_string())
        .ok_or_else(Problem::invalid)
}
fn instant(t: Option<DateTime<Utc>>) -> Option<NaiveDateTime> {
    t.map(|t| t.naive_utc()).filter(|date| *date != zero())
}

pub(super) fn field(name: &str) -> bool {
    matches!(
        name,
        "start_date"
            | "end_date"
            | "due_date"
            | "all_day"
            | "all_day_start"
            | "all_day_end"
            | "reminders"
            | "repeat_after"
            | "repeat_mode"
    )
}
impl Schedule {
    pub(super) fn supplied(&self) -> bool {
        self.all_day
            || self.start_date.is_some()
            || self.end_date.is_some()
            || self.due_date.is_some()
            || self.reminders.as_ref().is_some_and(|rs| !rs.is_empty())
    }

    pub(crate) fn validate(&self, repeat_after: i64, repeat_mode: i64) -> Result<()> {
        if !(0..=10 * 365 * 86400).contains(&repeat_after) || !(0..=2).contains(&repeat_mode) {
            return Err(Problem::invalid());
        }
        if self.all_day {
            if civil(&self.all_day_start)? >= civil(&self.all_day_end)?
                || instant(self.start_date).is_some()
                || instant(self.end_date).is_some()
                || (repeat_mode != 1 && repeat_after % 86400 != 0)
            {
                return Err(Problem::invalid());
            }
        } else if !self.all_day_start.is_empty() || !self.all_day_end.is_empty() {
            return Err(Problem::invalid());
        }
        Ok(())
    }
    pub(crate) async fn save(
        &self,
        db: &mut PgConnection,
        id: TaskId,
        repeat_after: i64,
        repeat_mode: i64,
    ) -> Result<()> {
        self.validate(repeat_after, repeat_mode)?;
        if (repeat_after != 0 || repeat_mode != 0)
            && sqlx::query_scalar::<_, bool>(
                "SELECT EXISTS(SELECT FROM task_routines WHERE task_id=$1 AND enabled)",
            )
            .bind(id)
            .fetch_one(&mut *db)
            .await?
        {
            return Err(crate::tasks::routine::incompatible());
        }
        let offsets = self
            .reminders
            .iter()
            .flatten()
            .filter(|r| r.relative_to == "routine_period_end")
            .map(|r| r.relative_period)
            .collect::<Vec<_>>();
        let period_end = if offsets.is_empty() {
            None
        } else {
            Some(crate::tasks::routine::reminder_anchor(db, id, offsets).await?)
        };
        let start = instant(self.start_date);
        let end = instant(self.end_date);
        let due = instant(self.due_date);
        let mut unique = BTreeMap::new();
        for r in self.reminders.iter().flatten() {
            if r.relative_period.unsigned_abs() > 10 * 365 * 24 * 60 * 60 {
                return Err(Problem::invalid());
            }
            let anchor = match r.relative_to.as_str() {
                "start_date" => start,
                "end_date" => end,
                "due_date" => due,
                "" if r.relative_period == 0 => instant(r.reminder),
                "routine_period_end" => period_end,
                _ => {
                    return Err(Problem::Request(
                        StatusCode::BAD_REQUEST,
                        4022,
                        "Please provide what the reminder date is relative to",
                    ));
                }
            };
            let at = match anchor {
                Some(time) => time
                    .checked_add_signed(Duration::seconds(r.relative_period))
                    .ok_or_else(Problem::invalid)?,
                None => zero(),
            };
            let key = if r.relative_to.is_empty() {
                at.and_utc().timestamp()
            } else {
                r.relative_period
            };
            unique.insert((&r.relative_to, key), (r, at));
        }
        sqlx::query("UPDATE tasks SET start_date=$2,end_date=$3,due_date=$4,all_day=$5,all_day_start=$6,all_day_end=$7,repeat_after=$8,repeat_mode=$9 WHERE id=$1")
        .bind(id).bind(start).bind(end).bind(due).bind(self.all_day).bind(&self.all_day_start).bind(&self.all_day_end).bind(repeat_after).bind(repeat_mode as i32)
        .execute(&mut *db).await?;
        sqlx::query("DELETE FROM task_reminders WHERE task_id=$1")
            .bind(id)
            .execute(&mut *db)
            .await?;
        if !unique.is_empty() {
            let mut query = sqlx::QueryBuilder::new(
                "INSERT INTO task_reminders(task_id,reminder,relative_period,relative_to,created) ",
            );
            query.push_values(unique.values(), |mut row, (r, at)| {
                row.push_bind(id)
                    .push_bind(at)
                    .push_bind(r.relative_period)
                    .push_bind(&r.relative_to)
                    .push("now()");
            });
            query.build().execute(db).await?;
        }
        Ok(())
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn exclusive_end_and_utc_sentinel() {
        let mut s = Schedule {
            all_day: true,
            all_day_start: "2024-02-29".into(),
            all_day_end: "2024-03-01".into(),
            start_date: Some(zero().and_utc()),
            ..Default::default()
        };
        assert!(s.validate(86400, 0).is_ok());
        assert!(s.validate(300, 0).is_err());
        s.end_date = Some(Utc::now());
        assert!(s.validate(0, 0).is_err());
        s.end_date = None;
        s.all_day_end = s.all_day_start.clone();
        assert!(s.validate(0, 0).is_err());
    }
}
