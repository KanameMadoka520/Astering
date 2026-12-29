//! Portable task backups contain facts, never grants or portable user IDs.
//! Unlike project version rollback these facts belong to entirely new tasks.
use super::{DateTime, NaiveDate, PgConnection, Problem, Result, Settings, Utc, Value, period};
use chrono::Datelike;
use serde::Deserialize;
use std::collections::HashSet;

#[derive(Debug)]
pub(crate) struct Routine {
    settings: Settings,
    created: Option<DateTime<Utc>>,
    updated: Option<DateTime<Utc>>,
    history: History,
}

#[derive(Default, Debug, Deserialize)]
#[serde(deny_unknown_fields)]
struct History {
    checkins: Vec<CheckIn>,
    progress: Vec<Progress>,
}
#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
struct CheckIn {
    local_date: NaiveDate,
    timezone: String,
    completed_at: DateTime<Utc>,
}
#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
struct Progress {
    schedule_key: String,
    local_date: NaiveDate,
    period: String,
    timezone: String,
    period_start_at: DateTime<Utc>,
    period_end_at: DateTime<Utc>,
    amount: i64,
    target: i64,
    unit: String,
    completed_at: Option<DateTime<Utc>>,
    created: DateTime<Utc>,
    updated: DateTime<Utc>,
}

fn timestamp(value: &Value) -> Result<Option<DateTime<Utc>>> {
    if value.is_null() || value.as_str().is_some_and(|s| s.starts_with("0001-")) {
        return Ok(None);
    }
    let at = DateTime::<Utc>::deserialize(value).map_err(|_| Problem::invalid())?;
    if !(1..=9999).contains(&at.year()) {
        return Err(Problem::invalid());
    }
    Ok(Some(at))
}

impl History {
    fn validate(&self) -> Result<()> {
        let mut dates = HashSet::new();
        for row in &self.checkins {
            if !dates.insert(row.local_date) || row.timezone.parse::<chrono_tz::Tz>().is_err() {
                return Err(Problem::invalid());
            }
        }
        let mut periods = HashSet::new();
        for row in &self.progress {
            if row.schedule_key.len() != 64
                || !row.schedule_key.bytes().all(|b| b.is_ascii_hexdigit())
                || !periods.insert((&row.schedule_key, row.local_date))
                || !matches!(row.period.as_str(), "daily" | "weekly" | "monthly")
                || row.timezone.parse::<chrono_tz::Tz>().is_err()
                || !(1..=period::MAX).contains(&row.target)
                || !(0..=period::MAX).contains(&row.amount)
                || row.unit.chars().count() > 40
                || row.unit.contains('\0')
                || row.period_start_at >= row.period_end_at
                || row.period_end_at - row.period_start_at > chrono::Duration::days(33)
                || row.completed_at.is_some() != (row.amount >= row.target)
            {
                return Err(Problem::invalid());
            }
        }
        Ok(())
    }

    /// .81 exports only a projection. Reconstruct the exported period, not
    /// the one in progress on the destination when the ZIP is uploaded.
    fn projection(raw: &Value, cfg: &Settings, tz: chrono_tz::Tz) -> Result<Self> {
        let mut history = Self::default();
        let amount = raw["current_amount"].as_i64().unwrap_or_default();
        if amount == 0 {
            return Ok(history);
        }
        let start = timestamp(&raw["period_start_at"])?.ok_or_else(Problem::invalid)?;
        let end = timestamp(&raw["next_reset_at"])?.ok_or_else(Problem::invalid)?;
        let completed = timestamp(&raw["completed_at"])?;
        let local = start.with_timezone(&tz).date_naive();
        let key = cfg.key();
        if raw["schedule_key"] != key || raw["date"] != local.to_string() || end <= start {
            return Err(Problem::invalid());
        }
        if amount == 1 && cfg.legacy() {
            history.checkins.push(CheckIn {
                local_date: local,
                timezone: cfg.timezone.clone(),
                completed_at: completed.ok_or_else(Problem::invalid)?,
            });
        } else {
            // No per-event edit timestamp exists in the old projection.
            let recorded = completed.unwrap_or(start);
            history.progress.push(Progress {
                schedule_key: key,
                local_date: local,
                period: cfg.period.clone(),
                timezone: cfg.timezone.clone(),
                period_start_at: start,
                period_end_at: end,
                amount,
                target: cfg.target,
                unit: cfg.unit.clone(),
                completed_at: completed,
                created: recorded,
                updated: recorded,
            });
        }
        Ok(history)
    }
}

impl Routine {
    pub(crate) fn read(task: &Value) -> Result<Option<Box<Self>>> {
        let raw = &task["routine"];
        let facts = &task["aster_routine_history"];
        if raw.is_null() && facts.is_null() {
            return Ok(None);
        }
        let object = raw.as_object().ok_or_else(Problem::invalid)?;
        let mut fields = serde_json::Map::new();
        for key in [
            "enabled",
            "paused",
            "timezone",
            "period",
            "reset_hour",
            "reset_minute",
            "week_start",
            "month_day",
            "target",
            "unit",
            "revision",
        ] {
            if let Some(value) = object.get(key) {
                fields.insert(key.into(), value.clone());
            }
        }
        let mut settings: Settings =
            serde_json::from_value(Value::Object(fields)).map_err(|_| Problem::invalid())?;
        let tz = settings.normalize()?;
        if settings.revision >= period::MAX {
            return Err(Problem::invalid());
        }
        let history = if facts.is_null() {
            History::projection(raw, &settings, tz)?
        } else {
            History::deserialize(facts).map_err(|_| Problem::invalid())?
        };
        history.validate()?;
        Ok(Some(Box::new(Self {
            settings,
            history,
            created: timestamp(&raw["created"])?,
            updated: timestamp(&raw["updated"])?,
        })))
    }

