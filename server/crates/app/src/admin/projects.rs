use super::*;
use crate::collaboration;
use crate::object::NamedJson;

const MISSING: Problem =
    Problem::Request(StatusCode::NOT_FOUND, 3001, "This project does not exist.");
const OWNER: Problem = Problem::Request(
    StatusCode::BAD_REQUEST,
    0,
    "The new owner must be an active user who is not scheduled for deletion.",
);

// Dynamic SQL is confined to these constant enum mappings. Relative order
// is stable when sorting by non-unique titles or a shared owner name.
fn order(page: &Page) -> Result<String> {
    let list = |key: &str| page.params.get(key).map(Vec::as_slice).unwrap_or_default();
    let fields = list("sort_by");
    let dirs = list("order_by");
    if fields.len() > 16 || dirs.len() > fields.len() {
        return Err(Problem::invalid());
    }
    let mut parts = Vec::new();
    for (pos, name) in fields.iter().enumerate() {
        let column = match name.as_str() {
            "title" => "p.title",
            "owner" => "u.username",
            "id" => "p.id",
            "created" => "p.created",
            "updated" => "p.updated",
            _ => return Err(Problem::invalid()),
        };
        let direction = match dirs.get(pos).map(String::as_str) {
            None | Some("asc") => "ASC",
            Some("desc") => "DESC",
            _ => return Err(Problem::invalid()),
        };
        parts.push(format!("{column} {direction}"));
    }
    parts.push("p.id DESC".into());
    Ok(parts.join(","))
}

pub(super) async fn list(
    Panel(actor): Panel,
    State(app): State<Application>,
    RawQuery(q): RawQuery,
) -> Result<Json<Value>> {
    let page = page(q.as_deref(), &app)?;
    let owner = match page.get("owner_id") {
        "" => 0,
        raw => raw
            .parse::<i64>()
            .ok()
            .filter(|v| *v >= 0)
            .ok_or_else(Problem::invalid)?,
    };
    let exclude = match page.get("exclude_default_projects") {
        "" | "false" | "0" => false,
        "true" | "1" => true,
        _ => return Err(Problem::invalid()),
    };
    let search = page.get("q");
    let ids = search
        .split(',')
        .filter_map(|s| s.parse::<i64>().ok())
        .collect::<Vec<_>>();
    let sort = order(&page)?;
    let mut op = actor.begin(&[]).await?;
    const FILTER: &str = include_str!("where.sql");
    let total: i64 = sqlx::query_scalar(const_str::concat!("SELECT count(*) ", FILTER))
        .bind(owner)
        .bind(exclude)
        .bind(&ids)
        .bind(search)
        .fetch_one(op.connection())
        .await?;
    let mut items: Vec<Value> = sqlx::QueryBuilder::<sqlx::Postgres>::new(const_str::concat!(
        include_str!("projects.sql"),
        " ",
        FILTER,
        " ORDER BY "
    ))
    .push(sort)
    .push(" LIMIT $5 OFFSET $6")
    .build_query_scalar()
    .bind(owner)
    .bind(exclude)
    .bind(&ids)
    .bind(search)
    .bind(page.size)
    .bind(page.offset)
    .fetch_all(op.connection())
    .await?;
    let protected = crate::operators::protected();
    for row in &mut items {
        row["owner_protected"] = json!(
            row["owner"]["id"]
                .as_i64()
                .is_some_and(|id| protected.contains(&id))
        );
    }
    op.finish(None).await?;
    Ok(page.response(&app, "PaginatedProject", items, total))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Owner {
    owner_id: i64,
    expected_owner_id: Option<i64>,
    #[serde(rename = "$schema")]
    _schema: Option<String>,
}

pub(super) async fn transfer(
    Panel(actor): Panel,
    State(app): State<Application>,
    Path(id): Path<i64>,
    NamedJson(input): NamedJson<Owner>,
) -> Result<Json<Value>> {
    if id <= 0 {
        return Err(MISSING);
    }
    let next = input.owner_id;
    if next <= 0 {
        return Err(Problem::invalid());
    }
    // Lock both account rows in the same order as administrative changes.
    // Recheck the observed owner under project locks before transferring.
    let observed: i64 = sqlx::query_scalar("SELECT owner_id FROM projects WHERE id=$1")
        .bind(id)
        .fetch_optional(&app.0.pool)
        .await?
        .ok_or(MISSING)?;
    if crate::operators::protected().contains(&observed) {
        return Err(Problem::denied());
    }
    if input
        .expected_owner_id
        .is_some_and(|expected| expected != observed)
    {
        return Err(Problem::conflict());
    }
    let mut op = actor.begin(&[observed, next]).await?;
    let db = op.connection();
    let valid: bool = sqlx::query_scalar(
        "SELECT EXISTS(SELECT FROM users WHERE id=$1 AND status=0 AND COALESCE(bot_owner_id,0)=0
         AND NULLIF(deletion_scheduled_at,TIMESTAMP '0001-01-01') IS NULL)",
    )
    .bind(next)
    .fetch_one(&mut *db)
    .await?;
    if !valid {
        return Err(OWNER);
    }
    collaboration::lock_scope(db, &[id]).await?;
    let previous: i64 = sqlx::query_scalar("SELECT owner_id FROM projects WHERE id=$1")
        .bind(id)
        .fetch_one(&mut *db)
        .await?;
    if previous != observed {
        return Err(Problem::conflict());
    }
    if previous != next {
        let inbox: bool = sqlx::query_scalar(
            "SELECT EXISTS(SELECT FROM users WHERE id=$1 AND default_project_id=$2)",
        )
        .bind(previous)
        .bind(id)
        .fetch_one(&mut *db)
        .await?;
        if inbox {
            return Err(Problem::conflict());
        }
        sqlx::query("UPDATE projects SET owner_id=$2,updated=clock_timestamp() AT TIME ZONE 'UTC' WHERE id=$1")
            .bind(id).bind(next).execute(&mut *db).await?;
        collaboration::cleanup(db, &[previous], &[id]).await?;
    }
    let item: Value = sqlx::query_scalar(concat!(
        include_str!("projects.sql"),
        " FROM projects p JOIN users u ON u.id=p.owner_id WHERE p.id=$1"
    ))
    .bind(id)
    .fetch_one(db)
    .await?;
    op.finish(Some(Event::Owner {
        project: id,
        previous,
        next,
    }))
    .await?;
    Ok(app.envelope("Project", item))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn stable_project_order_and_strict_enum() {
        let sort = |q| order(&Page::parse(Some(q), 50).unwrap());
        assert_eq!(sort("").unwrap(), "p.id DESC");
        assert_eq!(
            sort("sort_by=owner&order_by=desc&sort_by=title").unwrap(),
            "u.username DESC,p.title ASC,p.id DESC"
        );
        for bad in [
            "sort_by=secret",
            "order_by=desc",
            "sort_by=id&order_by=down",
            "sort_by=id+DESC",
        ] {
            assert!(sort(bad).is_err());
        }
    }
}
