//! All totals come from saved entries. A model receives at most 31 bins
//! and 32 short meal samples, regardless of the number of years selected.
use super::*;
use chrono::Duration;
use std::collections::BTreeSet;

fn sum(rows: &[Value], field: &str) -> i64 {
    rows.iter().filter_map(|row| row[field].as_i64()).sum()
}

fn totals(start: NaiveDate, end: NaiveDate, meals: &[Value], sleep: &[Value]) -> Value {
    let count = |key: &str| {
        meals
            .iter()
            .filter(|v| v[key].as_i64().is_some_and(|n| n > 0))
            .count()
    };
    let recorded: BTreeSet<_> = meals
        .iter()
        .chain(sleep)
        .filter_map(|v| v["day"].as_str())
        .collect();
    let mut quality = (0., 0);
    for score in sleep.iter().filter_map(|r| r["quality"].as_f64()) {
        quality.0 += score;
        quality.1 += 1;
    }
    let mean = (quality.1 > 0).then(|| (quality.0 * 100. / f64::from(quality.1)).round() / 100.);
    let mut result = agent::totals(meals);
    result["date_from"] = json!(start);
    result["date_until"] = json!(end);
    result["days"] = json!((end - start).num_days() + 1);
    result["recorded_days"] = json!(recorded.len());
    result["meal_days"] = json!(count("meal_count"));
    result["water_days"] = json!(count("water_count"));
    result["sleep_days"] = json!(sleep.len());
    result["sleep_minutes"] = json!(sum(sleep, "duration_minutes"));
    result["nap_minutes"] = json!(sum(sleep, "nap_minutes"));
    result["night_minutes"] = json!(sum(sleep, "night_minutes"));
    result["sleep_count"] = json!(sum(sleep, "count"));
    result["quality"] = json!(mean);
    result
}

// Daily SQL rows arrive sorted, with no synthetic zeros for unlogged days.
fn section(rows: &[Value], start: NaiveDate, end: NaiveDate) -> &[Value] {
    let first = start.to_string();
    let last = end.to_string();
    &rows[rows.partition_point(|v| v["day"].as_str().unwrap_or("") < first.as_str())
        ..rows.partition_point(|v| v["day"].as_str().unwrap_or("") <= last.as_str())]
}

fn combine(range: &Range, meals: &[Value], sleep: &[Value]) -> Value {
    let (start, end) = (range.date_from, range.date_until);
    let len = (end - start).num_days() + 1;
    let summarize = |a, b| totals(a, b, section(meals, a, b), section(sleep, a, b));
    let current = summarize(start, end);
    let previous = summarize(start - Duration::days(len), start - Duration::days(1));
    let step = (len + 30) / 31;
    let mut points = Vec::new();
    let mut cursor = start;
    while cursor <= end {
        let until = end.min(cursor + Duration::days(step - 1));
        points.push(summarize(cursor, until));
        cursor = until + Duration::days(1);
    }
    json!({"current":current,"previous":previous,"points":points,"include_sleep":range.include_sleep})
}

pub(super) struct Snapshot {
    pub(super) facts: Value,
    pub(super) samples: Vec<Value>,
    pub(super) digest: String,
    pub(super) prefs: settings::Preferences,
}

pub(super) async fn snapshot(
    tx: &mut PgConnection,
    app: &Application,
    actor: &Actor,
    range: &Range,
) -> Result<Snapshot> {
    use sha2::{Digest, Sha256};
    let tz = entries::zone(tx, app, actor).await?;
    let today = Utc::now().with_timezone(&tz).date_naive();
    range.validate(today)?;
    let owner = actor.id();
    let (from, until) = (range.date_from, range.date_until);
    let previous = from - Duration::days((until - from).num_days() + 1);
    let meals = views::daily(tx, owner, previous, until).await?;
    let rest = if range.include_sleep {
        sleep::daily(tx, owner, previous, until).await?
    } else {
        Vec::new()
    };
    let prefs = settings::preferences(tx, owner).await?;
    // Sample evenly across the selected period. No photos, comments, other
    // people's data, or sleep descriptions are included in this projection.
    let samples=sqlx::query_scalar::<_,Value>(
        "SELECT DISTINCT ON (bin) jsonb_build_object('day',local_day,'kind',kind,'text',left(description,160))
         FROM (SELECT local_day,kind,description,logged_at,id,ntile(32) OVER (ORDER BY local_day,logged_at,id) bin
               FROM astering_wellness_entries
               WHERE owner_id=$1 AND local_day BETWEEN $2 AND $3 AND kind<>'water' AND description<>'') AS examples
         ORDER BY bin,local_day,logged_at,id")
        .bind(owner).bind(from).bind(until).fetch_all(tx).await?;
    let mut facts = combine(range, &meals, &rest);
    facts["sample_count"] = json!(samples.len());
    facts["water_goal"] = json!(prefs.water_goal);
    let digest = format!(
        "{:x}",
        Sha256::digest(json!([owner, prefs.revision, facts, samples]).to_string())
    );
    Ok(Snapshot {
        facts,
        samples,
        digest,
        prefs,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    fn date(s: &str) -> NaiveDate {
        s.parse().unwrap()
    }
    #[test]
    fn coverage_does_not_double_count_sleep_and_food_or_fill_gaps() {
        let range = Range {
            date_from: date("2024-02-28"),
            date_until: date("2024-03-01"),
            include_sleep: true,
        };
        let meals = [
            json!({"day":"2024-02-27","meal_count":4}),
            json!({"day":"2024-02-29","meal_count":1,"water_count":2,"water_ml":400}),
        ];
        let rest = [
            json!({"day":"2024-02-29","duration_minutes":480,"quality":4.0}),
            json!({"day":"2024-03-01","duration_minutes":30}),
        ];
        let out = combine(&range, &meals, &rest);
        assert_eq!(out["current"]["days"], 3);
        assert_eq!(out["previous"]["meal_count"], 4);
        assert_eq!(out["current"]["meal_count"], 1);
        assert_eq!(out["current"]["sleep_minutes"], 510);
        assert_eq!(out["current"]["recorded_days"], 2);
        assert_eq!(out["current"]["quality"], 4.);
        assert_eq!(out["current"]["water_days"], 1);
        assert!(out["current"]["kcal_low"].is_null());
        assert_eq!(out["points"][0]["recorded_days"], 0);
        let long = Range {
            date_from: date("2016-01-01"),
            date_until: date("2025-12-31"),
            include_sleep: false,
        };
        let output = combine(&long, &meals, &[]);
        let points = output["points"].as_array().unwrap();
        assert!(points.len() <= 31);
        assert_eq!(sum(points, "meal_count"), 5);
        assert_eq!(sum(points, "days"), 3653);
    }
}
