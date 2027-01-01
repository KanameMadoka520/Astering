use super::photos::Upload;
use super::*;
use axum::extract::Multipart;
use chrono::{Datelike, NaiveDateTime, TimeZone};

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Edit {
    pub(super) client_id: Option<String>,
    pub(super) revision: Option<i64>,
    pub(super) kind: String,
    #[serde(default)]
    pub(super) description: String,
    #[serde(default)]
    pub(super) water_ml: i32,
    pub(super) kcal: Option<i32>,
    pub(super) local_time: String,
    pub(super) photo: Option<String>,
    pub(super) photo_ids: Option<Vec<String>>,
    #[serde(default)]
    pub(super) clear_photo: bool,
}

impl Edit {
    pub(super) fn validate(&mut self, creating: bool) -> Result<NaiveDateTime> {
        let water = self.kind == "water";
        if let Some(ids) = &mut self.photo_ids {
            if self.photo.is_some() || self.clear_photo || (water && !ids.is_empty()) {
                return Err(Problem::invalid());
            }
            gallery::validate(ids)?;
        }
        self.description = text(&self.description, 2000)?.to_owned();
        if !matches!(
            self.kind.as_str(),
            "breakfast" | "lunch" | "dinner" | "snack" | "water"
        ) || (water
            && (!(1..=5000).contains(&self.water_ml)
                || self.kcal.is_some()
                || self.photo.is_some()))
            || (!water
                && (self.water_ml != 0 || self.kcal.is_some_and(|x| !(1..=99_999).contains(&x))))
            || (self.clear_photo && (creating || self.photo.is_some()))
            || (creating && (self.client_id.is_none() || self.revision.is_some()))
            || (!creating && (self.client_id.is_some() || self.revision.unwrap_or(0) < 1))
        {
            return Err(Problem::invalid());
        }
        let local = NaiveDateTime::parse_from_str(&self.local_time, "%Y-%m-%dT%H:%M")
            .map_err(|_| Problem::invalid())?;
        if self.local_time.len() != 16 || local.year() < 1900 {
            return Err(Problem::invalid());
        }
        Ok(local)
    }
}

pub(super) async fn zone(
    db: &mut PgConnection,
    app: &Application,
    actor: &Actor,
) -> Result<chrono_tz::Tz> {
    crate::tasks::timezone(db, app, actor, "")
        .await?
        .parse::<chrono_tz::Tz>()
        .map_err(|_| Problem::invalid())
}

pub(super) fn instant(tz: chrono_tz::Tz, local: NaiveDateTime) -> Result<DateTime<Utc>> {
    let time = tz
        .from_local_datetime(&local)
        .earliest()
        .ok_or(Problem::Request(
            StatusCode::UNPROCESSABLE_ENTITY,
            0,
            "wellness_time_invalid",
        ))?
        .with_timezone(&Utc);
    let now = Utc::now();
    if time > now + chrono::Duration::minutes(2)
        || local.date() > now.with_timezone(&tz).date_naive()
    {
        return Err(Problem::Request(
            StatusCode::UNPROCESSABLE_ENTITY,
            0,
            "wellness_time_future",
        ));
    }
    Ok(time)
}

pub(super) fn meal_details(input: &Edit, has_photo: bool) -> Result<()> {
    if input.kind != "water" && input.description.is_empty() && !has_photo {
        return Err(Problem::Request(
            StatusCode::UNPROCESSABLE_ENTITY,
            0,
            "wellness_meal_missing",
        ));
    }
    Ok(())
}

pub(super) async fn create(
    State(app): State<Application>,
    upload: Upload,
    NamedJson(input): NamedJson<Edit>,
) -> Result<(StatusCode, Json<Value>)> {
    create_with(app, upload, input, None).await
}

pub(super) async fn create_photo(
    State(app): State<Application>,
    upload: Upload,
    form: Multipart,
) -> Result<(StatusCode, Json<Value>)> {
    let (input, file) = photos::meal(form).await?;
    create_with(app, upload, input, Some(file)).await
}

