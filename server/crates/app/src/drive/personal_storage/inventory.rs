use super::*;

// A Drive record takes precedence over the original creator. In particular a
// transferred item is not counted twice and its old owner sees no file name.
const MINE:&str="WITH mine AS (
    SELECT f.id,f.name,COALESCE(f.mime,'') mime,f.size,f.created,
      (d.file_id IS NOT NULL) AS in_drive,COALESCE(d.revision,0) revision,
      COALESCE(d.pinned,false) pinned,COALESCE(d.purging,false) purging,
      COALESCE(d.trashed_at>TIMESTAMP '1971-01-01',false) trash,
      CASE WHEN f.mime LIKE 'image/%' THEN 0
           WHEN f.mime LIKE 'video/%' THEN 1
           WHEN f.mime LIKE 'audio/%' THEN 2
           WHEN f.mime LIKE ANY (ARRAY['text/%','application/pdf%','application/vnd%','application/msword%','application/rtf%']) THEN 3
           ELSE 4 END AS kind
    FROM files f LEFT JOIN drive_files d ON d.file_id=f.id
    WHERE (d.owner_id=$1 OR (d.file_id IS NULL AND f.created_by_id=$1))
)";
const FILTER: &str = ", candidates AS (
    SELECT * FROM mine WHERE ($2::int IS NULL OR kind=$2)
      AND ($3::boolean IS NULL OR trash=$3)
      AND ($4='' OR position(lower($4) IN lower(name))>0)
)";
const TYPES: [&str; 6] = ["images", "video", "audio", "documents", "other", "trash"];
const MAX: usize = 100_000;

#[derive(sqlx::FromRow)]
pub(super) struct Item {
    #[sqlx(flatten)]
    pub file: File,
    pub in_drive: bool,
    pub revision: i64,
    pub trash: bool,
    pub purging: bool,
    pinned: bool,
}

impl Item {
    fn json(&self, m: disk::Sizes) -> Value {
        let f = &self.file;
        json!({"kind":"file","id":f.id.to_string(),"file_id":f.id,"name":f.name,"mime":f.mime,"size":f.size,
               "preview_bytes":m.previews,"storage_complete":m.complete&&m.original==Some(f.size),
               "created":stamp(f.created),"revision":self.revision.to_string(),"trash":self.trash,"pinned":self.pinned,"in_drive":self.in_drive,
               "usage_count":-1,"usages_complete":false,"can_trash":self.in_drive&&!self.trash&&!self.purging,"can_purge":self.in_drive&&self.trash,
               "url":if self.in_drive{"/drive"}else{""}})
    }
}

pub(super) async fn current(conn: &mut PgConnection, uid: i64, id: i64) -> Result<Item> {
    sqlx::query_as(const_str::concat!(MINE, " SELECT * FROM mine WHERE id=$2"))
        .bind(uid)
        .bind(id)
        .fetch_optional(conn)
        .await?
        .ok_or(MISSING)
}

#[derive(Default, Deserialize)]
#[serde(default)]
pub(super) struct Filters {
    #[serde(deserialize_with = "astering_partial::query::optional")]
    page: Option<i64>,
    #[serde(deserialize_with = "astering_partial::query::optional")]
    per_page: Option<i64>,
    #[serde(deserialize_with = "astering_partial::query::optional")]
    category: Option<String>,
    #[serde(deserialize_with = "astering_partial::query::optional")]
    scope: Option<String>,
    q: String,
    #[serde(deserialize_with = "astering_partial::query::optional")]
    sort_by: Option<String>,
    #[serde(deserialize_with = "astering_partial::query::optional")]
    order_by: Option<String>,
}

