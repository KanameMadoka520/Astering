//! Bounded spoken lookup over the documents I can read. The JSON result has no content, excerpts
//! or transcript text. A transcript phrase and capture time must match the
//! very same segment, including in latest-recording mode.
use super::*;
use crate::object::NamedJson;
use axum::extract::RawQuery;
use chrono::{Datelike, NaiveDate};
use sqlx::PgConnection;

const WINDOW: Problem = Problem::Request(StatusCode::BAD_REQUEST, 0, "invalid_note_date_window");
const PHRASE: Problem = Problem::Request(StatusCode::BAD_REQUEST, 0, "invalid_transcript_filter");

#[derive(Deserialize, Default)]
#[serde(default, deny_unknown_fields)]
pub(super) struct Lookup {
    q: String,
    pinned: Option<bool>,
    date_from: String,
    date_until: String,
    time_field: String,
    day_part: String,
    transcript_contains: String,
}

// On HTTP, an omitted or null filter is unrestricted. A present, empty
// date or transcript filter is invalid and must not broaden the search.
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Filters {
    q: Option<String>,
    pinned: Option<bool>,
    date_from: Option<String>,
    date_until: Option<String>,
    time_field: Option<String>,
    day_part: Option<String>,
    transcript_contains: Option<String>,
    #[serde(rename = "$schema")]
    _schema: Option<serde::de::IgnoredAny>,
}

impl Filters {
    fn query(self) -> Result<Lookup> {
        if [&self.date_from, &self.date_until]
            .iter()
            .any(|value| value.as_ref().is_some_and(|s| s.chars().count() != 10))
            || self.time_field.as_deref().is_some_and(|s| {
                !matches!(s, "activity" | "created" | "recorded" | "latest_recording")
            })
            || self
                .day_part
                .as_deref()
                .is_some_and(|s| !matches!(s, "morning" | "afternoon" | "evening"))
            || self
                .transcript_contains
                .as_ref()
                .is_some_and(|s| !(1..=120).contains(&s.chars().count()))
        {
            return Err(Problem::invalid());
        }
        Ok(Lookup {
            q: self.q.unwrap_or_default(),
            pinned: self.pinned,
            date_from: self.date_from.unwrap_or_default(),
            date_until: self.date_until.unwrap_or_default(),
            time_field: self.time_field.unwrap_or_default(),
            day_part: self.day_part.unwrap_or_default(),
            transcript_contains: self.transcript_contains.unwrap_or_default(),
        })
    }
}

impl Lookup {
    fn bounded(&self) -> bool {
        !self.date_from.is_empty() || !self.date_until.is_empty() || !self.day_part.is_empty()
    }
    fn recording(&self) -> bool {
        matches!(self.time_field.as_str(), "recorded" | "latest_recording")
    }
    fn validate(&self) -> Result<()> {
        self.validate_limit(240)
    }
    fn validate_limit(&self, maximum: usize) -> Result<()> {
        if self.q.chars().count() > maximum || self.q.contains('\0') {
            return Err(Problem::invalid());
        }
        let phrase = &self.transcript_contains;
        if !phrase.is_empty()
            && (!self.recording()
                || self.date_from.is_empty()
                || self.date_until.is_empty()
                || phrase.trim().is_empty()
                || phrase.chars().count() > 120
                || phrase.contains(['%', '_', '\\'])
                || phrase.chars().any(|c| c.is_control()))
        {
            return Err(PHRASE);
        }
        if !matches!(
            self.time_field.as_str(),
            "" | "activity" | "created" | "recorded" | "latest_recording"
        ) {
            return Err(Problem::Request(
                StatusCode::BAD_REQUEST,
                0,
                "invalid_note_time_field",
            ));
        }
        Ok(())
    }

