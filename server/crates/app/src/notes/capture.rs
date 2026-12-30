//! Capture clocks and offsets belong to the recorder. Importing another
//! offline batch must not shift a previous batch's cumulative timeline.
use super::*;
use chrono::{DateTime, Datelike, Duration, FixedOffset};
use sqlx::PgConnection;
use uuid::Uuid;

const CLOCK: Problem = Problem::Request(
    StatusCode::UNPROCESSABLE_ENTITY,
    0,
    "note_invalid_capture_time",
);
const TIME: Problem = Problem::Request(
    StatusCode::UNPROCESSABLE_ENTITY,
    0,
    "note_invalid_segment_time",
);

#[derive(Default, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub(crate) struct Sentence {
    #[serde(deserialize_with = "input::zero")]
    client_id: String,
    #[serde(deserialize_with = "input::zero")]
    text: String,
    #[serde(deserialize_with = "input::zero")]
    start_ms: i64,
    #[serde(deserialize_with = "input::zero")]
    end_ms: i64,
    #[serde(deserialize_with = "input::zero")]
    timing_estimated: bool,
    #[serde(deserialize_with = "input::zero")]
    recording_id: String,
    recording_started_at: Option<DateTime<FixedOffset>>,
    #[serde(deserialize_with = "input::zero")]
    recording_offset_ms: i64,
    captured_at: Option<DateTime<FixedOffset>>,
    #[serde(deserialize_with = "input::zero")]
    timezone: String,
    #[serde(deserialize_with = "input::zero")]
    append_to_article: bool,
    #[serde(rename = "$schema")]
    _schema: Option<serde::de::IgnoredAny>,
    #[serde(rename = "note_id")]
    _note_id: Option<i64>,
    #[serde(rename = "id")]
    _id: Option<i64>,
    #[serde(rename = "created")]
    _created: Option<DateTime<FixedOffset>>,
    #[serde(rename = "article_appended")]
    _article_appended: Option<bool>,
    #[serde(rename = "author")]
    _author: Option<serde::de::IgnoredAny>,
}

#[derive(sqlx::FromRow, PartialEq, Eq)]
pub(crate) struct Capture {
    pub client_id: String,
    pub text: String,
    pub start_ms: i64,
    pub end_ms: i64,
    pub timing_estimated: bool,
    pub recording_id: String,
    pub recording_started_at: Option<NaiveDateTime>,
    pub recording_offset_ms: i64,
    pub captured_at: Option<NaiveDateTime>,
    pub timezone: String,
    pub append_to_article: bool,
}

fn clock(d: DateTime<FixedOffset>) -> Result<NaiveDateTime> {
    if !(1970..=9998).contains(&d.year()) || d.nanosecond() >= 1_000_000_000 {
        return Err(CLOCK);
    }
    d.naive_utc()
        .with_nanosecond(d.timestamp_subsec_millis() * 1_000_000)
        .ok_or(CLOCK)
}

fn uuid(s: &str) -> Option<String> {
    Uuid::parse_str(s)
        .ok()
        .filter(|v| !v.is_nil())
        .map(|v| v.to_string())
}

impl Sentence {
    pub(crate) fn normalize(self) -> Result<Capture> {
        let client_id = uuid(&self.client_id).ok_or_else(|| invalid("note_invalid_client_id"))?;
        if self.text.len() > 65536 || self.text.trim().is_empty() || self.text.contains('\0') {
            return Err(invalid("note_invalid_segment"));
        }
        if self.start_ms < 0 || self.end_ms < self.start_ms {
            return Err(TIME);
        }
        let recording_id = if self.recording_id.is_empty() {
            String::new()
        } else {
            uuid(&self.recording_id).ok_or(CLOCK)?
        };
        if !(0..=i64::MAX / 1_000_000).contains(&self.recording_offset_ms)
            || self.timezone.len() > 80
            || self.timezone.contains('\0')
            || self.timezone == "Local"
        {
            return Err(CLOCK);
        }
        let recording_started_at = self.recording_started_at.map(clock).transpose()?;
        let mut captured_at = self.captured_at.map(clock).transpose()?;
        if let Some(start) = recording_started_at {
            let derived = start
                .checked_add_signed(Duration::milliseconds(self.recording_offset_ms))
                .ok_or(CLOCK)?;
            if derived.year() > 9998 || captured_at.is_some_and(|known| known != derived) {
                return Err(CLOCK);
            }
            captured_at = Some(derived);
        } else if self.recording_offset_ms != 0 {
            return Err(CLOCK);
        }
        Ok(Capture {
            client_id,
            text: self.text,
            start_ms: self.start_ms,
            end_ms: self.end_ms,
            timing_estimated: self.timing_estimated,
            recording_id,
            recording_started_at,
            recording_offset_ms: self.recording_offset_ms,
            captured_at,
            timezone: self.timezone,
            append_to_article: self.append_to_article,
        })
    }
}

// Use the same zone data as profile settings and calendar queries. Never use
// an arbitrary input string as a server-defined POSIX timezone expression.
pub(super) async fn known_zone(db: &mut PgConnection, zone: &str) -> Result<bool> {
    if matches!(zone, "UTC" | "GMT" | "Asia/Shanghai") {
        return Ok(true);
    }
    Ok(sqlx::query_scalar("SELECT EXISTS(SELECT FROM pg_timezone_names WHERE name=$1
            AND name NOT LIKE 'posix/%' AND name NOT LIKE 'right/%' AND name NOT IN ('localtime','posixrules'))")
        .bind(zone).fetch_one(db).await?)
}

