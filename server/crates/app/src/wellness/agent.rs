//! Only the authenticated person's journal is available to the assistant.
//! Shared feeds, comments and photo bytes never enter the tool result.
use super::*;
use astering_conversations::{ChatImage, Plan, ToolError};
use chrono_tz::Tz;
use uuid::Uuid;

mod write;
pub(crate) use write::{execute, normalize, prepare};

type ToolResult<T> = std::result::Result<T, ToolError>;

pub(crate) fn reads(name: &str) -> bool {
    matches!(name, "list_wellness_entries" | "get_wellness_summary")
}

pub(crate) fn writes(name: &str) -> bool {
    matches!(
        name,
        "log_wellness" | "update_wellness_entry" | "delete_wellness_entry"
    )
}

// Keep the operation key even when the owner later deletes an entry.
// Claim and edit commit together so a failed edit never blocks a retry.
pub(super) async fn claim(db: &mut PgConnection, owner: i64, op: Uuid) -> ToolResult<()> {
    if op.is_nil() {
        return Err(ToolError::Conflict);
    }
    if !receipts::record(db, owner, &op.to_string())
        .await
        .map_err(|_| ToolError::Unavailable)?
    {
        return Err(ToolError::AlreadyVerified);
    }
    Ok(())
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Selection {
    pub(super) id: Option<i64>,
    date_from: Option<String>,
    date_until: Option<String>,
    page: Option<u32>,
    per_page: Option<u32>,
}

fn day(value: &str) -> Result<NaiveDate> {
    let date = NaiveDate::parse_from_str(value, "%Y-%m-%d").map_err(|_| Problem::invalid())?;
    if value.len() != 10 || date.to_string() != value {
        return Err(Problem::invalid());
    }
    Ok(date)
}

impl Selection {
    pub(super) fn parse(args: &Value, summary: bool) -> Result<(Self, u32, u32, i64)> {
        let query: Selection =
            serde_json::from_value(args.clone()).map_err(|_| Problem::invalid())?;
        let page = query.page.unwrap_or(1);
        let per_page = query.per_page.unwrap_or(10);
        if args
            .as_object()
            .is_none_or(|fields| fields.values().any(Value::is_null))
            || page == 0
            || !(1..=20).contains(&per_page)
            || query.id.is_some_and(|id| {
                id <= 0
                    || summary
                    || page != 1
                    || query.date_from.is_some()
                    || query.date_until.is_some()
            })
        {
            return Err(Problem::invalid());
        }
        let offset = i64::from(page - 1) * i64::from(per_page);
        Ok((query, page, per_page, offset))
    }

    pub(super) fn range(&self, today: NaiveDate) -> Result<(NaiveDate, NaiveDate)> {
        let start = self.date_from.as_deref().map(day).transpose()?;
        let end = self.date_until.as_deref().map(day).transpose()?;
        let first = start.or(end).unwrap_or(today);
        let last = end.unwrap_or(first);
        if !(0..=399).contains(&(last - first).num_days()) {
            return Err(Problem::invalid());
        }
        Ok((first, last))
    }
}

pub(super) fn preview(item: &mut Value) {
    if let Some(text) = item["description"].as_str()
        && text.chars().nth(200).is_some()
    {
        item["description"] = text.chars().take(200).collect::<String>().into();
        item["description_truncated"] = true.into();
    }
}

pub(super) fn totals(days: &[Value]) -> Value {
    let mut result = json!({});
    for key in [
        "water_ml",
        "water_count",
        "meal_count",
        "breakfast",
        "lunch",
        "dinner",
        "snack",
        "kcal_count",
        "kcal_low",
        "kcal_high",
    ] {
        let mut values = days.iter().filter_map(|row| row[key].as_i64()).peekable();
        result[key] = if matches!(key, "kcal_low" | "kcal_high") && values.peek().is_none() {
            Value::Null
        } else {
            json!(values.sum::<i64>())
        };
    }
    result
}

#[derive(sqlx::FromRow)]
struct Entry {
    id: i64,
    revision: i64,
    kind: String,
    description: String,
    water_ml: i32,
    kcal: Option<i32>,
    logged_at: DateTime<Utc>,
    local_day: NaiveDate,
    photo_count: i64,
}

const FIELDS: &str = "e.id,e.revision,e.kind,e.description,e.water_ml,e.kcal,
    e.logged_at,e.local_day,
    (SELECT COUNT(*) FROM astering_wellness_photos WHERE entry_id=e.id) AS photo_count";

fn local(time: DateTime<Utc>, tz: Tz) -> String {
    time.with_timezone(&tz).format("%Y-%m-%dT%H:%M").to_string()
}

impl Entry {
    fn item(&self, tz: Tz) -> Value {
        let mut item = json!({"id":self.id,"revision":self.revision,"kind":self.kind,
            "description":self.description,"water_ml":self.water_ml,"kcal":self.kcal,
            "local_time":local(self.logged_at,tz),"local_day":self.local_day,
            "has_photo":self.photo_count>0});
        if self.photo_count > 1 {
            item["photo_count"] = self.photo_count.into();
        }
        item
    }
}

pub(crate) async fn inspect(
    app: &Application,
    actor: &Actor,
    name: &str,
    args: &Value,
) -> Result<Value> {
    if !reads(name) {
        return Err(Problem::denied());
    }
    let summary = name == "get_wellness_summary";
    let (query, page, per_page, offset) = Selection::parse(args, summary)?;
    let mut tx = begin(app, actor).await?;
    let tz = entries::zone(&mut tx, app, actor).await?;
    let today = Utc::now().with_timezone(&tz).date_naive();
    let (start, end) = query.range(today)?;
    let mut result = json!({"timezone":tz.name(),"page":page,"per_page":per_page});
    if query.id.is_none() {
        result["date_from"] = json!(start);
        result["date_until"] = json!(end);
    }
    if summary {
        let days = views::daily(&mut tx, actor.id(), start, end).await?;
        result["totals"] = totals(&days);
        result["has_more"] = json!(offset + i64::from(per_page) < days.len() as i64);
        result["days"] = Value::Array(
            days.into_iter()
                .skip(offset as usize)
                .take(per_page as usize)
                .collect(),
        );
    } else {
        #[derive(sqlx::FromRow)]
        struct Hit {
            #[sqlx(flatten)]
            entry: Entry,
            kcal_low: Option<i32>,
            kcal_high: Option<i32>,
        }
        let mut rows = sqlx::query_as::<_, Hit>(const_str::concat!(
            "SELECT ",
            FIELDS,
            ", COALESCE(e.kcal,a.kcal_low) AS kcal_low,
             COALESCE(e.kcal,a.kcal_high) AS kcal_high FROM astering_wellness_entries e ",
            views::ESTIMATE,
            " WHERE e.owner_id=$1 AND (($2::bigint IS NULL AND e.local_day BETWEEN $3 AND $4)
                OR e.id=$2) ORDER BY e.logged_at DESC,e.id DESC LIMIT $5 OFFSET $6"
        ))
        .bind(actor.id())
        .bind(query.id)
        .bind(start)
        .bind(end)
        .bind(i64::from(per_page) + 1)
        .bind(offset)
        .fetch_all(&mut *tx)
        .await?;
        if query.id.is_some() && rows.is_empty() {
            return Err(MISSING);
        }
        result["has_more"] = json!(rows.len() > per_page as usize);
        rows.truncate(per_page as usize);
        result["items"] = Value::Array(
            rows.into_iter()
                .map(|row| {
                    let mut item = row.entry.item(tz);
                    if query.id.is_none() {
                        preview(&mut item);
                    }
                    item["kcal_low"] = json!(row.kcal_low);
                    item["kcal_high"] = json!(row.kcal_high);
                    item
                })
                .collect(),
        );
    }
    tx.commit().await?;
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn bounded_dates_and_missing_estimates() {
        let today = day("2026-03-01").unwrap();
        let range = |args: Value| {
            serde_json::from_value::<Selection>(args)
                .unwrap()
                .range(today)
        };
        assert_eq!(range(json!({})).unwrap(), (today, today));
        let yesterday = day("2026-02-28").unwrap();
        assert_eq!(
            range(json!({"date_until":"2026-02-28"})).unwrap(),
            (yesterday, yesterday)
        );
        assert!(range(json!({"date_from":"2026-02-29"})).is_err());
        assert!(range(json!({"date_from":"2024-01-01","date_until":"2026-01-01"})).is_err());
        assert!(range(json!({"date_from":"2026-03-01","date_until":"2026-02-28"})).is_err());
        assert!(serde_json::from_value::<Selection>(json!({"owner_id":123})).is_err());
        assert!(totals(&[])["kcal_low"].is_null());
        let combined = totals(&[
            json!({"water_ml":100,"kcal_low":null}),
            json!({"water_ml":200,"kcal_low":0}),
        ]);
        assert_eq!(combined["water_ml"], 300);
        assert_eq!(combined["kcal_low"], 0);
    }
}
