//! Do not return an event body. Read only the bounded projection needed
//! to deduplicate a local alarm against a server reminder.
use crate::Result;
use chrono::{DateTime, NaiveDateTime, Utc};
use serde::Deserialize;
use serde_json::{Value, json};
use sqlx::PgConnection;

const LIMIT: usize = 50;
const VISIBLE: &str =
    " FROM notifications WHERE notifiable_id=$1 AND (project_id=0 OR project_id=ANY($2))";
const UNREAD: &str = "(read_at IS NULL OR read_at=timestamp '0001-01-01')";

pub(super) struct Unread {
    pub count: i64,
    pub newest: i64,
    pub items: Vec<Value>,
    pub complete: bool,
}
#[derive(Deserialize)]
struct Metadata {
    reminder_key: String,
    reminder_trigger_at: DateTime<Utc>,
}
fn parse(s: &str) -> Option<Metadata> {
    if s.len() > 65536 {
        return None;
    }
    let data: Metadata = serde_json::from_str(s).ok()?;
    let id = data
        .reminder_key
        .strip_prefix("reminder:")?
        .parse::<i64>()
        .ok()?;
    (id > 0
        && data.reminder_key == format!("reminder:{id}")
        && data.reminder_trigger_at >= DateTime::UNIX_EPOCH)
        .then_some(data)
}

#[derive(sqlx::FromRow)]
struct Event {
    id: i64,
    name: String,
    project_id: i64,
    created: NaiveDateTime,
    payload: Option<String>,
}
impl Event {
    fn payload(self) -> Value {
        let mut result = json!({"id":self.id,"name":self.name,"project_id":self.project_id,"created_at":self.created.and_utc()});
        if let Some(m) = self.payload.as_deref().and_then(parse) {
            result["reminder_key"] = m.reminder_key.into();
            result["reminder_trigger_at"] = json!(m.reminder_trigger_at);
        }
        result
    }
}
pub(super) async fn read(db: &mut PgConnection, uid: i64, projects: &[i64]) -> Result<Unread> {
    let (count, newest) = sqlx::query_as::<_, (i64, i64)>(const_str::concat!(
        "SELECT count(*) FILTER(WHERE ",
        UNREAD,
        "),coalesce(max(id),0)",
        VISIBLE
    ))
    .bind(uid)
    .bind(projects)
    .fetch_one(&mut *db)
    .await?;
    let rows=sqlx::query_as::<_,Event>(const_str::concat!(
        "SELECT id,name,project_id,created,CASE WHEN name='task.reminder' THEN SUBSTR(notification::text,1,65537) END AS payload
        ", VISIBLE, " AND ", UNREAD, " ORDER BY id DESC LIMIT $3"))
        .bind(uid).bind(projects).bind((LIMIT+1)as i64).fetch_all(db).await?;
    Ok(Unread {
        count,
        newest,
        complete: rows.len() <= LIMIT,
        items: rows.into_iter().take(LIMIT).map(Event::payload).collect(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn reminder_metadata_is_bounded_and_canonical() {
        let s = r#"{"reminder_key":"reminder:9","reminder_trigger_at":"2026-03-01T00:00:00Z","private":"text"}"#;
        assert!(parse(s).is_some());
        assert!(parse(&(s.to_owned() + &" ".repeat(65536))).is_none());
        for malformed in [
            "reminder:0",
            "reminder:09",
            "reminder:+9",
            "reminder:-9",
            "task:9:due",
            "9",
        ] {
            assert!(parse(&s.replace("reminder:9", malformed)).is_none());
        }
    }
}