    fn local_times(&self) -> Result<(NaiveDate, NaiveDate, NaiveDateTime, NaiveDateTime)> {
        fn day(v: &str) -> Result<NaiveDate> {
            let date = NaiveDate::parse_from_str(v, "%Y-%m-%d").map_err(|_| WINDOW)?;
            if !(1970..=9998).contains(&date.year()) || date.to_string() != v {
                return Err(WINDOW);
            }
            Ok(date)
        }
        let start = day(&self.date_from)?;
        let end = day(&self.date_until)?;
        let len = (end - start).num_days();
        if !(1..=31).contains(&len) || !self.day_part.is_empty() && len != 1 {
            return Err(WINDOW);
        }
        let (from, to) = match self.day_part.as_str() {
            "" => (start.and_hms_opt(0, 0, 0), end.and_hms_opt(0, 0, 0)),
            "morning" => (start.and_hms_opt(0, 0, 0), start.and_hms_opt(12, 0, 0)),
            "afternoon" => (start.and_hms_opt(12, 0, 0), start.and_hms_opt(18, 0, 0)),
            "evening" => (start.and_hms_opt(18, 0, 0), end.and_hms_opt(0, 0, 0)),
            _ => return Err(WINDOW),
        };
        Ok((start, end, from.ok_or(WINDOW)?, to.ok_or(WINDOW)?))
    }

    async fn bounds(
        &self,
        db: &mut PgConnection,
        app: &Application,
        actor: &Actor,
    ) -> Result<(Option<NaiveDateTime>, Option<NaiveDateTime>)> {
        if !self.bounded() {
            return Ok((None, None));
        }
        let (start, end, from, to) = self.local_times()?;
        // Use the same fallback as calendar days for an old account's
        // machine-local or unresolved preference. Captures remain strict.
        let zone = crate::tasks::timezone(db, app, actor, "").await?;
        // Convert civil times independently across DST transitions. Reject
        // skipped local dates instead of inventing a day (Pacific/Apia, 2011).
        let (left,right,valid):(NaiveDateTime,NaiveDateTime,bool)=sqlx::query_as(
            "SELECT ($1::timestamp AT TIME ZONE $3) AT TIME ZONE 'UTC',
                    ($2::timestamp AT TIME ZONE $3) AT TIME ZONE 'UTC',
                    bool_and(((d AT TIME ZONE $3) AT TIME ZONE $3)::date=d::date)
             FROM generate_series($4::date::timestamp,$5::date::timestamp,interval '1 day') days(d)")
            .bind(from).bind(to).bind(&zone).bind(start).bind(end).fetch_one(db).await?;
        if !valid || left >= right {
            return Err(WINDOW);
        }
        Ok((Some(left), Some(right)))
    }
}

const SCOPE: &str = " AND ($4='all' OR ($4='mine' AND n.owner_id=$1)
    OR ($4='incoming' AND n.owner_id<>$1)
    OR ($4='shared' AND EXISTS (SELECT FROM astering_note_members m WHERE m.note_id=n.id)))";
const READABLE: &str = "(n.owner_id=$1 OR (n.id IN (SELECT note_id FROM astering_note_members WHERE user_id=$1)
    AND astering_note_role(n.id,n.owner_id,$1) IS NOT NULL)) AND ($2::boolean IS NULL OR n.pinned=$2)
    AND ($3::text='' OR n.title ILIKE '%'||$3||'%' OR n.content ILIKE '%'||$3||'%')";

pub(crate) async fn list(
    State(app): State<Application>,
    actor: Actor,
    RawQuery(q): RawQuery,
) -> Result<Json<Value>> {
    let page = Page::parse(q.as_deref(), app.0.page_max)?;
    let pinned = match page.get("pinned") {
        "" => None,
        "true" => Some(true),
        "false" => Some(false),
        _ => return Err(Problem::invalid()),
    };
    let scope = match page.get("scope") {
        "" | "all" => "all",
        value @ ("mine" | "shared" | "incoming") => value,
        _ => return Err(Problem::invalid()),
    };
    let search = page.get("q");
    if search.contains('\0') {
        return Err(Problem::invalid());
    }
    let mut tx = app.0.pool.begin().await?;
    sqlx::query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY")
        .execute(&mut *tx)
        .await?;
    let total = sqlx::query_scalar::<_, i64>(const_str::concat!(
        "SELECT count(*) FROM aster_notes n WHERE ",
        READABLE,
        SCOPE
    ))
    .bind(actor.id())
    .bind(pinned)
    .bind(search)
    .bind(scope)
    .fetch_one(&mut *tx)
    .await?;
    let rows = sqlx::query_as::<_, Note>(const_str::concat!(
        "SELECT ",
        META,
        ",''::text AS content
        FROM aster_notes n WHERE ",
        READABLE,
        SCOPE,
        " ORDER BY pinned DESC,updated DESC,id DESC LIMIT $5 OFFSET $6"
    ))
    .bind(actor.id())
    .bind(pinned)
    .bind(search)
    .bind(scope)
    .bind(page.size)
    .bind(page.offset)
    .fetch_all(&mut *tx)
    .await?;
    let mut items = rows.into_iter().map(Note::json).collect::<Vec<_>>();
    collab::decorate(&mut tx, actor.id(), &mut items).await?;
    tx.commit().await?;
    Ok(page.response(&app, "PaginatedAsterNote", items, total))
}

