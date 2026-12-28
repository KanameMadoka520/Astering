//! The built-in, read-only Favorites views own no rows or placements.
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

/// Some .81 databases have a manually seeded Kanban projection under -1.
/// That project number is shared by *every* user. There is no view owner or
/// project ACL to inherit. Serve an existing placement only to the human who
/// created every column, in the same read snapshot as the tasks. Ambiguous
/// rows (including empty or mixed-owner views) remain completely private.
pub(crate) async fn stored_board_owner(
    db: &mut PgConnection,
    actor: &dyn Subject,
    v: ViewId,
) -> Result<i64> {
    let uid = actor.human().ok_or_else(Problem::denied)?.id();
    if v.0 <= 0 {
        return Err(Problem::denied());
    }
    let owned: bool = sqlx::query_scalar(
        "SELECT EXISTS (
            SELECT 1 FROM project_views pv JOIN buckets b ON b.project_view_id = pv.id
            WHERE pv.id = $1 AND pv.project_id = -1 AND pv.view_kind = 3
                AND pv.bucket_configuration_mode = 1
            GROUP BY pv.id HAVING bool_and(b.created_by_id IS NOT DISTINCT FROM $2)
        )",
    )
    .bind(v)
    .bind(uid)
    .fetch_one(db)
    .await?;
    owned.then_some(uid).ok_or_else(Problem::denied)
}

pub(crate) fn restrict(q: &mut sqlx::QueryBuilder<'static, sqlx::Postgres>, uid: i64) {
    q.push(
        " AND EXISTS (SELECT FROM favorites f WHERE f.entity_id=t.id AND f.kind=1 AND f.user_id=",
    )
    .push_bind(uid)
    .push(")");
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