pub(super) async fn list(
    State(app): State<Application>,
    actor: Actor,
    query: std::result::Result<Query<Filters>, axum::extract::rejection::QueryRejection>,
) -> Result<Json<Value>> {
    let Query(q) = query.map_err(|_| Problem::invalid())?;
    let (page, requested) = (q.page.unwrap_or(1), q.per_page.unwrap_or(25));
    if !(1..=1_000_000).contains(&page)
        || !(1..=100).contains(&requested)
        || q.q.chars().count() > 255
        || q.q.contains('\0')
    {
        return Err(Problem::invalid());
    }
    let per_page = requested.min(app.0.page_max as i64).max(1);
    let offset = (page - 1) * per_page;
    let category = q.category.as_deref().unwrap_or("all");
    let kind = match category {
        "all" | "previews" => None,
        name => Some(
            TYPES[..5]
                .iter()
                .position(|v| *v == name)
                .ok_or_else(Problem::invalid)? as i32,
        ),
    };
    let trash = match q.scope.as_deref().unwrap_or("all") {
        "all" => None,
        "active" => Some(false),
        "trash" => Some(true),
        _ => return Err(Problem::invalid()),
    };
    let order = match q.order_by.as_deref().unwrap_or("desc") {
        "asc" => "ASC",
        "desc" => "DESC",
        _ => return Err(Problem::invalid()),
    };
    let sort = match q.sort_by.as_deref().unwrap_or("bytes") {
        "bytes" => "size",
        "created" => "created",
        "name" => "name",
        "preview_bytes" => "preview_bytes",
        _ => return Err(Problem::invalid()),
    };
    let mut complete = true;
    // Materialize only IDs and sizes for a cache search. Both filtering and
    // ordering are global, before paging. No DB connection is held during I/O.
    let mut ranked = None;
    let extra = if sort == "preview_bytes" || category == "previews" {
        let mut ids = sqlx::query_scalar::<_, i64>(const_str::concat!(
            MINE,
            FILTER,
            " SELECT id FROM candidates ORDER BY id LIMIT 100001"
        ))
        .bind(actor.id())
        .bind(kind)
        .bind(trash)
        .bind(&q.q)
        .fetch_all(&app.0.pool)
        .await?;
        if ids.len() > MAX {
            complete = false;
            ids.truncate(MAX);
        }
        let scan = disk::scan(&app.0.drive, ids.clone(), None).await?;
        complete &= scan.total.complete;
        let (keys, values): (Vec<_>, Vec<_>) = ids
            .into_iter()
            .filter_map(|id| {
                let bytes = scan.sizes.get(&id).map_or(0, |m| m.previews);
                (category != "previews" || bytes > 0).then_some((id, bytes))
            })
            .unzip();
        if app.0.drive.remote.is_some() {
            ranked = Some(scan);
        }
        Some((keys, values))
    } else {
        None
    };
    let mut tx = app.0.auth.begin_authorized(&actor.0).await?;
    let selected = if extra.is_some() {
        "SELECT * FROM candidates JOIN unnest($7::bigint[],$8::bigint[]) AS previews(id,preview_bytes) USING(id)"
    } else {
        "SELECT * FROM candidates"
    };
    // The sort key and direction are selected from the closed sets above.
    let mut sql = sqlx::QueryBuilder::<sqlx::Postgres>::new(const_str::concat!(
        MINE,
        FILTER,
        ", selected AS ("
    ));
    let mut query = sql
        .push(selected)
        .push(") SELECT ARRAY(SELECT id FROM selected ORDER BY ")
        .push(sort)
        .push(' ')
        .push(order)
        .push(",id DESC LIMIT $5 OFFSET $6),count(*) FROM selected")
        .build_query_as::<(Vec<i64>, i64)>()
        .bind(actor.id())
        .bind(kind)
        .bind(trash)
        .bind(&q.q)
        .bind(per_page)
        .bind(offset);
    if let Some((ids, bytes)) = extra {
        query = query.bind(ids).bind(bytes);
    }
    let (ids, total) = query.fetch_one(&mut *tx).await?;
    let rows = sqlx::query_as::<_, Item>(const_str::concat!(
        MINE,
        " SELECT * FROM mine WHERE id=ANY($2) ORDER BY array_position($2,id)"
    ))
    .bind(actor.id())
    .bind(&ids)
    .fetch_all(&mut *tx)
    .await?;
    tx.commit().await?;
    complete &= rows.len() == ids.len();
    let measured = disk::measure(
        &app.0.drive,
        rows.iter().map(|r| r.file.id).collect(),
        ranked.as_ref(),
    )
    .await?;
    let items = rows
        .iter()
        .zip(measured)
        .map(|(r, m)| r.json(m))
        .collect::<Vec<_>>();
    checked(
        &app,
        &actor,
        "StorageFilePage",
        json!({"page":page,"per_page":per_page,"total_pages":(total+per_page-1)/per_page,
        "items":items,"total":total,"complete":complete}),
    )
    .await
}