    pub(crate) fn count(&self) -> usize {
        1 + self.history.checkins.len() + self.history.progress.len()
    }
    pub(crate) fn enabled(&self) -> bool {
        self.settings.enabled
    }
}

/// Keep restore work bounded by the import item limit. All inserts share
/// the import transaction. Use no external account numbers for history.
pub(crate) async fn save<'a>(
    db: &mut PgConnection,
    entries: impl Iterator<Item = (i64, &'a Routine)>,
) -> Result<()> {
    let entries: Vec<_> = entries.collect();
    if entries.is_empty() {
        return Ok(());
    }
    let mut checks = Vec::new();
    let mut periods = Vec::new();
    for &(task, routine) in &entries {
        checks.extend(routine.history.checkins.iter().map(|row| (task, row)));
        periods.extend(routine.history.progress.iter().map(|row| (task, row)));
    }
    let now = Utc::now();
    for block in entries.chunks(256) {
        let mut q = sqlx::QueryBuilder::new(
            "INSERT INTO task_routines(task_id,enabled,paused,timezone,period,reset_hour,reset_minute,
             week_start,month_day,target,unit,revision,created,updated) "
        );
        q.push_values(block, |mut out, &(task, routine)| {
            let cfg = &routine.settings;
            out.push_bind(task)
                .push_bind(cfg.enabled)
                .push_bind(cfg.paused)
                .push_bind(&cfg.timezone)
                .push_bind(&cfg.period)
                .push_bind(cfg.reset_hour)
                .push_bind(cfg.reset_minute)
                .push_bind(cfg.week_start)
                .push_bind(cfg.month_day)
                .push_bind(cfg.target)
                .push_bind(&cfg.unit)
                .push_bind(cfg.revision)
                .push_bind(routine.created.unwrap_or(now).naive_utc())
                .push_bind(
                    routine
                        .updated
                        .or(routine.created)
                        .unwrap_or(now)
                        .naive_utc(),
                );
        });
        q.build().execute(&mut *db).await?;
    }
    for block in checks.chunks(256) {
        let mut q = sqlx::QueryBuilder::new(
            "INSERT INTO task_routine_checkins(task_id,local_date,timezone,completed_at,completed_by_id) ",
        );
        q.push_values(block, |mut out, &(task, row)| {
            out.push_bind(task)
                .push_bind(row.local_date)
                .push_bind(&row.timezone)
                .push_bind(row.completed_at.naive_utc())
                .push("0");
        });
        q.build().execute(&mut *db).await?;
    }
    for block in periods.chunks(256) {
        let mut q = sqlx::QueryBuilder::new(
            "INSERT INTO task_routine_progress(task_id,schedule_key,local_date,period,timezone,
                period_start_at,period_end_at,amount,target,unit,completed_at,completed_by_id,updated_by_id,created,updated) "
        );
        q.push_values(block, |mut out, &(task, row)| {
            out.push_bind(task)
                .push_bind(&row.schedule_key)
                .push_bind(row.local_date)
                .push_bind(&row.period)
                .push_bind(&row.timezone)
                .push_bind(row.period_start_at.naive_utc())
                .push_bind(row.period_end_at.naive_utc())
                .push_bind(row.amount)
                .push_bind(row.target)
                .push_bind(&row.unit)
                .push_bind(row.completed_at.map(|v| v.naive_utc()))
                .push("0")
                .push("0")
                .push_bind(row.created.naive_utc())
                .push_bind(row.updated.naive_utc());
        });
        q.build().execute(&mut *db).await?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn previous() -> Value {
        let mut settings = Settings {
            enabled: true,
            timezone: "Asia/Shanghai".into(),
            ..Settings::default()
        };
        settings.normalize().unwrap();
        let mut routine = json!(settings);
        routine["current_amount"] = json!(1);
        routine["date"] = json!("2025-01-03");
        routine["period_start_at"] = json!("2025-01-03T00:00:00+08:00");
        routine["next_reset_at"] = json!("2025-01-04T00:00:00+08:00");
        routine["completed_at"] = json!("2025-01-02T18:14:00Z");
        routine["completed_by_id"] = json!(340);
        routine["schedule_key"] = json!(settings.key());
        json!({"routine":routine})
    }

    #[test]
    fn old_projection_keeps_the_exported_local_date_and_never_uses_import_time() {
        let mut task = previous();
        let stored = Routine::read(&task).unwrap().unwrap();
        assert_eq!(stored.count(), 2);
        assert_eq!(
            stored.history.checkins[0].local_date.to_string(),
            "2025-01-03"
        );
        assert_eq!(
            stored.history.checkins[0]
                .completed_at
                .date_naive()
                .to_string(),
            "2025-01-02"
        );
        task["routine"]["date"] = json!("2025-01-02");
        assert!(Routine::read(&task).is_err());
    }
    #[test]
    fn full_history_is_authoritative_without_replaying_a_projection() {
        let mut task = previous();
        let row = json!({"local_date":"2025-01-02","timezone":"UTC","completed_at":"2025-01-02T00:30:45Z"});
        task["aster_routine_history"] = json!({"checkins":[row],"progress":[]});
        let restored = Routine::read(&task).unwrap().unwrap();
        assert_eq!(restored.count(), 2);
        assert_eq!(
            restored.history.checkins[0].local_date.to_string(),
            "2025-01-02"
        );
        task["aster_routine_history"]["checkins"][0]["completed_by_id"] = json!(22);
        assert!(Routine::read(&task).is_err());
        task["aster_routine_history"]["checkins"] = json!([row, row]);
        assert!(Routine::read(&task).is_err());
    }
}
