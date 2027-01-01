//! List-only decoration. Resolve origin labels under *current* grants for at
//! most one page. No titles (or copies of another person's file) are stored.
use super::*;

pub(super) fn file_type(value: &str) -> Result<String> {
    match value {
        "" | "image" | "audio" | "video" | "document" | "archive" | "other" => Ok(value.into()),
        _ => Err(Problem::invalid()),
    }
}

pub(super) fn origin(value: &str) -> Result<String> {
    match value {
        "" | "unknown" | "drive" | "temporary" | "task" | "project" | "avatar" | "chat"
        | "compass" | "import" | "copy" | "wellness" => Ok(value.into()),
        _ => Err(Problem::invalid()),
    }
}

#[derive(sqlx::FromRow)]
struct Listed {
    #[sqlx(flatten)]
    entry: Personal,
    file_type: String,
    in_use: bool,
    origin_title: Option<String>,
    origin_url: Option<String>,
}

impl Listed {
    fn json(self) -> Value {
        let mut row = self.entry.json();
        row["file_type"] = json!(self.file_type);
        row["in_use"] = json!(self.in_use);
        if let (Some(title), Some(url)) = (self.origin_title, self.origin_url) {
            if self.entry.origin_kind == "wellness" {
                row["current_areas"] = json!(["wellness"]);
            }
            row["origin_title"] = json!(title);
            row["origin_url"] = json!(url);
        }
        row
    }
}

pub(super) async fn page(
    db: &mut PgConnection,
    actor: &AccountActor,
    keys: Vec<i64>,
) -> Result<Vec<Value>> {
    if keys.is_empty() {
        return Ok(vec![]);
    }
    const PAGE: &str = const_str::concat!(
        "WITH selected AS (",
        FILES,
        " AND d.file_id=ANY($2)),
         rights AS (SELECT project_id FROM (",
        astering_project_core::GRANTS,
        ") AS g(project_id,level)
                  WHERE $3 AND level BETWEEN 0 AND 2),
         origins AS (
             SELECT s.id,t.title,'/tasks/'||t.id AS url FROM selected s
             JOIN tasks t ON s.origin_kind='task' AND t.id=s.origin_target AND t.deleted_at IS NULL
             JOIN rights r ON t.project_id=r.project_id
             UNION ALL
             SELECT s.id,p.title,'/projects/'||p.id FROM selected s
             JOIN projects p ON s.origin_kind='project' AND p.id=s.origin_target
             JOIN rights r ON p.id=r.project_id
             UNION ALL
             SELECT s.id,",
        references::MEAL_LINK,
        "
             FROM selected s JOIN astering_wellness_photos wp
               ON $3 AND s.origin_kind='wellness' AND wp.file_id=s.id
             JOIN astering_wellness_entries we ON we.id=wp.entry_id AND we.owner_id=$1)
         SELECT s.*,astering_drive_kind(s.mime,s.name) AS file_type,
                EXISTS(SELECT FROM (",
        references::HOLDERS,
        ") h WHERE h.file_id=s.id) AS in_use,
                o.title AS origin_title, o.url AS origin_url
         FROM selected s LEFT JOIN origins o USING(id) ORDER BY s.pinned DESC,s.id DESC"
    );
    let rows = sqlx::query_as::<_, Listed>(PAGE)
        .bind(actor.id())
        .bind(keys)
        .bind(matches!(actor, AccountActor::Human(_)))
        .fetch_all(&mut *db)
        .await?;
    // Older releases did not record the origin. Do not invent it from a
    // current link (an attachment may have been added years after upload).
    let legacy = rows
        .iter()
        .filter(|row| {
            row.in_use
                && row.entry.origin_kind == "unknown"
                && matches!(actor, AccountActor::Human(_))
        })
        .map(|row| row.entry.file.id)
        .collect();
    let mut hints = references::current_areas(db, actor.id(), legacy).await?;
    Ok(rows
        .into_iter()
        .map(|row| {
            let areas = hints.remove(&row.entry.file.id);
            let mut item = row.json();
            if let Some(areas) = areas {
                item["current_areas"] = json!(areas);
            }
            item
        })
        .collect())
}
