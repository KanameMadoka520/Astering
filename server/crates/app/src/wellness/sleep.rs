//! Sleep is private to the owner. Group by the waking day in the original
//! timezone and count elapsed minutes, including across clock changes.
use super::*;
use chrono::{Datelike, NaiveDateTime, TimeZone};
use chrono_tz::Tz;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Edit {
    pub(super) client_id: Option<String>,
    pub(super) revision: Option<i64>,
    pub(super) kind: String,
    pub(super) start_local: String,
    pub(super) end_local: String,
    pub(super) quality: Option<i16>,
    #[serde(default)]
    pub(super) description: String,
}

#[derive(sqlx::FromRow, PartialEq)]
pub(super) struct Record {
    pub(super) id: i64,
    pub(super) revision: i64,
    kind: String,
    start_at: DateTime<Utc>,
    end_at: DateTime<Utc>,
    timezone: String,
    local_day: NaiveDate,
    quality: Option<i16>,
    description: String,
}

const SELECT: &str =
    "SELECT id,revision,kind,start_at,end_at,timezone,local_day,quality,description
    FROM astering_wellness_sleep WHERE owner_id=$1 ";
const FORMAT: &str = "%Y-%m-%dT%H:%M";

fn instant(value: &str, tz: Tz) -> Result<DateTime<Utc>> {
    let local = NaiveDateTime::parse_from_str(value, FORMAT).map_err(|_| Problem::invalid())?;
    if local.year() < 1900 || value.len() != 16 || local.format(FORMAT).to_string() != value {
        return Err(Problem::invalid());
    }
    // A wall-clock value alone cannot disambiguate a repeated local hour.
    let time = tz
        .from_local_datetime(&local)
        .single()
        .ok_or(Problem::Request(
            StatusCode::UNPROCESSABLE_ENTITY,
            0,
            "wellness_time_invalid",
        ))?
        .with_timezone(&Utc);
    if time > Utc::now() {
        return Err(Problem::Request(
            StatusCode::UNPROCESSABLE_ENTITY,
            0,
            "wellness_time_future",
        ));
    }
    Ok(time)
}

impl Edit {
    pub(super) fn record(self, tz: Tz, id: i64, revision: i64) -> Result<Record> {
        if !matches!(self.kind.as_str(), "night" | "nap" | "other")
            || self.quality.is_some_and(|q| !(1..=5).contains(&q))
        {
            return Err(Problem::invalid());
        }
        let start_at = instant(&self.start_local, tz)?;
        let end_at = instant(&self.end_local, tz)?;
        let elapsed = end_at - start_at;
        if !(chrono::Duration::minutes(1)..=chrono::Duration::hours(48)).contains(&elapsed) {
            return Err(Problem::Request(
                StatusCode::UNPROCESSABLE_ENTITY,
                0,
                "wellness_sleep_duration",
            ));
        }
        Ok(Record {
            id,
            revision,
            kind: self.kind,
            start_at,
            end_at,
            timezone: tz.name().into(),
            local_day: end_at.with_timezone(&tz).date_naive(),
            quality: self.quality,
            description: text(&self.description, 1000)?.into(),
        })
    }
}

impl Record {
    fn zone(&self) -> Result<Tz> {
        self.timezone.parse().map_err(|_| Problem::invalid())
    }

    pub(super) fn item(&self) -> Result<Value> {
        let tz = self.zone()?;
        let mut item = json!({"revision":self.revision,"kind":self.kind,
            "start_local":self.start_at.with_timezone(&tz).format(FORMAT).to_string(),
            "end_local":self.end_at.with_timezone(&tz).format(FORMAT).to_string(),
            "timezone":self.timezone,"local_day":self.local_day,
            "duration_minutes":(self.end_at-self.start_at).num_minutes(),
            "quality":self.quality,"description":self.description});
        if self.id > 0 {
            item["id"] = self.id.into();
        }
        Ok(item)
    }

    pub(super) fn changed(&self, edit: Edit) -> Result<Self> {
        edit.record(self.zone()?, self.id, self.revision + 1)
    }
}

pub(super) async fn lock(db: &mut PgConnection, owner: i64) -> Result<()> {
    // Includes first insert when there is no row to lock. All manual and
    // assistant writes use this same lock before the overlap query.
    sqlx::query("SELECT pg_advisory_xact_lock(0,hashtext('astering-sleep:'||$1::bigint::text))")
        .bind(owner)
        .execute(db)
        .await?;
    Ok(())
}

pub(super) async fn target(
    db: &mut PgConnection,
    owner: i64,
    id: i64,
    revision: i64,
) -> Result<Record> {
    if id <= 0 || revision <= 0 {
        return Err(Problem::invalid());
    }
    let item = sqlx::query_as::<_, Record>(const_str::concat!(SELECT, "AND id=$2 FOR UPDATE"))
        .bind(owner)
        .bind(id)
        .fetch_optional(db)
        .await?
        .ok_or(MISSING)?;
    if item.revision != revision {
        return Err(Problem::conflict());
    }
    Ok(item)
}

