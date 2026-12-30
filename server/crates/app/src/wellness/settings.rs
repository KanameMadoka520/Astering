use super::*;

#[derive(sqlx::FromRow, serde::Serialize)]
pub(super) struct Preferences {
    pub(super) water_goal: i32,
    pub(super) preset: String,
    pub(super) preference: String,
    pub(super) revision: i64,
}

pub(super) async fn preferences(db: &mut PgConnection, user: i64) -> Result<Preferences> {
    Ok(sqlx::query_as::<_, Preferences>(
        "SELECT water_goal,preset,preference,revision FROM astering_wellness_settings WHERE user_id=$1"
    ).bind(user).fetch_optional(db).await?.unwrap_or_else(|| Preferences {
        water_goal: 0, preset: "balanced".into(), preference: String::new(), revision: 0,
    }))
}

pub(super) async fn read(State(app): State<Application>, actor: Actor) -> Result<Json<Value>> {
    let mut tx = begin(&app, &actor).await?;
    let zone = crate::tasks::timezone(&mut tx, &app, &actor, "").await?;
    let tz = zone
        .parse::<chrono_tz::Tz>()
        .map_err(|_| Problem::invalid())?;
    let prefs = preferences(&mut tx, actor.id()).await?;
    let people = sqlx::query_scalar::<_,Value>(const_str::concat!(
        "WITH edges AS (
          SELECT viewer_id AS peer,allow_analysis AS outgoing,NULL::boolean AS incoming
            FROM astering_wellness_shares WHERE owner_id=$1
          UNION ALL SELECT owner_id,NULL::boolean,allow_analysis
            FROM astering_wellness_shares WHERE viewer_id=$1
        )
        SELECT jsonb_build_object('id',u.id,'username',u.username,'name',COALESCE(NULLIF(u.name,''),u.username),
               'outgoing',bool_or(e.outgoing),'incoming',CASE WHEN ",ACTIVE," THEN bool_or(e.incoming) END)
        FROM edges e JOIN users u ON u.id=e.peer
        WHERE e.outgoing IS NOT NULL OR (",ACTIVE,")
        GROUP BY u.id ORDER BY lower(u.username),u.id"
    )).bind(actor.id()).fetch_all(&mut *tx).await?;
    tx.commit().await?;
    // A broken or disabled connection must not block reading the diary.
    let model = models(&app, &actor)
        .wellness_model()
        .await
        .ok()
        .flatten()
        .map(|m| json!({"model":m.model, "supports_image":m.supports_image}));
    Ok(Json(
        json!({"timezone":zone,"today":Utc::now().with_timezone(&tz).date_naive(),
        "preferences":prefs,"people":people,"model":model}),
    ))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Save {
    water_goal: i32,
    preset: String,
    preference: String,
    revision: i64,
}

pub(super) async fn save(
    State(app): State<Application>,
    actor: Actor,
    NamedJson(input): NamedJson<Save>,
) -> Result<Json<Value>> {
    let prompt = text(&input.preference, 800)?;
    if !(input.water_goal == 0 || (100..=10_000).contains(&input.water_goal))
        || !matches!(
            input.preset.as_str(),
            "balanced" | "energy" | "protein" | "variety" | "custom"
        )
        || (input.preset == "custom" && prompt.is_empty())
        || input.revision < 0
    {
        return Err(Problem::invalid());
    }
    let mut tx = begin(&app, &actor).await?;
    let revision = if input.revision == 0 {
        sqlx::query_scalar::<_, i64>(
            "INSERT INTO astering_wellness_settings(user_id,water_goal,preset,preference)
          VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING RETURNING revision",
        )
        .bind(actor.id())
        .bind(input.water_goal)
        .bind(input.preset)
        .bind(prompt)
        .fetch_optional(&mut *tx)
        .await?
    } else {
        sqlx::query_scalar::<_, i64>(
            "UPDATE astering_wellness_settings SET
          water_goal=$2,preset=$3,preference=$4,revision=revision+1
          WHERE user_id=$1 AND revision=$5 RETURNING revision",
        )
        .bind(actor.id())
        .bind(input.water_goal)
        .bind(input.preset)
        .bind(prompt)
        .bind(input.revision)
        .fetch_optional(&mut *tx)
        .await?
    }
    .ok_or_else(Problem::conflict)?;
    tx.commit().await?;
    Ok(Json(json!({"revision":revision})))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Lookup {
    username: String,
}

pub(super) async fn lookup(
    State(app): State<Application>,
    actor: Actor,
    NamedJson(input): NamedJson<Lookup>,
) -> Result<Json<Value>> {
    let username = text(&input.username, 250)?;
    if username.is_empty() {
        return Err(Problem::invalid());
    }
    let mut tx = begin(&app, &actor).await?;
    // Exact match only. No emails, suggestions, team list or fuzzy search.
    let row = sqlx::query_scalar::<_,Value>(const_str::concat!(
        "SELECT jsonb_build_object('id',id,'username',username,'name',COALESCE(NULLIF(name,''),username))
           FROM users u WHERE u.id<>$1 AND u.username=$2 AND ",ACTIVE
    )).bind(actor.id()).bind(username).fetch_optional(&mut *tx).await?.ok_or(MISSING)?;
    tx.commit().await?;
    Ok(Json(row))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Grant {
    username: String,
    allow_analysis: bool,
    previous: Option<bool>,
}

pub(super) async fn grant(
    State(app): State<Application>,
    actor: Actor,
    Path(id): Path<i64>,
    NamedJson(input): NamedJson<Grant>,
) -> Result<StatusCode> {
    if id <= 0 || actor.id() == id {
        return Err(Problem::invalid());
    }
    let mut tx = begin(&app, &actor).await?;
    sqlx::query_scalar::<_, i64>(const_str::concat!(
        "SELECT id FROM users u WHERE id=$1 AND username=$2 AND ",
        ACTIVE,
        " FOR SHARE"
    ))
    .bind(id)
    .bind(text(&input.username, 250)?)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or(MISSING)?;
    // An old open settings screen may not silently re-create a revoked grant.
    let rows = if let Some(previous) = input.previous {
        sqlx::query(
            "UPDATE astering_wellness_shares SET allow_analysis=$3
                 WHERE owner_id=$1 AND viewer_id=$2 AND allow_analysis=$4",
        )
        .bind(actor.id())
        .bind(id)
        .bind(input.allow_analysis)
        .bind(previous)
        .execute(&mut *tx)
        .await?
    } else {
        sqlx::query(
            "INSERT INTO astering_wellness_shares (owner_id,viewer_id,allow_analysis)
                 VALUES($1,$2,$3) ON CONFLICT DO NOTHING",
        )
        .bind(actor.id())
        .bind(id)
        .bind(input.allow_analysis)
        .execute(&mut *tx)
        .await?
    };
    if rows.rows_affected() != 1 {
        return Err(Problem::conflict());
    }
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

pub(super) async fn revoke(
    State(app): State<Application>,
    actor: Actor,
    Path(id): Path<i64>,
) -> Result<StatusCode> {
    let mut tx = begin(&app, &actor).await?;
    sqlx::query("DELETE FROM astering_wellness_shares WHERE owner_id=$1 AND viewer_id=$2")
        .bind(actor.id())
        .bind(id)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}
