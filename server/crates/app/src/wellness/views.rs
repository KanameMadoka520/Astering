use super::*;

// Only the owner's latest estimate for the current version counts. A friend
// cannot change the nutritional totals and a manual entry always wins.
pub(super) const ESTIMATE: &str = " LEFT JOIN LATERAL (
    SELECT c.kcal_low,c.kcal_high FROM astering_wellness_comments c
    WHERE c.entry_id=e.id AND c.initiator_id=e.owner_id AND c.kind='arona'
      AND c.entry_revision=e.revision AND c.kcal_low IS NOT NULL AND c.kcal_high IS NOT NULL
    ORDER BY c.id DESC LIMIT 1
) a ON e.kcal IS NULL AND e.kind<>'water' ";

#[derive(Deserialize)]
pub(super) struct Range {
    start: NaiveDate,
    end: NaiveDate,
}

pub(super) async fn summary(
    State(app): State<Application>,
    actor: Actor,
    Query(range): Query<Range>,
) -> Result<Json<Value>> {
    if !(0..=399).contains(&(range.end - range.start).num_days()) {
        return Err(Problem::invalid());
    }
    let mut tx = begin(&app, &actor).await?;
    let days = daily(&mut tx, actor.id(), range.start, range.end).await?;
    tx.commit().await?;
    Ok(Json(json!({"days":days})))
}

pub(super) async fn daily(
    db: &mut PgConnection,
    owner: i64,
    start: NaiveDate,
    end: NaiveDate,
) -> Result<Vec<Value>> {
    let days = sqlx::query_scalar::<_, Value>(const_str::concat!(
        "SELECT jsonb_build_object('day',e.local_day,'water_ml',SUM(e.water_ml),
        'water_count',COUNT(*) FILTER(WHERE e.kind='water'),
        'meal_count',COUNT(*) FILTER(WHERE e.kind<>'water'),
        'breakfast',COUNT(*) FILTER(WHERE e.kind='breakfast'),
        'lunch',COUNT(*) FILTER(WHERE e.kind='lunch'),
        'dinner',COUNT(*) FILTER(WHERE e.kind='dinner'),
        'snack',COUNT(*) FILTER(WHERE e.kind='snack'),
        'kcal_low',SUM(COALESCE(e.kcal,a.kcal_low)),
        'kcal_high',SUM(COALESCE(e.kcal,a.kcal_high)),
        'kcal_count',COUNT(COALESCE(e.kcal,a.kcal_low)))
        FROM astering_wellness_entries e ",
        ESTIMATE,
        "WHERE e.owner_id=$1 AND e.local_day BETWEEN $2 AND $3
        GROUP BY e.local_day ORDER BY e.local_day"
    ))
    .bind(owner)
    .bind(start)
    .bind(end)
    .fetch_all(db)
    .await?;
    Ok(days)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Feed {
    scope: String,
    category: Option<Category>,
    owner_id: Option<i64>,
    day: Option<NaiveDate>,
    entry_id: Option<i64>,
    before_time: Option<DateTime<Utc>>,
    before_id: Option<i64>,
}

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
enum Category {
    Food,
    Water,
}

const LIMIT: usize = 20;

