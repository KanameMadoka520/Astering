use super::*;
use crate::object::NamedJson;

#[derive(Default, Serialize, Deserialize, PartialEq, sqlx::FromRow)]
#[serde(default = "Fields::defaults")]
pub(super) struct Fields {
    title: String,
    motto: String,
    introduction: String,
    theme: String,
    team_id: i64,
    background_file_id: i64,
    background_focus_x: i32,
    background_focus_y: i32,
    background_scrim: String,
    revision: i64,
}

impl Fields {
    fn defaults() -> Self {
        Self {
            theme: "aurora".into(),
            background_focus_x: 50,
            background_focus_y: 50,
            background_scrim: "medium".into(),
            ..Default::default()
        }
    }
    async fn normalize(&mut self) -> Result<()> {
        self.title = self.title.trim().to_owned();
        self.motto = self.motto.trim().to_owned();
        if self.title.is_empty()
            || self.title.chars().count() > 80
            || self.motto.chars().count() > 600
            || !theme(&self.theme)
            || self.team_id < 0
            || self.revision < 0
            || self.title.contains('\0')
            || self.motto.contains('\0')
        {
            return Err(invalid("Invalid space name, introduction or theme."));
        }
        if self.background_file_id < 0
            || !(0..=100).contains(&self.background_focus_x)
            || !(0..=100).contains(&self.background_focus_y)
            || !matches!(self.background_scrim.as_str(), "soft" | "medium" | "strong")
        {
            return Err(invalid("Invalid background settings."));
        }
        self.introduction = content::sanitize(std::mem::take(&mut self.introduction), false)
            .await?
            .html;
        Ok(())
    }
    fn images(&self) -> Vec<i64> {
        if self.background_file_id > 0 {
            vec![self.background_file_id]
        } else {
            Vec::new()
        }
    }
}

#[derive(sqlx::FromRow)]
struct Space {
    id: i64,
    owner_id: i64,
    created: NaiveDateTime,
    updated: NaiveDateTime,
    max_permission: i32,
    entry_count: i64,
    pinned_count: i64,
    #[sqlx(flatten)]
    fields: Fields,
}

impl Space {
    fn json(self) -> Result<Value> {
        let mut row = serde_json::to_value(self.fields).map_err(|_| Problem::invalid())?;
        row["owner_id"] = self.owner_id.into();
        row["id"] = self.id.into();
        row["created"] = stamp(Some(self.created)).into();
        row["updated"] = stamp(Some(self.updated)).into();
        row["max_permission"] = self.max_permission.into();
        row["entry_count"] = self.entry_count.into();
        row["pinned_count"] = self.pinned_count.into();
        Ok(row)
    }
}

const SPACE: &str = "SELECT s.id,s.owner_id,s.created,s.updated,s.team_id,s.title,s.theme,
        COALESCE(s.motto,'') motto,COALESCE(s.introduction,'') introduction,s.background_file_id,
        s.background_focus_x,s.background_focus_y,s.background_scrim,s.revision";
const COUNTS: &str = ",
        (SELECT COUNT(*) FROM compass_entries e WHERE e.space_id=s.id AND state<>'trashed'
            AND astering_compass_entry_visible(e.id,e.created_by_id,$1)) entry_count,
        (SELECT COUNT(*) FROM compass_entries e WHERE e.space_id=s.id AND state='active' AND pinned
            AND astering_compass_entry_visible(e.id,e.created_by_id,$1)) pinned_count";
const VISIBLE: &str = "FROM compass_spaces s LEFT JOIN teams t ON t.id=s.team_id
        LEFT JOIN team_members m ON m.team_id=t.id AND m.user_id=$1
        WHERE ((s.team_id=0 AND s.owner_id=$1) OR m.user_id=$1)
        AND ($2::text='' OR position(lower($2) IN lower(s.title))>0)";