pub(super) async fn proposed(db: &mut PgConnection, owner: i64, record: &Record) -> Result<()> {
    let overlap = sqlx::query_scalar::<_, bool>(
        "SELECT EXISTS(SELECT FROM astering_wellness_sleep
             WHERE owner_id=$1 AND id<>$2 AND start_at<$3 AND end_at>$4)",
    )
    .bind(owner)
    .bind(record.id)
    .bind(record.end_at)
    .bind(record.start_at)
    .fetch_one(db)
    .await?;
    if overlap {
        return Err(Problem::Request(
            StatusCode::CONFLICT,
            0,
            "wellness_sleep_overlap",
        ));
    }
    Ok(())
}

pub(super) async fn save(
    db: &mut PgConnection,
    owner: i64,
    record: &Record,
    key: Option<&str>,
) -> Result<i64> {
    let id = if let Some(key) = key {
        sqlx::query_scalar::<_, i64>(
            "INSERT INTO astering_wellness_sleep
             (owner_id,kind,start_at,end_at,timezone,local_day,quality,description,client_id)
             VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9::text::uuid) RETURNING id",
        )
        .bind(owner)
        .bind(&record.kind)
        .bind(record.start_at)
        .bind(record.end_at)
        .bind(&record.timezone)
        .bind(record.local_day)
        .bind(record.quality)
        .bind(&record.description)
        .bind(key)
        .fetch_one(db)
        .await?
    } else {
        sqlx::query_scalar::<_, i64>(
            "UPDATE astering_wellness_sleep SET kind=$2,start_at=$3,end_at=$4,local_day=$5,
             quality=$6,description=$7,revision=revision+1,updated_at=now()
             WHERE owner_id=$1 AND id=$8 AND revision=$9 RETURNING id",
        )
        .bind(owner)
        .bind(&record.kind)
        .bind(record.start_at)
        .bind(record.end_at)
        .bind(record.local_day)
        .bind(record.quality)
        .bind(&record.description)
        .bind(record.id)
        .bind(record.revision - 1)
        .fetch_optional(db)
        .await?
        .ok_or_else(Problem::conflict)?
    };
    Ok(id)
}

pub(super) async fn delete_in(db: &mut PgConnection, owner: i64, row: &Record) -> Result<()> {
    let key = sqlx::query_scalar::<_, String>(
        "DELETE FROM astering_wellness_sleep WHERE owner_id=$1 AND id=$2 AND revision=$3
         RETURNING client_id::text",
    )
    .bind(owner)
    .bind(row.id)
    .bind(row.revision)
    .fetch_optional(&mut *db)
    .await?
    .ok_or_else(Problem::conflict)?;
    receipts::mark(db, owner, &key).await
}

pub(super) async fn create(
    State(app): State<Application>,
    actor: Actor,
    NamedJson(edit): NamedJson<Edit>,
) -> Result<(StatusCode, Json<Value>)> {
    if edit.revision.is_some() {
        return Err(Problem::invalid());
    }
    let key = client_id(edit.client_id.as_deref().unwrap_or_default())?;
    let mut tx = begin(&app, &actor).await?;
    lock(&mut tx, actor.id()).await?;
    receipts::check(&mut tx, actor.id(), &key).await?;
    let replay =
        sqlx::query_as::<_, Record>(const_str::concat!(SELECT, "AND client_id=$2::text::uuid"))
            .bind(actor.id())
            .bind(&key)
            .fetch_optional(&mut *tx)
            .await?;
    let id = if let Some(old) = replay {
        if old != edit.record(old.zone()?, old.id, 1)? {
            return Err(Problem::conflict());
        }
        old.id
    } else {
        let zone = entries::zone(&mut tx, &app, &actor).await?;
        let record = edit.record(zone, 0, 1)?;
        proposed(&mut tx, actor.id(), &record).await?;
        save(&mut tx, actor.id(), &record, Some(&key)).await?
    };
    tx.commit().await?;
    Ok((StatusCode::CREATED, Json(json!({"id":id,"revision":1}))))
}