#[derive(sqlx::FromRow)]
struct Hit {
    id: i64,
    title: String,
    created: NaiveDateTime,
    updated: NaiveDateTime,
    total: i64,
    matched: Option<i64>,
}

pub(super) async fn lookup(
    State(app): State<Application>,
    actor: Actor,
    NamedJson(filters): NamedJson<Filters>,
) -> Result<Json<Value>> {
    let q = filters.query()?;
    q.validate()?;
    let mut tx = app.0.auth.begin_authorized(&actor.0).await?;
    let rows = hits(&app, &actor, &mut tx, &q, 12, 0).await?;
    tx.commit().await?;
    let total = rows.first().map_or(0, |r| r.total);
    let items=rows.into_iter().map(|r|{
        let mut v=json!({"id":r.id,"title":r.title,"created":stamp(Some(r.created)),"updated":stamp(Some(r.updated))});
        if let Some(id)=r.matched{v["matched_segment_id"]=id.into()}
        v
    }).collect();
    Ok(Page::parse(None, 12)?.response(&app, "PaginatedAsterNoteMatch", items, total))
}

async fn hits(
    app: &Application,
    actor: &Actor,
    db: &mut PgConnection,
    q: &Lookup,
    limit: i64,
    offset: i64,
) -> Result<Vec<Hit>> {
    let (from, to) = q.bounds(db, app, actor).await?;
    let latest = q.time_field == "latest_recording";
    let segment = latest || q.recording() && q.bounded();
    let mut predicate = READABLE.to_string();
    if q.recording() {
        predicate.push_str(" AND n.segment_count>0")
    }
    if !q.recording() && q.bounded() {
        predicate.push_str(if q.time_field == "created" {
            " AND n.created>=$4 AND n.created<$5"
        } else {
            " AND ((n.created>=$4 AND n.created<$5) OR (n.updated>=$4 AND n.updated<$5))"
        })
    }
    let join = if segment {
        let order = if latest {
            "s.captured_at DESC,s.id DESC"
        } else {
            "s.id"
        };
        format!("JOIN LATERAL (SELECT s.id,s.captured_at FROM aster_note_segments s WHERE s.note_id=n.id
            AND s.captured_at IS NOT NULL AND ($4::timestamp IS NULL OR (s.captured_at>=$4 AND s.captured_at<$5))
            AND ($6::text='' OR s.text ILIKE '%'||$6||'%') ORDER BY {order} LIMIT 1) hit ON true")
    } else {
        String::new()
    };
    let matched = if segment { "hit.id" } else { "NULL::bigint" };
    let order = if latest {
        "hit.captured_at DESC,hit.id DESC"
    } else if q.time_field == "created" {
        "n.created DESC,n.id DESC"
    } else if q.time_field.is_empty() && !q.bounded() {
        "n.pinned DESC,n.updated DESC,n.id DESC"
    } else {
        "n.updated DESC,n.id DESC"
    };
    let limit = if latest { 1 } else { limit };
    let count = if latest {
        "1::bigint"
    } else {
        "count(*) over()"
    };
    // All fragments above are internal predicates and orderings. Bind page
    // coordinates too, so different offsets reuse one prepared statement.
    let pagination = if segment {
        " LIMIT $7 OFFSET $8"
    } else if q.bounded() {
        " LIMIT $6 OFFSET $7"
    } else {
        " LIMIT $4 OFFSET $5"
    };
    let mut sql =
        sqlx::QueryBuilder::<sqlx::Postgres>::new("SELECT n.id,n.title,n.created,n.updated,");
    let mut query = sql
        .push(matched)
        .push(" matched,")
        .push(count)
        .push(" total FROM aster_notes n ")
        .push(join)
        .push(" WHERE ")
        .push(predicate)
        .push(" ORDER BY ")
        .push(order)
        .push(pagination)
        .build_query_as::<Hit>()
        .bind(actor.id())
        .bind(q.pinned)
        .bind(&q.q);
    if segment || q.bounded() {
        query = query.bind(from).bind(to)
    }
    if segment {
        query = query.bind(&q.transcript_contains)
    }
    Ok(query.bind(limit).bind(offset).fetch_all(db).await?)
}
/// Shared date and transcript predicates. Voice results never include the
/// article excerpt. The agent additionally gets metadata and revision.
pub(super) async fn summaries(app: &Application, actor: &Actor, args: &Value) -> Result<Value> {
    let page = args["page"].as_i64().unwrap_or(1);
    let per_page = args["per_page"]
        .as_i64()
        .unwrap_or(25)
        .min(i64::from(app.0.page_max));
    if !(1..=10_000_000).contains(&page) || !(1..=25).contains(&per_page) {
        return Err(Problem::invalid());
    }
    let mut fields = args.as_object().cloned().ok_or_else(Problem::invalid)?;
    fields.remove("page");
    fields.remove("per_page");
    if let Some(q) = fields.remove("query") {
        fields.insert("q".into(), q);
    }
    let q: Lookup = serde_json::from_value(fields.into()).map_err(|_| Problem::invalid())?;
    q.validate_limit(250)?;
    let mut tx = app.0.pool.begin().await?;
    sqlx::query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ")
        .execute(&mut *tx)
        .await?;
    actor.0.revalidate(&mut tx).await?;
    let size = if q.time_field == "latest_recording" {
        1
    } else {
        per_page
    };
    let rows = if q.time_field == "latest_recording" && page > 1 {
        vec![]
    } else {
        hits(app, actor, &mut tx, &q, size, (page - 1) * size).await?
    };
    let total = if rows.is_empty() && page > 1 {
        hits(app, actor, &mut tx, &q, 1, 0)
            .await?
            .first()
            .map_or(0, |r| r.total)
    } else {
        rows.first().map_or(0, |r| r.total)
    };
    let ids = rows.iter().map(|r| r.id).collect::<Vec<_>>();
    let details=sqlx::query_as::<_,Note>(const_str::concat!("SELECT ", META, ",''::text AS content FROM aster_notes WHERE astering_note_role(id,owner_id,$1) IS NOT NULL AND id=ANY($2) ORDER BY array_position($2,id)")).bind(actor.id()).bind(&ids).fetch_all(&mut *tx).await?;
    if details.len() != rows.len() {
        return Err(CONFLICT);
    }
    let mut items = Vec::new();
    for (row, note) in rows.into_iter().zip(details) {
        let mut item = note.json();
        if let Some(id) = row.matched {
            item["matched_segment_id"] = id.into()
        }
        items.push(item)
    }
    collab::decorate(&mut tx, actor.id(), &mut items).await?;
    tx.commit().await?;
    Ok(
        json!({"items":items,"total":total,"page":page,"per_page":per_page,"total_pages":(total+per_page-1)/per_page}),
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn bounded_civil_days_and_literal_transcript() {
        let mut q = Lookup {
            date_from: "2026-03-08".into(),
            date_until: "2026-03-09".into(),
            time_field: "recorded".into(),
            day_part: "afternoon".into(),
            transcript_contains: "会议".into(),
            ..Default::default()
        };
        let (_, _, start, end) = q.local_times().unwrap();
        assert_eq!((start.hour(), end.hour()), (12, 18));
        assert!(q.validate().is_ok());
        q.transcript_contains = "会议%".into();
        assert!(q.validate().is_err());
        q.date_until = "2026-03-10".into();
        assert!(q.local_times().is_err());
        q.day_part.clear();
        q.date_until = "2026-04-10".into();
        assert!(q.local_times().is_err());
    }
}
