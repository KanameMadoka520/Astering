//! Metadata-only projections for the library and revision list. Aggregate topic
//! counters in PostgreSQL so large articles and snapshots never leave storage.
use super::*;
use sqlx::Row;

pub(super) async fn list(
    State(app): State<Application>,
    actor: AccountActor,
    Path(sid): Path<i64>,
    RawQuery(q): RawQuery,
    headers: HeaderMap,
) -> Result<Response> {
    conditional(
        &headers,
        list_payload(State(app), actor, Path(sid), RawQuery(q)).await?,
    )
}
pub(super) async fn list_payload(
    State(app): State<Application>,
    actor: AccountActor,
    Path(sid): Path<i64>,
    RawQuery(q): RawQuery,
) -> Result<Json<Value>> {
    let page = Page::parse(q.as_deref(), app.0.page_max)?;
    let state = match page.get("state") {
        "" => "active",
        s @ ("active" | "archived" | "trashed" | "all") => s,
        _ => return Err(Problem::invalid()),
    };
    let order = match page.get("sort") {
        "" | "updated" => "updated DESC,id DESC",
        "created" => "created DESC,id DESC",
        "title" => "title ASC,id ASC",
        _ => return Err(Problem::invalid()),
    };
    let pins = if state == "trashed" {
        ""
    } else {
        "pinned DESC,"
    };
    let pinned = match page.get("pinned") {
        "" => None,
        "true" => Some(true),
        "false" => Some(false),
        _ => return Err(Problem::invalid()),
    };
    let kind = page.get("kind");
    let category = page.get("category");
    let tag = page.get("tag");
    let search = page.get("q");
    if !kind.is_empty() && !entries::kind(kind)
        || category.chars().count() > 80
        || tag.chars().count() > 40
        || [category, tag, search]
            .into_iter()
            .any(|s| s.contains('\0'))
    {
        return Err(Problem::invalid());
    }
    let mut tx = snapshot(&app, &actor).await?;
    let role = access(&mut tx, actor.id(), sid, false).await?;
    const FILTER:&str="FROM compass_entries
        WHERE space_id=$1 AND (state=$2 OR ($2='all' AND state<>'trashed'))
        AND ($3::text='' OR kind=$3) AND ($4::text='' OR category=$4)
        AND ($5::text='' OR position(lower(chr(10)||$5||chr(10)) IN lower(tags_search))>0)
        AND ($6::boolean IS NULL OR pinned=$6)
        AND ($7::text='' OR position(lower($7) IN lower(title))>0 OR position(lower($7) IN lower(subtitle))>0
        OR position(lower($7) IN lower(quote))>0 OR position(lower($7) IN lower(category))>0
        OR position(lower($7) IN lower(content))>0)
        AND astering_compass_entry_visible(id,created_by_id,$8)";
    let total = sqlx::query_scalar(const_str::concat!("SELECT count(*) ", FILTER))
        .bind(sid)
        .bind(state)
        .bind(kind)
        .bind(category)
        .bind(tag)
        .bind(pinned)
        .bind(search)
        .bind(actor.id())
        .fetch_one(&mut *tx)
        .await?;
    let rows = sqlx::QueryBuilder::<sqlx::Postgres>::new(const_str::concat!(
        "SELECT ",
        entries::META,
        ",''::text AS content ",
        FILTER,
        " ORDER BY "
    ))
    .push(pins)
    .push(order)
    .push(" LIMIT $9 OFFSET $10")
    .build_query_as::<entries::Entry>()
    .bind(sid)
    .bind(state)
    .bind(kind)
    .bind(category)
    .bind(tag)
    .bind(pinned)
    .bind(search)
    .bind(actor.id())
    .bind(page.size)
    .bind(page.offset)
    .fetch_all(&mut *tx)
    .await?;
    tx.commit().await?;
    let items = rows
        .into_iter()
        .map(|r| r.json(&actor, role))
        .collect::<Result<_>>()?;
    Ok(page.response(&app, "PaginatedCompassEntryBody", items, total))
}

