//! User-initiated summaries are private snapshots. Sharing a meal does not
//! share its author's history, comparison period, sleep data or reviews.
use super::*;
use astering_conversations::Error;
use chrono::Datelike;
use sha2::{Digest, Sha256};
mod facts;

#[derive(Clone, Copy, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Range {
    date_from: NaiveDate,
    date_until: NaiveDate,
    #[serde(default)]
    include_sleep: bool,
}
impl Range {
    fn validate(&self, today: NaiveDate) -> Result<()> {
        if self.date_from.year() < 1900
            || self.date_until > today
            || !(0..=3659).contains(&(self.date_until - self.date_from).num_days())
        {
            return Err(Problem::invalid());
        }
        Ok(())
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Request {
    client_id: String,
    period: String,
    date_from: NaiveDate,
    date_until: NaiveDate,
    include_sleep: bool,
    language: String,
    source_digest: String,
    model_binding: String,
    #[serde(default)]
    focus: String,
}
impl Request {
    fn validate(&self) -> Result<Range> {
        let start = self.date_from;
        let end = self.date_until;
        let same_year = start.year() == end.year();
        let same_month = same_year && start.month() == end.month();
        let valid = match self.period.as_str() {
            "day" => start == end,
            "week" => start.weekday() == chrono::Weekday::Mon && (end - start).num_days() < 7,
            "month" => start.day() == 1 && same_month,
            "quarter" => {
                same_year
                    && start.day() == 1
                    && start.month0().is_multiple_of(3)
                    && start.month0() / 3 == end.month0() / 3
            }
            "year" => same_year && start.ordinal() == 1,
            "custom" => true,
            _ => false,
        };
        if !valid
            || !matches!(self.language.as_str(), "zh" | "en")
            || self.source_digest.len() != 64
            || !self.source_digest.bytes().all(|v| v.is_ascii_hexdigit())
        {
            return Err(Problem::invalid());
        }
        Ok(Range {
            date_from: start,
            date_until: end,
            include_sleep: self.include_sleep,
        })
    }
}
async fn load(app: &Application, actor: &Actor, range: &Range) -> Result<facts::Snapshot> {
    if actor.0.is_automation() {
        return Err(Problem::denied());
    }
    // Tie samples, comparison and current period to a single database snapshot.
    let mut tx = app.0.pool.begin().await?;
    sqlx::query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ")
        .execute(&mut *tx)
        .await?;
    actor.0.revalidate(&mut tx).await?;
    let snap = facts::snapshot(&mut tx, app, actor, range).await?;
    tx.commit().await?;
    Ok(snap)
}

pub(super) async fn preview(
    State(app): State<Application>,
    actor: Actor,
    Query(range): Query<Range>,
) -> Result<Json<Value>> {
    let snap = load(&app, &actor, &range).await?;
    Ok(Json(
        json!({"source_digest":snap.digest,"facts":snap.facts}),
    ))
}

pub(super) async fn generate(
    State(app): State<Application>,
    actor: Actor,
    NamedJson(request): NamedJson<Request>,
) -> Result<(StatusCode, Json<Value>)> {
    let range = request.validate()?;
    let focus = text(&request.focus, 600)?;
    let key = client_id(&request.client_id)?;
    let fingerprint = format!(
        "{:x}",
        Sha256::digest(
            json!([
                request.date_from,
                request.date_until,
                request.include_sleep,
                request.source_digest,
                request.model_binding,
                request.period,
                request.language,
                focus
            ])
            .to_string()
        )
    );
    let _job = comments::Job::start(actor.id(), 0)?;
    let mut tx = begin(&app, &actor).await?;
    let duplicate = sqlx::query_as::<_,(i64,String)>("SELECT id,source_digest FROM astering_wellness_reviews WHERE owner_id=$1 AND client_id=$2::text::uuid")
        .bind(actor.id()).bind(&key).fetch_optional(&mut *tx).await?;
    tx.commit().await?;
    let created = |id: i64| (StatusCode::CREATED, Json(json!({"id":id})));
    if let Some((id, digest)) = duplicate {
        return if digest == fingerprint {
            Ok(created(id))
        } else {
            Err(Problem::conflict())
        };
    }
    let snap = load(&app, &actor, &range).await?;
    if request.model_binding.len() != 64
        || !request.model_binding.bytes().all(|n| n.is_ascii_hexdigit())
    {
        return Err(Problem::invalid());
    }
    if snap.digest != request.source_digest {
        return Err(Problem::conflict());
    }
    if snap.facts["current"]["recorded_days"] == 0 {
        return Err(Problem::Request(
            StatusCode::UNPROCESSABLE_ENTITY,
            0,
            "wellness_review_empty",
        ));
    }
    let mut payload = json!({"facts":snap.facts, "meal_examples":snap.samples,
        "language":request.language,"period":request.period,"focus":focus,"preset":snap.prefs.preset});
    if snap.prefs.preset == "custom" {
        payload["private_preference"] = json!(snap.prefs.preference);
    }
    let dispatch = receipts::Dispatch::default();
    let authorize = || async {
        let mut tx = begin(&app, &actor).await.map_err(|_| Error::Changed)?;
        let prefs = settings::preferences(&mut tx, actor.id())
            .await
            .map_err(|_| Error::Changed)?;
        if prefs.revision != snap.prefs.revision {
            return Err(Error::Changed);
        }
        dispatch.authorize(&mut tx, actor.id(), &key).await?;
        tx.commit().await.map_err(|_| Error::Changed)
    };
    let (report, model) = models(&app, &actor)
        .wellness_review(
            &payload,
            &request.model_binding,
            snap.prefs.revision,
            authorize,
        )
        .await
        .map_err(comments::analysis_error)?;
    // The provider ran without a held DB transaction. A concurrent change
    // invalidates the report instead of attaching it to new or deleted data.
    let mut tx = begin(&app, &actor).await?;
    if facts::snapshot(&mut tx, &app, &actor, &range).await?.digest != request.source_digest {
        return Err(Problem::conflict());
    }
    let id=sqlx::query_scalar::<_,i64>(
        "INSERT INTO astering_wellness_reviews(owner_id,client_id,period,date_from,date_until,model,source_digest,facts,report)
         VALUES($1,$2::text::uuid,$3,$4,$5,$6,$7,$8,$9)
         ON CONFLICT (owner_id,client_id) DO NOTHING RETURNING id")
        .bind(actor.id()).bind(key).bind(request.period).bind(request.date_from).bind(request.date_until)
        .bind(model).bind(fingerprint).bind(snap.facts).bind(report).fetch_optional(&mut *tx).await?.ok_or_else(Problem::conflict)?;
    tx.commit().await?;
    Ok(created(id))
}

const METADATA:&str = "jsonb_build_object('id',id,'model',model,'period',period,
    'date_from',date_from,'date_until',date_until,'created_at',created_at,'include_sleep',facts->'include_sleep')";
#[derive(Deserialize, Default)]
#[serde(deny_unknown_fields)]
pub(super) struct List {
    before_id: Option<i64>,
    date_from: Option<NaiveDate>,
    date_until: Option<NaiveDate>,
    page: Option<u32>,
    per_page: Option<u32>,
}
pub(super) async fn list(
    State(app): State<Application>,
    actor: Actor,
    Query(query): Query<List>,
) -> Result<Json<Value>> {
    let limit = query.per_page.unwrap_or(12);
    let page = query.page.unwrap_or(1);
    if !(1..=20).contains(&limit)
        || !(1..=1_000_000).contains(&page)
        || query.before_id.is_some_and(|id| id <= 0 || page != 1)
        || matches!((query.date_from,query.date_until),(Some(a),Some(b)) if a>b)
    {
        return Err(Problem::invalid());
    }
    let mut tx = begin(&app, &actor).await?;
    let mut result = sqlx::query_scalar::<_, Value>(const_str::concat!(
        "SELECT ",
        METADATA,
        " FROM astering_wellness_reviews WHERE owner_id=$1
           AND ($2::bigint IS NULL OR id<$2)
           AND ($3::date IS NULL OR date_until>=$3)
           AND ($4::date IS NULL OR date_from<=$4)
           ORDER BY id DESC LIMIT $5 OFFSET $6"
    ))
    .bind(actor.id())
    .bind(query.before_id)
    .bind(query.date_from)
    .bind(query.date_until)
    .bind(i64::from(limit + 1))
    .bind(i64::from((page - 1) * limit))
    .fetch_all(&mut *tx)
    .await?;
    tx.commit().await?;
    let more = result.len() > limit as usize;
    result.truncate(limit as usize);
    Ok(Json(json!({"items":result,"more":more})))
}

pub(super) async fn read(
    State(app): State<Application>,
    actor: Actor,
    Path(id): Path<i64>,
) -> Result<Json<Value>> {
    let mut tx = begin(&app, &actor).await?;
    let result = sqlx::query_scalar::<_, Value>(const_str::concat!(
        "SELECT ",
        METADATA,
        " || jsonb_build_object('facts',facts,'report',report)
        FROM astering_wellness_reviews WHERE id=$1 AND owner_id=$2"
    ))
    .bind(id)
    .bind(actor.id())
    .fetch_optional(&mut *tx)
    .await?
    .ok_or(MISSING)?;
    tx.commit().await?;
    Ok(Json(result))
}

pub(super) async fn remove(
    State(app): State<Application>,
    actor: Actor,
    Path(id): Path<i64>,
) -> Result<StatusCode> {
    let mut tx = begin(&app, &actor).await?;
    let removed = sqlx::query("DELETE FROM astering_wellness_reviews WHERE id=$1 AND owner_id=$2")
        .bind(id)
        .bind(actor.id())
        .execute(&mut *tx)
        .await?;
    if removed.rows_affected() != 1 {
        return Err(MISSING);
    }
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

pub(crate) async fn inspect(
    app: &Application,
    actor: &Actor,
    name: &str,
    args: &Value,
) -> Result<Value> {
    let state = State(app.clone());
    let owner = Actor(actor.0.clone());
    match name {
        "list_wellness_reviews" => {
            let query = serde_json::from_value(args.clone()).map_err(|_| Problem::invalid())?;
            Ok(list(state, owner, Query(query)).await?.0)
        }
        "get_wellness_review" => {
            let id = args["id"].as_i64().ok_or_else(Problem::invalid)?;
            let mut item = read(state, owner, Path(id)).await?.0;
            if let Some(facts) = item["facts"].as_object_mut() {
                facts.remove("points");
            }
            item["review_id"] = id.into();
            Ok(item)
        }
        "get_wellness_report_data" => {
            let range = serde_json::from_value(args.clone()).map_err(|_| Problem::invalid())?;
            let mut facts = load(app, actor, &range).await?.facts;
            if let Some(meta) = facts.as_object_mut() {
                meta.remove("points");
            }
            Ok(facts)
        }
        _ => Err(Problem::denied()),
    }
}
