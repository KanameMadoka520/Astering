use super::*;
use axum::extract::Query;
use chrono::Datelike;
use serde::Deserialize;

#[derive(Deserialize)]
pub(super) struct Params {
    year: i32,
    #[serde(default, deserialize_with = "super::optional_filter")]
    timezone: Option<String>,
    #[serde(default, deserialize_with = "super::optional_filter")]
    project: Option<i64>,
    #[serde(default, deserialize_with = "super::optional_filter")]
    kind: Option<String>,
    day: Option<String>,
    #[serde(default, deserialize_with = "unknown_filter")]
    unknown: bool,
    q: Option<String>,
    #[serde(default, deserialize_with = "super::optional_filter")]
    page: Option<i64>,
}

fn unknown_filter<'de, D>(d: D) -> std::result::Result<bool, D::Error>
where
    D: serde::Deserializer<'de>,
{
    match Value::deserialize(d)? {
        Value::Bool(v) => Some(v),
        Value::String(s) => super::flag(&s),
        Value::Null => Some(false),
        _ => None,
    }
    .ok_or_else(|| serde::de::Error::custom("invalid unknown filter"))
}

pub(super) fn invalid_date() -> Problem {
    Problem::Request(
        axum::http::StatusCode::UNPROCESSABLE_ENTITY,
        2002,
        "Invalid project date or timezone.",
    )
}

#[test]
fn history_preserves_typed_filters() {
    let query = serde_json::from_value::<Params>(
        json!({"year":2020, "project":21, "page":2, "unknown":true}),
    )
    .unwrap();
    assert!(query.unknown);
    assert_eq!((query.project, query.page), (Some(21), Some(2)));
}

// Restrict every aggregate to the same ACL snapshot. The database already
// carries IANA rules, so DST and civil day boundaries need no fixed offset.
const HISTORY: &str = r#"
WITH scope AS MATERIALIZED (
 SELECT id,title,created,is_archived,is_completed FROM projects WHERE id=ANY($1)
 AND ($2=0 OR id=$2) AND ($3='' OR position(lower($3) in lower(title))>0)
), events AS MATERIALIZED (
 SELECT e.id,e.project_id,e.kind,e.occurred_at,
 ((e.occurred_at AT TIME ZONE 'UTC') AT TIME ZONE $4)::date AS day
 FROM project_lifecycle_events e JOIN scope p ON p.id=e.project_id
 WHERE ($5='all' OR e.kind=$5 OR ($5='milestones' AND e.kind IN ('completed','archived')))
), yr AS (
 SELECT * FROM events WHERE day>=make_date($6,1,1) AND day<make_date($6+1,1,1)
), subset AS (
 SELECT * FROM yr WHERE NOT $7 AND ($8::date IS NULL OR day=$8)
 UNION ALL SELECT * FROM events WHERE $7 AND (occurred_at IS NULL OR occurred_at<'1970-01-01')
), page AS (
 SELECT s.id, s.project_id,s.kind, s.occurred_at, p.title,p.created,p.is_completed,p.is_archived
 FROM subset s JOIN scope p ON p.id=s.project_id ORDER BY s.occurred_at DESC,s.id DESC LIMIT 24 OFFSET $9
)
SELECT jsonb_build_object(
 'scope',(SELECT jsonb_build_object('projects',count(*),'completed',count(*) FILTER(WHERE is_completed),
        'archived',count(*) FILTER(WHERE is_archived)) FROM scope),
 'days',coalesce((SELECT jsonb_object_agg(to_char(day,'YYYY-MM-DD'),n) FROM (SELECT day,count(*) n FROM yr GROUP BY day) d),'{}'),
 'years',coalesce((SELECT jsonb_agg(y ORDER BY y DESC) FROM
    (SELECT DISTINCT extract(year FROM day)::int y FROM events WHERE day>='1970-01-01') ys),'[]'),
 'unknown',(SELECT count(*) FROM events WHERE day IS NULL OR day<'1970-01-01'),
 'milestones',(SELECT count(*) FROM yr),'projects',(SELECT count(DISTINCT project_id) FROM yr),
 'active_days',(SELECT count(DISTINCT day) FROM yr),
 'total',(SELECT count(*) FROM subset),
 'items',coalesce((SELECT jsonb_agg(to_jsonb(p) ORDER BY occurred_at DESC,id DESC) FROM page p),'[]')
)"#;

pub(super) async fn read(
    State(app): State<Application>,
    actor: AccountActor,
    query: std::result::Result<Query<Params>, axum::extract::rejection::QueryRejection>,
) -> Result<Json<Value>> {
    let Query(input) = query.map_err(|_| Problem::invalid())?;
    let page = input.page.unwrap_or(1);
    let year = input.year;
    let project = input.project.unwrap_or(0);
    let search = input.q.unwrap_or_default();
    let kind = input.kind.as_deref().unwrap_or("milestones");
    let tz = input.timezone.as_deref().unwrap_or("UTC");
    let unknown = input.unknown;
    if !(1970..=9998).contains(&year)
        || !(1..=10000000).contains(&page)
        || project < 0
        || search.chars().count() > 250
        || !matches!(
            kind,
            "all" | "milestones" | "completed" | "archived" | "reopened" | "unarchived"
        )
    {
        return Err(Problem::invalid());
    }
    let day = input
        .day
        .filter(|s| !s.is_empty())
        .map(|s| {
            timeline::civil(&s)
                .filter(|d| d.year() == year && !unknown)
                .ok_or_else(invalid_date)
        })
        .transpose()?;
    let (mut tx, scope) = app.snapshot(&actor).await?;
    if tz != "UTC"
        && !sqlx::query_scalar::<_, bool>(
            "SELECT exists(SELECT 1 FROM pg_timezone_names WHERE name=$1)",
        )
        .bind(tz)
        .fetch_one(&mut *tx)
        .await?
    {
        return Err(invalid_date());
    }
    let mut result: Value = sqlx::query_scalar(HISTORY)
        .bind(scope.ids())
        .bind(project)
        .bind(search)
        .bind(tz)
        .bind(kind)
        .bind(year)
        .bind(unknown)
        .bind(day)
        .bind((page - 1) * 24)
        .fetch_one(&mut *tx)
        .await?;
    tx.commit().await?;
    result["page"] = page.into();
    result["total_pages"] = ((result["total"].as_i64().unwrap_or(0) + 23) / 24).into();
    for row in result["items"]
        .as_array_mut()
        .ok_or_else(Problem::invalid)?
    {
        for k in ["created", "occurred_at"] {
            row[k] = stamp(serde_json::from_value(row[k].clone()).map_err(|_| Problem::invalid())?)
                .into();
        }
    }
    Ok(app.envelope("ProjectHistory", result))
}
