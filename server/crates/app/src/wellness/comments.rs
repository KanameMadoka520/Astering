use super::*;
use astering_conversations::{Error, MealAnalysisInput, MealLanguage, MealPreset};
use std::{
    collections::HashSet,
    sync::{LazyLock, Mutex},
};

// Never reveal a third person's activity to another viewer. The journal's
// own comments follow its visibility. Responses by friends are bilateral.
pub(super) const VISIBLE: &str = "(e.owner_id=$1 OR c.initiator_id IN ($1,e.owner_id))";
pub(super) const ITEM: &str = "jsonb_build_object('id',c.id,'initiator_id',c.initiator_id,
    'username',w.username,'name',COALESCE(NULLIF(w.name,''),w.username),'kind',c.kind,'body',c.body,
    'suggestion',c.suggestion,'model',c.model,'used_image',c.used_image,'kcal_low',c.kcal_low,
    'kcal_high',c.kcal_high,'created_at',c.created_at,'entry_revision',c.entry_revision)";

#[derive(Deserialize)]
pub(super) struct Cursor {
    before_id: Option<i64>,
}

fn page_of(mut items: Vec<Value>) -> Json<Value> {
    let more = items.len() > 20;
    items.truncate(20);
    Json(json!({"items":items,"more":more}))
}