pub(super) async fn page(
    State(app): State<Application>,
    actor: Actor,
    Query(q): Query<Feed>,
) -> Result<Json<Value>> {
    if q.before_time.is_some() != q.before_id.is_some()
        || q.before_id.is_some_and(|id| id <= 0)
        || q.entry_id
            .is_some_and(|id| id <= 0 || q.scope != "mine" || q.before_id.is_some())
    {
        return Err(Problem::invalid());
    }
    let mut tx = begin(&app, &actor).await?;
    let owner =
        match q.scope.as_str() {
            "mine" if q.owner_id.is_none() && q.day.is_some() => Some(actor.id()),
            "circle" if q.owner_id.is_none() => None,
            "shared" if q.owner_id.is_some_and(|id| id > 0 && id != actor.id()) => {
                let owner = q.owner_id.ok_or_else(Problem::invalid)?;
                sqlx::query_scalar::<_, i64>(const_str::concat!(
                "SELECT s.owner_id FROM astering_wellness_shares s JOIN users u ON u.id=s.owner_id
                   WHERE s.owner_id=$1 AND s.viewer_id=$2 AND ",ACTIVE," FOR SHARE OF s,u"
            ))
                .bind(owner)
                .bind(actor.id())
                .fetch_optional(&mut *tx)
                .await?
                .ok_or(MISSING)?;
                Some(owner)
            }
            _ => return Err(Problem::invalid()),
        };
    // A single snapshot for the page, grants, people and comment previews.
    // The cursor includes the serial id because quick pours may share a minute.
    let mut items=sqlx::query_scalar::<_,Value>(const_str::concat!(
        "WITH visible(owner_id,can_analyze) AS (
           SELECT $1::bigint,TRUE WHERE $2::bigint IS NULL OR $2=$1
           UNION ALL
           SELECT s.owner_id,s.allow_analysis FROM astering_wellness_shares s
            WHERE s.viewer_id=$1 AND (s.owner_id=$2 OR ($2 IS NULL AND EXISTS(
              SELECT FROM astering_wellness_shares r WHERE r.viewer_id=s.owner_id AND r.owner_id=$1)))
         ), page AS (
           SELECT e.*,v.can_analyze,COALESCE(NULLIF(u.name,''),u.username) AS display_name,u.username
            FROM visible v JOIN astering_wellness_entries e USING(owner_id)
              JOIN users u ON u.id=e.owner_id
            WHERE ", ACTIVE," AND ($3::date IS NULL OR e.local_day=$3)
              AND ($7::boolean IS NULL OR (e.kind='water')=$7)
              AND ($8::bigint IS NULL OR e.id=$8)
              AND ($4::timestamptz IS NULL OR (e.logged_at,e.id)<($4,$5::bigint))
            ORDER BY e.logged_at DESC,e.id DESC LIMIT $6
         )
         SELECT jsonb_build_object('id',e.id,'owner_id',e.owner_id,'username',e.username,'name',e.display_name,
           'kind',e.kind,'description',e.description,'water_ml',e.water_ml,'kcal',e.kcal,
           'kcal_low',coalesce(e.kcal,a.kcal_low),'kcal_high',coalesce(e.kcal,a.kcal_high),
           'logged_at',e.logged_at,'local_day',e.local_day,'revision',e.revision,
           'has_photo',EXISTS(SELECT FROM astering_wellness_photos WHERE entry_id=e.id),
           'photo_ids',ARRAY(SELECT p.photo_id FROM astering_wellness_photos p
                             WHERE p.entry_id=e.id ORDER BY p.position),
           'can_analyze',e.can_analyze AND e.kind<>'water',
           'comments',COALESCE((
             SELECT jsonb_agg(sample.item ORDER BY sample.id DESC) FROM (
                SELECT c.id,",comments::ITEM," AS item
                 FROM astering_wellness_comments c JOIN users w ON w.id=c.initiator_id
                WHERE c.entry_id=e.id AND ",comments::VISIBLE,"
                ORDER BY c.id DESC LIMIT 4
             ) sample
           ),'[]'::jsonb)) || CASE WHEN e.owner_id=$1 THEN jsonb_build_object(
             'photo_file_ids',ARRAY(SELECT p.file_id FROM astering_wellness_photos p
                                    WHERE p.entry_id=e.id ORDER BY p.position))
             ELSE '{}'::jsonb END
         FROM page e ",ESTIMATE," ORDER BY e.logged_at DESC,e.id DESC"
    )).bind(actor.id()).bind(owner).bind(q.day).bind(q.before_time).bind(q.before_id)
       .bind((LIMIT+1) as i64)
       .bind(q.category.map(|value| matches!(value, Category::Water)))
       .bind(q.entry_id)
       .fetch_all(&mut *tx).await?;
    tx.commit().await?;
    let more = items.len() > LIMIT;
    items.truncate(LIMIT);
    for entry in &mut items {
        if let Some(list) = entry["comments"].as_array_mut() {
            let older = list.len() > 3;
            list.truncate(3);
            entry["more_comments"] = json!(older);
        }
    }
    Ok(Json(json!({"items":items,"more":more})))
}