async fn load(db: &mut PgConnection, uid: i64, sid: i64, role: i32) -> Result<Space> {
    sqlx::query_as(const_str::concat!(
        SPACE,
        COUNTS,
        ",$3::int AS max_permission FROM compass_spaces s WHERE id=$2"
    ))
    .bind(uid)
    .bind(sid)
    .bind(role)
    .fetch_optional(db)
    .await?
    .ok_or(ABSENT)
}

pub(super) async fn list(
    State(app): State<Application>,
    actor: AccountActor,
    RawQuery(q): RawQuery,
    headers: HeaderMap,
) -> Result<Response> {
    conditional(
        &headers,
        list_payload(State(app), actor, RawQuery(q)).await?,
    )
}
pub(super) async fn list_payload(
    State(app): State<Application>,
    actor: AccountActor,
    RawQuery(q): RawQuery,
) -> Result<Json<Value>> {
    let page = Page::parse(q.as_deref(), app.0.page_max)?;
    let search = page.get("q");
    if search.contains('\0') {
        return Err(Problem::invalid());
    }
    let mut tx = snapshot(&app, &actor).await?;
    let total = sqlx::query_scalar(const_str::concat!("SELECT count(*) ", VISIBLE))
        .bind(actor.id())
        .bind(search)
        .fetch_one(&mut *tx)
        .await?;
    let rows = sqlx::query_as::<_, Space>(const_str::concat!(
        SPACE,
        COUNTS,
        ",CASE WHEN s.team_id=0 OR m.admin THEN 2 ELSE 1 END max_permission
        ",
        VISIBLE,
        " ORDER BY s.updated DESC,s.id DESC LIMIT $3 OFFSET $4"
    ))
    .bind(actor.id())
    .bind(search)
    .bind(page.size)
    .bind(page.offset)
    .fetch_all(&mut *tx)
    .await?;
    tx.commit().await?;
    let items = rows.into_iter().map(Space::json).collect::<Result<_>>()?;
    Ok(page.response(&app, "PaginatedCompassSpaceBody", items, total))
}

async fn get(app: &Application, actor: &AccountActor, sid: i64) -> Result<Space> {
    let mut tx = snapshot(app, actor).await?;
    let role = access(&mut tx, actor.id(), sid, false).await?;
    let row = load(&mut tx, actor.id(), sid, role).await?;
    tx.commit().await?;
    Ok(row)
}

pub(super) async fn read(
    State(app): State<Application>,
    actor: AccountActor,
    Path(sid): Path<i64>,
    headers: HeaderMap,
) -> Result<Response> {
    conditional(&headers, read_payload(State(app), actor, Path(sid)).await?)
}
pub(super) async fn read_payload(
    State(app): State<Application>,
    actor: AccountActor,
    Path(sid): Path<i64>,
) -> Result<Json<Value>> {
    Ok(Json(get(&app, &actor, sid).await?.json()?))
}

pub(super) async fn create(
    State(app): State<Application>,
    actor: AccountActor,
    NamedJson(raw): NamedJson<Value>,
) -> Result<(StatusCode, Json<Value>)> {
    let mut f: Fields = Form::Space.decode(raw)?;
    f.normalize().await?;
    let images = f.images();
    let media = Prepared::load(&app, &actor, 0, None, &images).await?;
    let mut tx = actor.begin(&app).await?;
    // Bots may contribute to their own teams and retain access to .81
    // legacy spaces. Avoid creating a new private silo with no SID owner.
    if f.team_id == 0
        && matches!(actor, AccountActor::Key(_))
        && sqlx::query_scalar::<_, bool>("SELECT COALESCE(bot_owner_id,0)>0 FROM users WHERE id=$1")
            .bind(actor.id())
            .fetch_one(&mut *tx)
            .await?
    {
        return Err(Problem::denied());
    }
    if f.team_id > 0 && team(&mut tx, actor.id(), f.team_id, true).await? < 2 {
        return Err(Problem::denied());
    }
    let sid=sqlx::query_scalar("INSERT INTO compass_spaces(owner_id,team_id,title,motto,introduction,theme,
            background_file_id,background_focus_x,background_focus_y,background_scrim,revision,created,updated)
            VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,1,$11,$11) RETURNING id")
        .bind(actor.id()).bind(f.team_id).bind(f.title).bind(f.motto).bind(f.introduction).bind(f.theme)
        .bind(f.background_file_id).bind(f.background_focus_x).bind(f.background_focus_y)
        .bind(f.background_scrim).bind(now()).fetch_one(&mut *tx).await?;
    media.ensure(&mut tx, &actor, sid, None, &images).await?;
    let result = load(&mut tx, actor.id(), sid, 2).await?.json()?;
    actor.revalidate(&mut tx).await?;
    tx.commit().await?;
    Ok((StatusCode::CREATED, Json(result)))
}