fn checked_sum(ns: &[i64]) -> Result<i64> {
    ns.iter().try_fold(0i64, |sum, n| {
        sum.checked_add(*n).filter(|_| *n >= 0).ok_or(UNAVAILABLE)
    })
}

#[derive(Serialize)]
struct Category {
    id: &'static str,
    count: i64,
    bytes: i64,
    cleanable: bool,
}
impl Category {
    fn new(id: &'static str, count: i64, bytes: i64, cleanable: bool) -> Self {
        Self {
            id,
            count,
            bytes,
            cleanable,
        }
    }
}

pub(super) async fn summary(State(app): State<Application>, actor: Actor) -> Result<Json<Value>> {
    let at = Utc::now();
    let (notes,title,body,transcript,organized):(i64,i64,i64,i64,i64)=sqlx::query_as(
        "SELECT count(*),coalesce(sum(title_bytes),0)::bigint,coalesce(sum(content_bytes),0)::bigint,
           coalesce(sum(transcript_bytes),0)::bigint,
           (SELECT coalesce(sum(storage_bytes),0)::bigint FROM aster_note_organizations WHERE owner_id=$1)
           FROM aster_notes WHERE owner_id=$1"
    ).bind(actor.id()).fetch_one(&app.0.pool).await?;
    let mut rows=sqlx::query_as::<_,(i64,i64,bool,i32)>(const_str::concat!(
        MINE, " SELECT id,size,in_drive,CASE WHEN trash THEN 5 ELSE kind END FROM mine ORDER BY id LIMIT 100001")).bind(actor.id()).fetch_all(&app.0.pool).await?;
    let mut complete = rows.len() <= MAX;
    rows.truncate(MAX);
    let mut categories: Vec<_> = TYPES
        .into_iter()
        .map(|id| Category::new(id, 0, 0, true))
        .collect();
    let (mut original, mut drive) = (0, 0);
    let mut ids = Vec::with_capacity(rows.len());
    for (id, size, owned, kind) in rows {
        ids.push(id);
        drive += i64::from(owned);
        original = checked_sum(&[original, size])?;
        let c = &mut categories[kind as usize];
        c.bytes += size;
        c.count += 1;
    }
    let files = ids.len();
    let (trash_count, trash_bytes) = (categories[5].count, categories[5].bytes);
    let disk = disk::scan(&app.0.drive, ids, Some(actor.id())).await?;
    let ai = disk.ai.ok_or(UNAVAILABLE)?;
    complete &= ai.complete && disk.total.complete;
    categories.extend([
        Category::new("previews", disk.total.count, disk.total.previews, true),
        Category::new(
            "conversations",
            ai.ai_conversations,
            ai.ai_conversation_bytes,
            true,
        ),
        Category::new(
            "legacy_attachments",
            ai.ai_attachments,
            ai.ai_attachment_bytes,
            false,
        ),
        Category::new("automations", 1, ai.ai_automation_bytes, false),
        Category::new("settings", 1, ai.ai_settings_bytes, false),
    ]);
    let total = checked_sum(&[
        original,
        disk.total.previews,
        ai.ai_conversation_bytes,
        ai.ai_attachment_bytes,
        ai.ai_automation_bytes,
        ai.ai_settings_bytes,
    ])?;
    checked(&app,&actor,"StorageSummary",json!({
        "as_of":at,"complete":complete,"total_bytes":total,"original_file_bytes":original,
        "preview_bytes":disk.total.previews,"conversation_bytes":ai.ai_conversation_bytes,
        "independent_attachment_bytes":ai.ai_attachment_bytes,"settings_bytes":ai.ai_settings_bytes,"automation_bytes":ai.ai_automation_bytes,
        "file_count":files,"drive_file_count":drive,"trash_bytes":trash_bytes,"trash_count":trash_count,
        "note_count":notes,"note_content_bytes":body,"note_transcript_bytes":transcript,"note_organization_bytes":organized,
        "note_text_bytes":checked_sum(&[title,body,transcript,organized])?,"conversation_count":ai.ai_conversations,"categories":categories,
        "definitions":["unique_originals_and_independent_ciphertext","new_chat_attachments_are_drive_originals","trash_retains_original_bytes",
            "previews_are_regenerable_and_may_return","database_backups_and_server_files_excluded",
            "note_text_bytes_are_separate_logical_utf8_not_file_total_or_reclaimable_disk","shared_resource_ownership_is_not_content_access"]
    })).await
}
