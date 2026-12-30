use super::*;
use chrono::{Datelike, NaiveDateTime, TimeZone};

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Edit {
    client_id: Option<String>,
    revision: Option<i64>,
    kind: String,
    #[serde(default)]
    description: String,
    #[serde(default)]
    water_ml: i32,
    kcal: Option<i32>,
    local_time: String,
    photo: Option<String>,
    #[serde(default)]
    clear_photo: bool,
}

impl Edit {
    fn validate(&mut self, creating: bool) -> Result<NaiveDateTime> {
        let water = self.kind == "water";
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

async fn instant(
    db: &mut PgConnection,
    app: &Application,
    actor: &Actor,
    local: NaiveDateTime,
) -> Result<DateTime<Utc>> {
    let tz = crate::tasks::timezone(db, app, actor, "")
        .await?
        .parse::<chrono_tz::Tz>()
        .map_err(|_| Problem::invalid())?;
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

fn meal_details(input: &Edit, has_photo: bool) -> Result<()> {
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
    actor: Actor,
    NamedJson(mut input): NamedJson<Edit>,
) -> Result<(StatusCode, Json<Value>)> {
    let local = input.validate(true)?;
    let key = client_id(input.client_id.as_deref().unwrap_or_default())?;
    meal_details(&input, input.photo.is_some())?;
    let photo = photos::prepare(input.photo.take()).await?;
    let mut tx = begin(&app, &actor).await?;
    let time = instant(&mut tx, &app, &actor, local).await?;
    let inserted = sqlx::query_scalar::<_, i64>(
        "INSERT INTO astering_wellness_entries
        (owner_id,client_id,kind,description,water_ml,kcal,logged_at,local_day)
        VALUES ($1,$2::text::uuid,$3,$4,$5,$6,$7,$8) ON CONFLICT(owner_id,client_id)
        DO NOTHING RETURNING id",
    )
    .bind(actor.id())
    .bind(&key)
    .bind(&input.kind)
    .bind(&input.description)
    .bind(input.water_ml)
    .bind(input.kcal)
    .bind(time)
    .bind(local.date())
    .fetch_optional(&mut *tx)
    .await?;
    let id = if let Some(id) = inserted {
        if let Some(content) = photo {
            photos::store(&mut tx, id, content).await?;
        }
        id
    } else {
        // A replay of the exact request after a lost response is safe.
        sqlx::query_scalar::<_, i64>(
            "SELECT e.id FROM astering_wellness_entries e
            LEFT JOIN astering_wellness_photos p ON p.entry_id=e.id
            WHERE e.owner_id=$1 AND e.client_id=$2::text::uuid AND e.revision=1 AND e.kind=$3
              AND e.description=$4 AND e.water_ml=$5 AND e.kcal IS NOT DISTINCT FROM $6
              AND e.logged_at=$7 AND p.content IS NOT DISTINCT FROM $8",
        )
        .bind(actor.id())
        .bind(key)
        .bind(input.kind)
        .bind(input.description)
        .bind(input.water_ml)
        .bind(input.kcal)
        .bind(time)
        .bind(photo)
        .fetch_optional(&mut *tx)
        .await?
        .ok_or_else(Problem::conflict)?
    };
    tx.commit().await?;
    Ok((StatusCode::CREATED, Json(json!({"id":id,"revision":1}))))
}

pub(super) async fn update(
    State(app): State<Application>,
    actor: Actor,
    Path(id): Path<i64>,
    NamedJson(mut input): NamedJson<Edit>,
) -> Result<Json<Value>> {
    let local = input.validate(false)?;
    let photo = photos::prepare(input.photo.take()).await?;
    let mut tx = begin(&app, &actor).await?;
    let time = instant(&mut tx, &app, &actor, local).await?;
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
    meal_details(&input, photo.is_some() || (has_photo && !input.clear_photo))?;
    sqlx::query(
        "UPDATE astering_wellness_entries SET kind=$2,description=$3,water_ml=$4,kcal=$5,
        logged_at=$6,local_day=$7,revision=revision+1,updated_at=now() WHERE id=$1",
    )
    .bind(id)
    .bind(input.kind)
    .bind(input.description)
    .bind(input.water_ml)
    .bind(input.kcal)
    .bind(time)
    .bind(local.date())
    .execute(&mut *tx)
    .await?;
    if let Some(content) = photo {
        photos::store(&mut tx, id, content).await?;
    } else if input.clear_photo {
        sqlx::query("DELETE FROM astering_wellness_photos WHERE entry_id=$1")
            .bind(id)
            .execute(&mut *tx)
            .await?;
    }
    tx.commit().await?;
    Ok(Json(json!({"id":id,"revision":revision+1})))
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
    let rows = sqlx::query(
        "DELETE FROM astering_wellness_entries
           WHERE id=$1 AND owner_id=$2 AND revision=$3",
    )
    .bind(id)
    .bind(actor.id())
    .bind(query.revision)
    .execute(&mut *tx)
    .await?;
    if rows.rows_affected() != 1 {
        let owned = sqlx::query_scalar::<_, bool>(
            "SELECT EXISTS(SELECT FROM astering_wellness_entries WHERE id=$1 AND owner_id=$2)",
        )
        .bind(id)
        .bind(actor.id())
        .fetch_one(&mut *tx)
        .await?;
        return Err(if owned { Problem::conflict() } else { MISSING });
    }
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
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