pub(super) async fn page(
    State(app): State<Application>,
    actor: Actor,
    Path(id): Path<i64>,
    Query(q): Query<Cursor>,
) -> Result<Json<Value>> {
    let mut tx = begin(&app, &actor).await?;
    access(&mut tx, actor.id(), id, false).await?;
    let items = sqlx::query_scalar::<_, Value>(const_str::concat!(
        "SELECT ",
        ITEM,
        " FROM astering_wellness_comments c
         JOIN users w ON w.id=c.initiator_id JOIN astering_wellness_entries e ON e.id=c.entry_id
         WHERE ",
        VISIBLE,
        " AND c.entry_id=$2 AND ($3::bigint IS NULL OR c.id<$3)
         ORDER BY c.id DESC LIMIT 21"
    ))
    .bind(actor.id())
    .bind(id)
    .bind(q.before_id)
    .fetch_all(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(page_of(items))
}

// After losing access to an entry, the caller can still identify and remove
// their own comment. No details about the other person's meal are returned.
pub(super) async fn mine(
    State(app): State<Application>,
    actor: Actor,
    Query(q): Query<Cursor>,
) -> Result<Json<Value>> {
    let mut tx = begin(&app, &actor).await?;
    let items=sqlx::query_scalar::<_,Value>(const_str::concat!(
        "SELECT jsonb_build_object('id',c.id,'kind',c.kind,'created_at',c.created_at,
         'model',c.model,'body',CASE WHEN (e.owner_id=$1 OR s.viewer_id IS NOT NULL) AND ", ACTIVE,"
         THEN c.body END)
         FROM astering_wellness_comments c JOIN astering_wellness_entries e ON e.id=c.entry_id
         JOIN users u ON u.id=e.owner_id LEFT JOIN astering_wellness_shares s ON s.owner_id=e.owner_id AND s.viewer_id=$1
         WHERE c.initiator_id=$1 AND ($2::bigint IS NULL OR c.id<$2)
         ORDER BY c.id DESC LIMIT 21"
    )).bind(actor.id()).bind(q.before_id).fetch_all(&mut *tx).await?;
    tx.commit().await?;
    Ok(page_of(items))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Text {
    client_id: String,
    revision: i64,
    body: String,
}

type Created = (StatusCode, Json<Value>);

fn created(id: i64) -> Created {
    (StatusCode::CREATED, Json(json!({"id":id})))
}

pub(super) async fn post_text(
    State(app): State<Application>,
    actor: Actor,
    Path(id): Path<i64>,
    NamedJson(input): NamedJson<Text>,
) -> Result<Created> {
    let body = text(&input.body, 1000)?;
    if body.is_empty() {
        return Err(Problem::invalid());
    }
    let key = client_id(&input.client_id)?;
    let mut tx = begin(&app, &actor).await?;
    receipts::check(&mut tx, actor.id(), &key).await?;
    let (_, revision) = access(&mut tx, actor.id(), id, false).await?;
    if revision != input.revision {
        return Err(Problem::conflict());
    }
    let comment=sqlx::query_scalar::<_,i64>("INSERT INTO astering_wellness_comments AS old
        (entry_id,initiator_id,client_id,kind,body,entry_revision)
        VALUES($1,$2,$3::text::uuid,'text',$4,$5)
        ON CONFLICT(initiator_id,client_id) DO UPDATE SET body=EXCLUDED.body
        WHERE old.entry_id=$1 AND old.kind='text' AND old.body=$4 AND old.entry_revision=$5 RETURNING id")
        .bind(id).bind(actor.id()).bind(&key).bind(body).bind(revision)
        .fetch_optional(&mut *tx).await?.ok_or_else(Problem::conflict)?;
    // Recheck after a possible wait for a concurrent deletion of this key.
    receipts::check(&mut tx, actor.id(), &key).await?;
    tx.commit().await?;
    Ok(created(comment))
}

pub(super) async fn remove(
    State(app): State<Application>,
    actor: Actor,
    Path(id): Path<i64>,
) -> Result<StatusCode> {
    let mut tx = begin(&app, &actor).await?;
    let key = sqlx::query_scalar::<_, String>(
        "DELETE FROM astering_wellness_comments WHERE id=$1 AND initiator_id=$2
         RETURNING client_id::text",
    )
    .bind(id)
    .bind(actor.id())
    .fetch_optional(&mut *tx)
    .await?
    .ok_or(MISSING)?;
    receipts::mark(&mut tx, actor.id(), &key).await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Clone, Deserialize, Eq, PartialEq)]
#[serde(deny_unknown_fields)]
pub(super) struct Analyze {
    pub(super) model_binding: Option<String>,
    pub(super) client_id: String,
    pub(super) revision: i64,
    pub(super) language: String,
    #[serde(default)]
    follow: bool,
}

pub(super) fn analysis_error(e: Error) -> Problem {
    let (status, code) = match e {
        Error::Config | Error::NoAssistant | Error::UnavailableChoice | Error::Forbidden => (
            StatusCode::UNPROCESSABLE_ENTITY,
            "wellness_model_unavailable",
        ),
        Error::InvalidAttachment => (StatusCode::UNPROCESSABLE_ENTITY, "wellness_vision_required"),
        Error::InvalidRecord => (StatusCode::BAD_GATEWAY, "wellness_reply_invalid"),
        Error::InvalidPage => return Problem::invalid(),
        Error::Changed | Error::ReplyChanged => (StatusCode::CONFLICT, "wellness_settings_changed"),
        _ => (StatusCode::BAD_GATEWAY, "wellness_model_failed"),
    };
    Problem::Request(status, 0, code)
}

// Deduplicate impatient double clicks across tabs, not across unrelated meals
// or accounts. No connection or database lock is held over model I/O.
static ACTIVE_JOBS: LazyLock<Mutex<HashSet<(i64, i64)>>> = LazyLock::new(Mutex::default);
pub(super) struct Job((i64, i64));
impl Job {
    pub(super) fn start(user: i64, id: i64) -> Result<Self> {
        let mut jobs = ACTIVE_JOBS.lock().unwrap_or_else(|e| e.into_inner());
        if !jobs.insert((user, id)) {
            return Err(Problem::Request(StatusCode::CONFLICT, 0, "wellness_busy"));
        }
        Ok(Self((user, id)))
    }
}
impl Drop for Job {
    fn drop(&mut self) {
        ACTIVE_JOBS
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .remove(&self.0);
    }
}

#[derive(sqlx::FromRow)]
struct Meal {
    kind: String,
    description: String,
    kcal: Option<i32>,
    photo_count: i64,
}

pub(super) async fn analyze(
    State(app): State<Application>,
    actor: Actor,
    Path(id): Path<i64>,
    NamedJson(input): NamedJson<Analyze>,
) -> Result<Created> {
    if input.follow {
        return follow::serve(app, actor, id, input).await;
    }
    produce(app, actor, id, input, |_, _, _| {}).await
}

pub(super) async fn produce(
    app: Application,
    actor: Actor,
    id: i64,
    input: Analyze,
    progress: impl Fn(&'static str, usize, usize),
) -> Result<Created> {
    let language = match input.language.as_str() {
        "zh" => MealLanguage::Zh,
        "en" => MealLanguage::En,
        _ => return Err(Problem::invalid()),
    };
    let key = client_id(&input.client_id)?;
    let _job = Job::start(actor.id(), id)?;
    let mut tx = begin(&app, &actor).await?;
    let (_, revision) = access(&mut tx, actor.id(), id, true).await?;
    if revision != input.revision {
        return Err(Problem::conflict());
    }
    if let Some((comment, duplicate)) = sqlx::query_as::<_, (i64, bool)>(
        "SELECT id,entry_id=$3 AND entry_revision=$4 AND kind='arona'
           FROM astering_wellness_comments WHERE initiator_id=$1 AND client_id=$2::text::uuid",
    )
    .bind(actor.id())
    .bind(&key)
    .bind(id)
    .bind(revision)
    .fetch_optional(&mut *tx)
    .await?
    {
        return if duplicate {
            Ok(created(comment))
        } else {
            Err(Problem::conflict())
        };
    }
    let meal = sqlx::query_as::<_, Meal>(
        "SELECT e.kind,e.description,e.kcal,
           (SELECT count(*) FROM astering_wellness_photos p WHERE p.entry_id=e.id) AS photo_count
        FROM astering_wellness_entries e
        WHERE e.id=$1 AND e.kind<>'water'",
    )
    .bind(id)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or_else(Problem::invalid)?;
    let prefs = settings::preferences(&mut tx, actor.id()).await?;
    tx.commit().await?;
    let load = |position, small| {
        let (app, actor) = (&app, &actor);
        async move {
            let mut tx = begin(app, actor).await.map_err(|_| Error::Changed)?;
            let (owner, current) = access(&mut tx, actor.id(), id, true)
                .await
                .map_err(|_| Error::Changed)?;
            if current != revision {
                return Err(Error::Changed);
            }
            let photo =
                crate::drive::meals::Original::lookup(&mut tx, owner, id, None, position as i32)
                    .await
                    .map_err(|_| Error::Changed)?;
            tx.commit().await.map_err(|_| Error::Changed)?;
            let bytes = photo
                .read(&app.0.drive)
                .await
                .map_err(|_| Error::InvalidRecord)?;
            photos::for_model(bytes, small)
                .await
                .map_err(|_| Error::InvalidRecord)
        }
    };
    let preset = match prefs.preset.as_str() {
        "balanced" => MealPreset::Balanced,
        "energy" => MealPreset::Energy,
        "protein" => MealPreset::Protein,
        "variety" => MealPreset::Variety,
        "custom" => MealPreset::Custom,
        _ => return Err(Problem::invalid()),
    };
    // Re-check the food grant and both revisions immediately before each
    // upstream send (including a fallback key) and during a slow response.
    let dispatch = receipts::Dispatch::default();
    let authorize = || async {
        let mut tx = begin(&app, &actor).await.map_err(|_| Error::Changed)?;
        let (_, current) = access(&mut tx, actor.id(), id, true)
            .await
            .map_err(|_| Error::Changed)?;
        let settings = settings::preferences(&mut tx, actor.id())
            .await
            .map_err(|_| Error::Changed)?;
        if current != revision || settings.revision != prefs.revision {
            return Err(Error::Changed);
        }
        dispatch.authorize(&mut tx, actor.id(), &key).await?;
        tx.commit().await.map_err(|_| Error::Changed)
    };
    let result = models(&app, &actor)
        .analyze_meal(
            MealAnalysisInput {
                meal: &meal.kind,
                description: &meal.description,
                kcal: meal.kcal.map(|v| v as u32),
                photo_count: meal.photo_count as usize,
                language,
                preset,
                preference: (prefs.preset == "custom").then_some(prefs.preference.as_str()),
            },
            input
                .model_binding
                .as_deref()
                .map(|value| (value, prefs.revision)),
            authorize,
            load,
            progress,
        )
        .await;
    let mut tx = begin(&app, &actor).await?;
    let (_, current) = access(&mut tx, actor.id(), id, true).await?;
    if current != revision
        || settings::preferences(&mut tx, actor.id()).await?.revision != prefs.revision
    {
        return Err(Problem::conflict());
    }
    let analysis = result.map_err(analysis_error)?;
    let (low, high) = analysis
        .calorie_range
        .map(|v| (Some(v.low as i32), Some(v.high as i32)))
        .unwrap_or_default();
    let comment=sqlx::query_scalar::<_,i64>("INSERT INTO astering_wellness_comments
        (entry_id,initiator_id,client_id,kind,body,suggestion,model,used_image,kcal_low,kcal_high,entry_revision)
        VALUES ($1,$2,$3::text::uuid,'arona',$4,$5,$6,$7,$8,$9,$10) RETURNING id")
        .bind(id).bind(actor.id()).bind(key).bind(analysis.analysis).bind(analysis.suggestion)
        .bind(analysis.model).bind(analysis.used_image).bind(low).bind(high).bind(revision)
        .fetch_one(&mut *tx).await?;
    tx.commit().await?;
    Ok(created(comment))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn unrelated_analyses_never_share_a_lock() {
        let a = Job::start(1, 1).unwrap();
        assert!(Job::start(1, 1).is_err());
        let _other = Job::start(2, 1).unwrap();
        let _next = Job::start(1, 2).unwrap();
        drop(a);
        assert!(Job::start(1, 1).is_ok());
    }
}