impl Capture {
    pub(crate) async fn validate_zone(&self, db: &mut PgConnection) -> Result<()> {
        if !self.timezone.is_empty() && !known_zone(db, &self.timezone).await? {
            return Err(CLOCK);
        }
        Ok(())
    }

    pub(super) fn same_sentence(&self, saved: &Capture, placed: bool) -> bool {
        if !placed {
            return self == saved;
        }
        self.client_id == saved.client_id
            && self.text == saved.text
            && self.end_ms - self.start_ms == saved.end_ms - saved.start_ms
            && self.timing_estimated == saved.timing_estimated
            && self.recording_id == saved.recording_id
            && self.recording_started_at == saved.recording_started_at
            && self.recording_offset_ms == saved.recording_offset_ms
            && self.captured_at == saved.captured_at
            && self.timezone == saved.timezone
            && self.append_to_article == saved.append_to_article
    }

    pub(super) async fn place(
        &mut self,
        db: &mut PgConnection,
        note: i64,
        author: i64,
        imported: bool,
    ) -> Result<()> {
        // The current note lock serializes placement across recorders. Keep
        // the UTC clock and the recorder's own sample offsets independent.
        let (end, origin): (i64, Option<i64>) = sqlx::query_as(
            "SELECT COALESCE((SELECT MAX(end_ms) FROM aster_note_segments WHERE note_id=$1),0),
                    (SELECT start_ms-recording_offset_ms FROM aster_note_segments
                     WHERE note_id=$1 AND $2<>'' AND recording_id=$2
                       AND (author_id=$3 OR (author_id=0 AND $3=(SELECT owner_id FROM aster_notes WHERE id=$1)))
                     ORDER BY id DESC LIMIT 1)",
        )
        .bind(note)
        .bind(&self.recording_id)
        .bind(author)
        .fetch_one(db)
        .await?;
        let proposed = if imported { end } else { self.start_ms };
        let anchored = origin
            .unwrap_or(if imported { end } else { 0 })
            .checked_add(self.recording_offset_ms)
            .ok_or(TIME)?;
        let duration = self.end_ms - self.start_ms;
        self.start_ms = end.max(proposed).max(anchored);
        self.end_ms = self.start_ms.checked_add(duration).ok_or(TIME)?;
        Ok(())
    }

    pub(super) async fn line(&self, db: &mut PgConnection, has_body: bool) -> Result<String> {
        let label = if let Some(utc) = self.captured_at {
            let local = if self.timezone.is_empty() {
                utc
            } else {
                sqlx::query_scalar("SELECT ($1::timestamp AT TIME ZONE 'UTC') AT TIME ZONE $2")
                    .bind(utc)
                    .bind(&self.timezone)
                    .fetch_one(db)
                    .await?
            };
            let seconds = (local - utc).num_seconds();
            let minutes = seconds.unsigned_abs() / 60;
            format!(
                "{} {}{:02}:{:02}",
                local.format("%Y-%m-%d %H:%M:%S"),
                if seconds < 0 { '-' } else { '+' },
                minutes / 60,
                minutes % 60
            )
        } else {
            format!(
                "+{:02}:{:02}:{:02}",
                self.start_ms / 3600000,
                self.start_ms / 60000 % 60,
                self.start_ms / 1000 % 60
            )
        };
        Ok(format!(
            "{}[{label}] {}",
            if has_body { "\n\n" } else { "" },
            self.text.replace('\n', "  \n")
        ))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn example() -> Sentence {
        serde_json::from_value(
            json!({"text":"test","client_id":"EAAD8589-8AAC-444C-85E1-13245719AA24",
            "start_ms":1,"end_ms":2,"recording_started_at":"2026-03-08T01:00:00.33389+08:00",
            "recording_offset_ms":1500}),
        )
        .unwrap()
    }
    #[test]
    fn normalize_millisecond_precision_and_offset() {
        let c = example().normalize().unwrap();
        assert_eq!(c.client_id, "eaad8589-8aac-444c-85e1-13245719aa24");
        assert_eq!(stamp(c.captured_at), "2026-03-07T17:00:01.833Z");
        let mut s = example();
        s.captured_at = s.recording_started_at;
        assert!(s.normalize().is_err());
    }

    #[test]
    fn recorder_retries_compare_capture_time_and_duration_after_timeline_placement() {
        let input = example().normalize().unwrap();
        let mut saved = example().normalize().unwrap();
        saved.start_ms += 300;
        saved.end_ms += 300;
        assert!(input.same_sentence(&saved, true));
        assert!(!input.same_sentence(&saved, false));
        saved.end_ms += 1;
        assert!(!input.same_sentence(&saved, true));
    }
    #[test]
    fn reject_invalid_clocks_and_bytes() {
        for value in [i64::MAX, -1] {
            let mut s = example();
            s.recording_offset_ms = value;
            assert!(s.normalize().is_err());
        }
        let mut s = example();
        s.text = "汉".repeat(22000);
        assert!(s.normalize().is_err());
        let mut s = example();
        s.recording_started_at = None;
        assert!(s.normalize().is_err());
    }
}