pub(super) async fn replace(
    State(app): State<Application>,
    actor: AccountActor,
    Path(sid): Path<i64>,
    NamedJson(fields): NamedJson<Value>,
) -> Result<Json<Value>> {
    save(
        &app,
        &actor,
        sid,
        Edit::Replace(Form::Space.decode(fields)?),
    )
    .await
}

pub(super) async fn patch(
    State(app): State<Application>,
    actor: AccountActor,
    Path(sid): Path<i64>,
    crate::partial::Document(fields): crate::partial::Document,
) -> Result<Json<Value>> {
    save(&app, &actor, sid, Edit::Patch(fields)).await
}

pub(super) async fn patch_from_agent(
    app: &Application,
    actor: &AccountActor,
    sid: i64,
    fields: Value,
) -> Result<Json<Value>> {
    save(app, actor, sid, Edit::ToolPatch(fields)).await
}

enum Edit {
    Replace(Fields),
    Patch(Value),
    ToolPatch(Value),
}
async fn save(
    app: &Application,
    actor: &AccountActor,
    sid: i64,
    payload: Edit,
) -> Result<Json<Value>> {
    let old = get(app, actor, sid).await?;
    if old.max_permission < 2 {
        return Err(Problem::denied());
    }
    let (team_id, revision) = (old.fields.team_id, old.fields.revision);
    let mut f = match payload {
        Edit::Replace(fields) => fields,
        Edit::Patch(patch) => Form::Space.patch(old.json()?, patch, true)?,
        Edit::ToolPatch(patch) => Form::Space.patch(old.json()?, patch, false)?,
    };
    f.team_id = team_id;
    if f.revision != revision {
        return Err(STALE);
    }
    f.normalize().await?;
    let images = f.images();
    let media = Prepared::load(app, actor, sid, None, &images).await?;
    let mut tx = actor.begin(app).await?;
    let role = access(&mut tx, actor.id(), sid, true).await?;
    if role < 2 {
        return Err(Problem::denied());
    }
    let current = load(&mut tx, actor.id(), sid, role).await?;
    if current.fields.revision != f.revision {
        return Err(STALE);
    }
    if f == current.fields {
        actor.revalidate(&mut tx).await?;
        tx.commit().await?;
        return Ok(Json(current.json()?));
    }
    media.ensure(&mut tx, actor, sid, None, &images).await?;
    sqlx::query("UPDATE compass_spaces SET title=$2,motto=$3,introduction=$4,theme=$5,background_file_id=$6,
        background_focus_x=$7,background_focus_y=$8,background_scrim=$9,revision=revision+1,updated=$10
        WHERE id=$1 AND revision=$11 RETURNING id")
        .bind(sid).bind(f.title).bind(f.motto).bind(f.introduction).bind(f.theme)
        .bind(f.background_file_id).bind(f.background_focus_x).bind(f.background_focus_y).bind(f.background_scrim)
        .bind(now()).bind(f.revision).fetch_optional(&mut *tx).await?.ok_or(STALE)?;
    gc(&mut tx, sid).await?;
    let result = load(&mut tx, actor.id(), sid, role).await?.json()?;
    actor.revalidate(&mut tx).await?;
    tx.commit().await?;
    Ok(Json(result))
}
