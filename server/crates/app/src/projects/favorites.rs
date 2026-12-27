//! The read-only Favorites virtual project owns no rows or placements.
//! Authorize the real projects on every load, including after a revocation.
use super::*;

pub(crate) fn views() -> Vec<Value> {
    [("List","list"),("Gantt","gantt"),("Table","table")].into_iter()
        .enumerate().map(|(i,(title,kind))| {
            let filter = if i==0 {json!({"filter":"done = false","filter_include_nulls":false,
                "s":"","sort_by":null,"order_by":null})} else {Value::Null};
            json!({"id":-(i as i64)-1,"project_id":-1,"title":title,"position":(i+1)*100,
                "view_kind":kind,"filter":filter,"bucket_configuration_mode":"none","bucket_configuration":null,
                "default_bucket_id":0,"done_bucket_id":0,"created":stamp(None),"updated":stamp(None)})
        }).collect()
}

pub(crate) fn view(id: ViewId) -> Result<Value> {
    views()
        .into_iter()
        .find(|row| row["id"] == id.0)
        .ok_or_else(Problem::no_view)
}

pub(super) async fn project(
    db: &mut PgConnection,
    actor: &dyn Subject,
    show_empty: bool,
    rights: bool,
) -> Result<Option<Value>> {
    let owner = actor.human().ok_or_else(Problem::denied)?;
    let Some(row) = sqlx::query(
        "SELECT username,coalesce(name,'') AS name,created,updated FROM users
        WHERE id=$1 AND ($2 OR EXISTS (SELECT FROM favorites WHERE user_id=$1 AND kind=1))",
    )
    .bind(owner.id())
    .bind(show_empty)
    .fetch_optional(db)
    .await?
    else {
        return Ok(None);
    };
    // Like .81, this is in-memory metadata stable during a process lifetime.
    static CREATED: std::sync::LazyLock<String> =
        std::sync::LazyLock::new(|| stamp(Some(chrono::Utc::now().naive_utc())));
    Ok(Some(
        json!({"id":-1,"title":"Favorites","description":"This project has all tasks marked as favorites.",
        "is_favorite":true,"position":-1,"parent_project_id":0,"is_archived":false,"is_completed":false,
        "identifier":"","hex_color":"","completed_at":stamp(None),"background_information":null,
        "background_blur_hash":"","created":*CREATED,"updated":*CREATED,
        "owner":{"id":owner.id(),"username":row.try_get::<String,_>("username")?,
        "name":row.try_get::<String,_>("name")?,"created":stamp(row.try_get("created")?),"updated":stamp(row.try_get("updated")?)},
        "views":views(),"max_permission":rights.then_some(0)}),
    ))
}