pub(super) async fn update(
    State(app): State<Application>,
    actor: Actor,
    Path(id): Path<i64>,
    NamedJson(edit): NamedJson<Edit>,
) -> Result<Json<Value>> {
    if edit.client_id.is_some() {
        return Err(Problem::invalid());
    }
    let revision = edit.revision.ok_or_else(Problem::invalid)?;
    let mut tx = begin(&app, &actor).await?;
    lock(&mut tx, actor.id()).await?;
    let current = target(&mut tx, actor.id(), id, revision).await?;
    let record = current.changed(edit)?;
    proposed(&mut tx, actor.id(), &record).await?;
    save(&mut tx, actor.id(), &record, None).await?;
    tx.commit().await?;
    Ok(Json(json!({"id":id,"revision":record.revision})))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Delete {
    revision: i64,
}

pub(super) async fn remove(
    State(app): State<Application>,
    actor: Actor,
    Path(id): Path<i64>,
    Query(query): Query<Delete>,
) -> Result<StatusCode> {
    let mut tx = begin(&app, &actor).await?;
    lock(&mut tx, actor.id()).await?;
    let current = target(&mut tx, actor.id(), id, query.revision).await?;
    delete_in(&mut tx, actor.id(), &current).await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Range {
    start: NaiveDate,
    end: NaiveDate,
}

pub(super) async fn daily(
    db: &mut PgConnection,
    owner: i64,
    start: NaiveDate,
    end: NaiveDate,
) -> Result<Vec<Value>> {
    let days = sqlx::query_scalar::<_, Value>(
        "WITH events AS (
           SELECT local_day,kind,quality,floor(extract(epoch FROM (end_at-start_at))/60)::bigint AS minutes
             FROM astering_wellness_sleep WHERE owner_id=$1 AND local_day BETWEEN $2 AND $3
         )
         SELECT jsonb_build_object('day',local_day,'duration_minutes',SUM(minutes),
             'night_minutes',COALESCE(SUM(minutes) FILTER(WHERE kind='night'),0),
             'nap_minutes',COALESCE(SUM(minutes) FILTER(WHERE kind='nap'),0),
             'count',count(*),'quality',round(avg(quality),2))
         FROM events GROUP BY local_day ORDER BY local_day",
    )
    .bind(owner)
    .bind(start)
    .bind(end)
    .fetch_all(db)
    .await?;
    Ok(days)
}

pub(super) async fn list(
    db: &mut PgConnection,
    owner: i64,
    id: Option<i64>,
    start: NaiveDate,
    end: NaiveDate,
    limit: Option<i64>,
    offset: i64,
) -> Result<Vec<Value>> {
    let records = sqlx::query_as::<_, Record>(const_str::concat!(
        SELECT,
        "AND (id=$2 OR ($2::bigint IS NULL AND local_day BETWEEN $3 AND $4))
         ORDER BY end_at DESC,id DESC LIMIT $5 OFFSET $6"
    ))
    .bind(owner)
    .bind(id)
    .bind(start)
    .bind(end)
    .bind(limit)
    .bind(offset)
    .fetch_all(db)
    .await?;
    records.iter().map(Record::item).collect()
}

pub(super) async fn page(
    State(app): State<Application>,
    actor: Actor,
    Query(range): Query<Range>,
) -> Result<Json<Value>> {
    if !(0..=399).contains(&(range.end - range.start).num_days()) {
        return Err(Problem::invalid());
    }
    let mut tx = begin(&app, &actor).await?;
    sqlx::query(
        "SELECT pg_advisory_xact_lock_shared(0,hashtext('astering-sleep:'||$1::bigint::text))",
    )
    .bind(actor.id())
    .execute(&mut *tx)
    .await?;
    let days = daily(&mut tx, actor.id(), range.start, range.end).await?;
    let items = list(&mut tx, actor.id(), None, range.end, range.end, None, 0).await?;
    tx.commit().await?;
    Ok(Json(json!({"days":days,"items":items})))
}

#[cfg(test)]
mod tests {
    use super::*;
    fn interval(start: &str, end: &str) -> Result<Value> {
        let edit: Edit =
            serde_json::from_value(json!({"kind":"night","start_local":start,"end_local":end}))
                .unwrap();
        edit.record(chrono_tz::America::New_York, 1, 1)?.item()
    }
    #[test]
    fn waking_day_and_dst_are_local_but_elapsed_time_is_absolute() {
        let short = interval("2024-03-09T23:00", "2024-03-10T07:00").unwrap();
        assert_eq!(short["local_day"], "2024-03-10");
        assert_eq!(short["duration_minutes"], 420);
        let long = interval("2024-11-02T23:00", "2024-11-03T07:00").unwrap();
        assert_eq!(long["duration_minutes"], 540);
        for (start, end) in [
            ("2024-03-10T02:15", "2024-03-10T07:00"),
            ("2024-11-03T01:15", "2024-11-03T07:00"),
            ("2024-01-01T10:00", "2024-01-01T10:00"),
            ("2024-01-02T10:00", "2024-01-01T10:00"),
            ("2024-01-01T10:00", "2024-01-03T10:01"),
            ("2999-01-01T01:00", "2999-01-01T10:00"),
        ] {
            assert!(interval(start, end).is_err());
        }
        assert_eq!(
            interval("2024-01-01T10:00", "2024-01-03T10:00").unwrap()["duration_minutes"],
            2880
        );
        assert_eq!(
            interval("2024-01-01T10:00", "2024-01-01T10:01").unwrap()["duration_minutes"],
            1
        );
    }
}
