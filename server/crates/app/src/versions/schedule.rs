//! .81 daily saves use the server's IANA zone at 03:00. Polling is opt-in in
//! migration labs. Schedule rows are also the multi-process execution lease.
use super::*;
use crate::object::NamedJson;

use chrono::{DateTime, Duration, TimeZone};
use chrono_tz::Tz;
use std::time::Duration as Sleep;
use tokio::task::JoinHandle;

fn zone(app: &Application) -> Result<Tz> {
    app.0.timezone.parse().map_err(|_| Problem::invalid())
}
fn next(now: DateTime<Utc>, zone: Tz, ran: bool) -> Result<NaiveDateTime> {
    let local = now.with_timezone(&zone);
    let at = local.date_naive().and_hms_opt(3, 0, 0).ok_or(INVALID)?;
    for days in i64::from(ran)..=2 {
        let day = at + Duration::days(days);
        // If a DST transition skips 03:00, use the next real minute.
        for minute in 0..=180 {
            if let Some(t) = zone
                .from_local_datetime(&(day + Duration::minutes(minute)))
                .earliest()
            {
                if t > now {
                    return Ok(t.naive_utc());
                }
                break;
            }
        }
    }
    Err(INVALID)
}
fn response(app: &Application, at: Option<NaiveDateTime>) -> Json<Value> {
    let mut data = json!({"enabled":at.is_some(),"time_zone":app.0.timezone});
    if let Some(t) = at {
        data["next_run_at"] = json!(t.and_utc());
    }
    app.envelope("ProjectVersionScheduleStatus", data)
}
async fn find(db: &mut PgConnection, p: i64) -> Result<Option<NaiveDateTime>> {
    Ok(
        sqlx::query_scalar("SELECT next_run_at FROM project_version_schedules WHERE project_id=$1")
            .bind(p)
            .fetch_optional(db)
            .await?,
    )
}
pub(super) async fn read(
    State(app): State<Application>,
    actor: SharedActor,
    VersionPath(p): VersionPath<i64>,
) -> Result<Json<Value>> {
    let mut tx = reader(&app, &actor, p, 2).await?;
    let at = find(&mut tx, p).await?;
    tx.commit().await?;
    Ok(response(&app, at))
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Setting {
    enabled: bool,
    #[serde(rename = "$schema")]
    _schema: Option<serde::de::IgnoredAny>,
}
pub(super) async fn put(
    State(app): State<Application>,
    actor: SharedActor,
    VersionPath(p): VersionPath<i64>,
    NamedJson(setting): NamedJson<Setting>,
) -> Result<Json<Value>> {
    change(app, actor, p, Some(setting.enabled), Value::Null).await
}
pub(super) async fn patch(
    State(app): State<Application>,
    actor: SharedActor,
    VersionPath(p): VersionPath<i64>,
    crate::partial::Document(ops): crate::partial::Document,
) -> Result<Json<Value>> {
    change(app, actor, p, None, ops).await
}
async fn change(
    app: Application,
    actor: SharedActor,
    p: i64,
    set: Option<bool>,
    ops: Value,
) -> Result<Json<Value>> {
    let (mut tx, archived, _) = begin(&app, &actor, p, 2).await?;
    let old = find(&mut tx, p).await?;
    let enabled = match set {
        Some(flag) => flag,
        None => crate::partial::scalar(json!({"enabled":old.is_some()}), ops)?["enabled"]
            .as_bool()
            .ok_or(INVALID)?,
    };
    let at = if !enabled {
        sqlx::query("DELETE FROM project_version_schedules WHERE project_id=$1")
            .bind(p)
            .execute(&mut *tx)
            .await?;
        None
    } else if archived {
        return Err(Problem::Request(
            StatusCode::PRECONDITION_FAILED,
            3008,
            "This project is archived.",
        ));
    } else if old.is_some() {
        old
    } else {
        let at = next(Utc::now(), zone(&app)?, false)?;
        sqlx::query("INSERT INTO project_version_schedules(project_id,next_run_at) VALUES($1,$2)")
            .bind(p)
            .bind(at)
            .execute(&mut *tx)
            .await?;
        Some(at)
    };
    tx.commit().await?;
    Ok(response(&app, at))
}

impl Application {
    pub async fn start_daily_history(
        &self,
    ) -> std::result::Result<Option<JoinHandle<()>>, &'static str> {
        match std::env::var("ASTERING_JOBS_PROJECT_VERSIONS") {
            Err(std::env::VarError::NotPresent) => return Ok(None),
            Ok(s) if s == "0" || s.eq_ignore_ascii_case("false") => return Ok(None),
            Ok(s) if s == "1" || s.eq_ignore_ascii_case("true") => {}
            _ => return Err("Expected ASTERING_JOBS_PROJECT_VERSIONS=0 or 1"),
        }
        let zone = zone(self).map_err(|_| "Invalid daily history time zone")?;
        due(self)
            .await
            .map_err(|_| "Project history schedules unavailable")?;
        let app = self.clone();
        Ok(Some(tokio::spawn(async move {
            while !app.0.stopping.is_cancelled() {
                if let Err(_err) = tick(&app, zone).await {
                    tracing::warn!("Failed to scan daily project history")
                }
                tokio::select! {
                    _=tokio::time::sleep(Sleep::from_secs(60))=>{},
                    _=app.0.stopping.cancelled()=>break,
                    _=app.0.pool.close_event()=>break
                }
            }
        })))
    }
}
async fn due(app: &Application) -> Result<Vec<(i64, NaiveDateTime)>> {
    Ok(sqlx::query_as("SELECT project_id,next_run_at FROM project_version_schedules JOIN projects ON id=project_id
      WHERE next_run_at<=now() ORDER BY next_run_at,project_id LIMIT 16").fetch_all(&app.0.pool).await?)
}
async fn tick(app: &Application, zone: Tz) -> Result<()> {
    for (p, at) in due(app).await? {
        if app.0.stopping.is_cancelled() {
            break;
        }
        if !matches!(
            tokio::time::timeout(Sleep::from_secs(45), save_due(app, p, at, zone)).await,
            Ok(Ok(()))
        ) {
            tracing::warn!(project = p, "Daily history rolled back; backing off");
            sqlx::query("UPDATE project_version_schedules SET next_run_at=now()+interval '15 minutes' WHERE project_id=$1 AND next_run_at=$2")
                .bind(p).bind(at).execute(&app.0.pool).await?;
        }
    }
    Ok(())
}

async fn save_due(app: &Application, p: i64, at: NaiveDateTime, zone: Tz) -> Result<()> {
    let _slot = slot().await?;
    let mut tx = app.0.pool.begin().await?;
    let archived = guard(&mut tx, p).await?;
    let locked:Option<NaiveDateTime>=sqlx::query_scalar("SELECT next_run_at FROM project_version_schedules
        WHERE project_id=$1 AND next_run_at=$2 AND next_run_at<=clock_timestamp() FOR UPDATE SKIP LOCKED")
        .bind(p).bind(at).fetch_optional(&mut *tx).await?;
    if locked.is_none() {
        return Ok(());
    }
    let now = Utc::now();
    let date = now.with_timezone(&zone).date_naive().to_string();
    let mut released = Vec::new();
    if !archived
        && store::previous(&mut tx, p, 0, "daily", &date)
            .await?
            .is_none()
    {
        let latest:Option<String>=sqlx::query_scalar("SELECT content_hash FROM project_versions WHERE project_id=$1 ORDER BY sequence DESC LIMIT 1")
            .bind(p).fetch_optional(&mut *tx).await?;
        let snapshot = snapshot::capture(&mut tx, p, None).await?;
        if latest.as_ref() != Some(&snapshot.hash) {
            store::save(
                app,
                &mut tx,
                &snapshot,
                store::Label {
                    name: &date,
                    kind: "daily",
                    source: 0,
                    user: 0,
                    request: &date,
                },
            )
            .await?;
            let expired:Option<i64>=sqlx::query_scalar("SELECT id FROM project_versions WHERE project_id=$1 AND kind='daily' ORDER BY sequence DESC LIMIT 1 OFFSET 30")
                .bind(p).fetch_optional(&mut *tx).await?;
            if let Some(id) = expired {
                released = store::remove(&mut tx, p, id).await?;
            }
        }
    }
    sqlx::query("UPDATE project_version_schedules SET next_run_at=$2 WHERE project_id=$1")
        .bind(p)
        .bind(next(now, zone, true)?)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    crate::drive::reap_attachments(app, &released).await;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn local_hour_and_single_catchup() {
        let zone = chrono_tz::Asia::Shanghai;
        let now = Utc.with_ymd_and_hms(2026, 1, 1, 18, 59, 59).unwrap();
        let today = now.naive_utc() + Duration::seconds(1);
        assert_eq!(next(now, zone, false).unwrap(), today);
        assert_eq!(next(now, zone, true).unwrap(), today + Duration::days(1));
        assert_eq!(
            next(today.and_utc(), zone, false).unwrap(),
            today + Duration::days(1)
        );
    }
}