async fn create_with(
    app: Application,
    upload: Upload,
    mut input: Edit,
    file: Option<Vec<u8>>,
) -> Result<(StatusCode, Json<Value>)> {
    let actor = upload.actor;
    let local = input.validate(true)?;
    let key = client_id(input.client_id.as_deref().unwrap_or_default())?;
    meal_details(
        &input,
        file.is_some()
            || input.photo.is_some()
            || input.photo_ids.as_ref().is_some_and(|ids| !ids.is_empty()),
    )?;
    let photo = photos::prepare(input.photo.take(), file).await?;
    let mut batch = gallery::prepare(
        &app,
        &actor,
        input.photo_ids.as_deref(),
        photo.into_iter().collect(),
    )
    .await?;
    let mut tx = begin(&app, &actor).await?;
    receipts::check(&mut tx, actor.id(), &key).await?;
    let time = instant(zone(&mut tx, &app, &actor).await?, local)?;
    let id = create_in(
        &mut tx,
        actor.id(),
        &key,
        &input,
        time,
        local.date(),
        &mut batch,
    )
    .await?;
    // A competing delete can commit while the insert waits on its unique key.
    receipts::check(&mut tx, actor.id(), &key).await?;
    batch.commit(tx).await?;
    Ok((StatusCode::CREATED, Json(json!({"id":id,"revision":1}))))
}

pub(super) async fn create_in(
    db: &mut PgConnection,
    owner: i64,
    key: &str,
    input: &Edit,
    time: DateTime<Utc>,
    day: NaiveDate,
    photos: &mut gallery::Batch,
) -> Result<i64> {
    let inserted = sqlx::query_scalar::<_, i64>(
        "INSERT INTO astering_wellness_entries
        (owner_id,client_id,kind,description,water_ml,kcal,logged_at,local_day)
        VALUES ($1,$2::text::uuid,$3,$4,$5,$6,$7,$8) ON CONFLICT(owner_id,client_id)
        DO NOTHING RETURNING id",
    )
    .bind(owner)
    .bind(key)
    .bind(&input.kind)
    .bind(&input.description)
    .bind(input.water_ml)
    .bind(input.kcal)
    .bind(time)
    .bind(day)
    .fetch_optional(&mut *db)
    .await?;
    let id = if let Some(id) = inserted {
        if let Some(ids) = &input.photo_ids {
            gallery::arrange(db, owner, id, day, ids, photos).await?;
        } else {
            gallery::replace_front(db, owner, id, day, photos).await?;
        }
        id
    } else {
        // A replay of the exact request after a lost response is safe.
        sqlx::query_scalar::<_, i64>(
            "SELECT e.id FROM astering_wellness_entries e
            WHERE e.owner_id=$1 AND e.client_id=$2::text::uuid AND e.revision=1 AND e.kind=$3
              AND e.description=$4 AND e.water_ml=$5 AND e.kcal IS NOT DISTINCT FROM $6
              AND e.logged_at=$7 AND CASE WHEN $8::text[] IS NOT NULL THEN
                ARRAY(SELECT photo_id::text FROM astering_wellness_photos WHERE entry_id=e.id ORDER BY position)=$8
              ELSE
                (SELECT count(*) FROM astering_wellness_photos WHERE entry_id=e.id)=cardinality($9::bytea[])
                AND NOT EXISTS (SELECT FROM astering_wellness_photos p
                    WHERE p.entry_id=e.id AND p.content_sha256 IS DISTINCT FROM ($9::bytea[])[p.position+1])
              END FOR SHARE OF e",
        )
        .bind(owner)
        .bind(key)
        .bind(&input.kind)
        .bind(&input.description)
        .bind(input.water_ml)
        .bind(input.kcal)
        .bind(time)
        .bind(&input.photo_ids)
        .bind(photos.digests())
        .fetch_optional(&mut *db)
        .await?
        .ok_or_else(Problem::conflict)?
    };
    Ok(id)
}

pub(super) async fn update(
    State(app): State<Application>,
    upload: Upload,
    Path(id): Path<i64>,
    NamedJson(input): NamedJson<Edit>,
) -> Result<Json<Value>> {
    update_with(app, upload, id, input, None).await
}

pub(super) async fn update_photo(
    State(app): State<Application>,
    upload: Upload,
    Path(id): Path<i64>,
    form: Multipart,
) -> Result<Json<Value>> {
    let (input, file) = photos::meal(form).await?;
    update_with(app, upload, id, input, Some(file)).await
}