pub(super) async fn history(
    State(app): State<Application>,
    actor: AccountActor,
    Path(id): Path<i64>,
    RawQuery(q): RawQuery,
    headers: HeaderMap,
) -> Result<Response> {
    conditional(
        &headers,
        history_payload(State(app), actor, Path(id), RawQuery(q)).await?,
    )
}
pub(super) async fn history_payload(
    State(app): State<Application>,
    actor: AccountActor,
    Path(id): Path<i64>,
    RawQuery(q): RawQuery,
) -> Result<Json<Value>> {
    let page = Page::parse(q.as_deref(), app.0.page_max)?;
    let mut tx = snapshot(&app, &actor).await?;
    let sid = parent(&mut tx, id).await?;
    access(&mut tx, actor.id(), sid, false).await?;
    audience::visible(&mut tx, actor.id(), sid, id, false).await?;
    let total = sqlx::query_scalar("SELECT COUNT(*) FROM compass_revisions WHERE entry_id=$1")
        .bind(id)
        .fetch_one(&mut *tx)
        .await?;
    let rows = sqlx::query(
        "SELECT id,entry_id,revision,title,kind,state,updated_by_id,created,content_bytes
        FROM compass_revisions WHERE entry_id=$1 ORDER BY revision DESC LIMIT $2 OFFSET $3",
    )
    .bind(id)
    .bind(page.size)
    .bind(page.offset)
    .fetch_all(&mut *tx)
    .await?;
    tx.commit().await?;
    let items=rows.into_iter().map(|r|Ok(json!({
        "id":r.try_get::<i64,_>("id")?,"entry_id":id,"revision":r.try_get::<i64,_>("revision")?,
        "title":r.try_get::<String,_>("title")?,"kind":r.try_get::<String,_>("kind")?,"state":r.try_get::<String,_>("state")?,
        "updated_by_id":r.try_get::<i64,_>("updated_by_id")?,"created":stamp(r.try_get("created")?),
        "content_bytes":r.try_get::<i64,_>("content_bytes")?
    }))).collect::<Result<_>>()?;
    Ok(page.response(&app, "PaginatedCompassRevision", items, total))
}

pub(super) async fn topics(
    State(app): State<Application>,
    actor: AccountActor,
    Path(sid): Path<i64>,
    headers: HeaderMap,
) -> Result<Response> {
    conditional(
        &headers,
        topics_payload(State(app), actor, Path(sid)).await?,
    )
}
pub(super) async fn topics_payload(
    State(app): State<Application>,
    actor: AccountActor,
    Path(sid): Path<i64>,
) -> Result<Json<Value>> {
    let mut tx = snapshot(&app, &actor).await?;
    access(&mut tx, actor.id(), sid, false).await?;
    let tuples:Vec<(bool,String,i64)>=sqlx::query_as(
        "WITH visible AS (SELECT category,tags FROM compass_entries WHERE space_id=$1 AND state<>'trashed'
            AND astering_compass_entry_visible(id,created_by_id,$2)),
         grouped AS (SELECT false AS is_tag,category AS name,COUNT(*) AS total FROM visible WHERE category<>'' GROUP BY category
            UNION ALL SELECT true,tag,COUNT(*) FROM visible,
                json_array_elements_text(CASE WHEN json_typeof(tags)='array' THEN tags ELSE '[]'::json END) AS tag GROUP BY tag)
         SELECT is_tag,name,total FROM grouped ORDER BY name COLLATE \"C\"")
        .bind(sid).bind(actor.id()).fetch_all(&mut *tx).await?;
    tx.commit().await?;
    let (mut categories, mut tags) = (Vec::new(), Vec::new());
    for (tag, name, count) in tuples {
        let bucket = if tag { &mut tags } else { &mut categories };
        bucket.push(json!({"name":name,"count":count}));
    }
    Ok(app.envelope("CompassTopics", json!({"items":categories,"tags":tags})))
}