async fn update_with(
    app: Application,
    upload: Upload,
    id: i64,
    mut input: Edit,
    file: Option<Vec<u8>>,
) -> Result<Json<Value>> {
    let actor = upload.actor;
    let local = input.validate(false)?;
    let photo = photos::prepare(input.photo.take(), file).await?;
    let mut batch = gallery::prepare(
        &app,
        &actor,
        input.photo_ids.as_deref(),
        photo.into_iter().collect(),
    )
    .await?;
    let mut tx = begin(&app, &actor).await?;
    let time = instant(zone(&mut tx, &app, &actor).await?, local)?;
    let (kind, revision, has_photo) = sqlx::query_as::<_, (String, i64, bool)>(
        "SELECT kind,revision,EXISTS(SELECT FROM astering_wellness_photos WHERE entry_id=$1)
           FROM astering_wellness_entries WHERE id=$1 AND owner_id=$2 FOR UPDATE",
    )
    .bind(id)
    .bind(actor.id())
    .fetch_optional(&mut *tx)
    .await?
    .ok_or(MISSING)?;
    if input.revision != Some(revision) {
        return Err(Problem::conflict());
    }
    if (kind == "water") != (input.kind == "water") {
        return Err(Problem::invalid());
    }
    let has_photo = input.photo_ids.as_ref().map_or_else(
        || batch.len() > 0 || (has_photo && !input.clear_photo),
        |ids| !ids.is_empty(),
    );
    meal_details(&input, has_photo)?;
    update_in(
        &mut tx,
        actor.id(),
        id,
        &input,
        time,
        local.date(),
        &mut batch,
    )
    .await?;
    batch.commit(tx).await?;
    Ok(Json(json!({"id":id,"revision":revision+1})))
}

pub(super) async fn update_in(
    db: &mut PgConnection,
    owner: i64,
    id: i64,
    input: &Edit,
    time: DateTime<Utc>,
    day: NaiveDate,
    photos: &mut gallery::Batch,
) -> Result<()> {
    let changed = sqlx::query(
        "UPDATE astering_wellness_entries SET kind=$2,description=$3,water_ml=$4,kcal=$5,
        logged_at=$6,local_day=$7,revision=revision+1,updated_at=now() WHERE id=$1 AND owner_id=$8 AND revision=$9",
    )
    .bind(id)
    .bind(&input.kind)
    .bind(&input.description)
    .bind(input.water_ml)
    .bind(input.kcal)
    .bind(time)
    .bind(day)
    .bind(owner)
    .bind(input.revision)
    .execute(&mut *db)
    .await?;
    if changed.rows_affected() != 1 {
        return Err(Problem::conflict());
    }
    if let Some(ids) = &input.photo_ids {
        gallery::arrange(db, owner, id, day, ids, photos).await?;
    } else if input.clear_photo {
        sqlx::query("DELETE FROM astering_wellness_photos WHERE entry_id=$1")
            .bind(id)
            .execute(&mut *db)
            .await?;
    } else {
        gallery::replace_front(db, owner, id, day, photos).await?;
    }
    Ok(())
}

#[derive(Deserialize)]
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
    delete_in(&mut tx, actor.id(), id, query.revision).await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

pub(super) async fn delete_in(
    db: &mut PgConnection,
    owner: i64,
    id: i64,
    revision: i64,
) -> Result<()> {
    let key = sqlx::query_scalar::<_, String>(
        "DELETE FROM astering_wellness_entries
           WHERE id=$1 AND owner_id=$2 AND revision=$3 RETURNING client_id::text",
    )
    .bind(id)
    .bind(owner)
    .bind(revision)
    .fetch_optional(&mut *db)
    .await?;
    let Some(key) = key else {
        let owned = sqlx::query_scalar::<_, bool>(
            "SELECT EXISTS(SELECT FROM astering_wellness_entries WHERE id=$1 AND owner_id=$2)",
        )
        .bind(id)
        .bind(owner)
        .fetch_one(&mut *db)
        .await?;
        return Err(if owned { Problem::conflict() } else { MISSING });
    };
    receipts::mark(db, owner, &key).await
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn separate_water_and_meals() {
        let mut edit: Edit =
            serde_json::from_value(json!({"client_id":"a","kind":"water","water_ml":250,
            "local_time":"2026-03-01T22:30"}))
            .unwrap();
        assert!(edit.validate(true).is_ok());
        edit.water_ml = 5001;
        assert!(edit.validate(true).is_err());
        edit.water_ml = 250;
        edit.kcal = Some(300);
        assert!(edit.validate(true).is_err());
        edit.kind = "lunch".into();
        assert!(edit.validate(true).is_err());
        edit.water_ml = 0;
        assert!(edit.validate(true).is_ok());
        assert!(meal_details(&edit, false).is_err());
        assert!(meal_details(&edit, true).is_ok());
        edit.local_time = "2026-02-29T22:30".into();
        assert!(edit.validate(true).is_err());
    }
}
