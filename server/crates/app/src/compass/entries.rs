use super::audience::Audience;
use super::*;
use crate::object::NamedJson;
use sqlx::types::Json as DbJson;

#[derive(Default, Serialize, Deserialize, PartialEq, sqlx::FromRow)]
#[serde(default = "Fields::defaults")]
pub(super) struct Fields {
    kind: String,
    title: String,
    subtitle: String,
    #[serde(skip_serializing_if = "String::is_empty")]
    content: String,
    quote: String,
    category: String,
    #[sqlx(json)]
    tags: Vec<String>,
    theme: String,
    pinned: bool,
    state: String,
    revision: i64,
    audience: Option<DbJson<Audience>>,
}

pub(super) fn kind(value: &str) -> bool {
    matches!(value, "principle" | "vision" | "action" | "memory" | "note")
}

impl Fields {
    fn defaults() -> Self {
        Self {
            kind: "note".into(),
            theme: "inherit".into(),
            state: "active".into(),
            ..Default::default()
        }
    }

    async fn normalize(&mut self) -> Result<(Vec<i64>, String)> {
        if let Some(audience) = &mut self.audience {
            audience.0.normalize()?;
        }
        self.title = self.title.trim().into();
        self.category = self.category.trim().into();
        if self.title.is_empty()
            || self.title.chars().count() > 200
            || self.subtitle.chars().count() > 600
            || self.quote.chars().count() > 1000
            || self.category.chars().count() > 80
            || self.tags.len() > 24
            || [&self.title, &self.subtitle, &self.quote, &self.category]
                .into_iter()
                .any(|s| s.contains('\0'))
        {
            return Err(invalid("Entry text or tags exceed their supported size."));
        }
        if !kind(&self.kind)
            || self.theme != "inherit" && !theme(&self.theme)
            || !matches!(self.state.as_str(), "active" | "archived" | "trashed")
        {
            return Err(invalid("Unknown entry kind, theme or state."));
        }
        let mut tags = Vec::new();
        for tag in &self.tags {
            let tag = tag.trim();
            if tag.is_empty() {
                continue;
            }
            if tag.chars().count() > 40 || tag.contains(['\n', '\r', '\0']) {
                return Err(invalid(
                    "Tags must be single-line text of at most 40 characters.",
                ));
            }
            if !tags.iter().any(|t| t == tag) {
                tags.push(tag.to_string())
            }
        }
        self.tags = tags;
        let clean = content::sanitize(std::mem::take(&mut self.content), true).await?;
        self.content = clean.html;
        if self.state == "trashed" {
            self.pinned = false
        }
        Ok((clean.ids, clean.excerpt))
    }

    fn writing_changed(&self, before: &Self) -> bool {
        self.title != before.title
            || self.kind != before.kind
            || self.subtitle != before.subtitle
            || self.content != before.content
            || self.quote != before.quote
            || self.category != before.category
            || self.tags != before.tags
            || self.theme != before.theme
    }
}

pub(super) const META: &str = const_str::concat!(
    "id,space_id,kind,title,COALESCE(subtitle,'') subtitle,
    COALESCE(quote,'') AS quote,COALESCE(category,'') category,
    COALESCE(NULLIF(tags::text,'null'),'[]')::json tags,theme,pinned,state,revision,
    created,updated,created_by_id,updated_by_id,COALESCE(excerpt,'') excerpt,image_count,content_bytes,
    (SELECT a.audience FROM astering_compass_audiences a WHERE a.entry_id=compass_entries.id) AS audience,
    EXISTS(SELECT FROM compass_spaces s WHERE s.id=compass_entries.space_id AND s.team_id>0) AS team_space,",
    credit::CREATED_BY,
    ",",
    credit::ENTRY_EDITOR,
    ",",
    credit::ENTRY_CHANGE
);

#[derive(sqlx::FromRow)]
pub(super) struct Entry {
    id: i64,
    space_id: i64,
    created: NaiveDateTime,
    updated: NaiveDateTime,
    created_by_id: i64,
    updated_by_id: i64,
    created_by: Option<Value>,
    updated_by: Option<Value>,
    created_source: Option<String>,
    change: Option<DbJson<credit::Change>>,
    excerpt: String,
    image_count: i32,
    content_bytes: i64,
    team_space: bool,
    #[sqlx(flatten)]
    fields: Fields,
}

impl Entry {
    fn can_manage_audience(&self, actor: &AccountActor, role: i32) -> bool {
        self.team_space
            && matches!(actor, AccountActor::Human(_))
            && (role >= 2 || self.created_by_id == actor.id())
    }

    fn visibility_json(&self, row: &mut Value, actor: &AccountActor, role: i32) -> Result<()> {
        let can_manage = self.can_manage_audience(actor, role);
        row["restricted"] = self.fields.audience.is_some().into();
        row["can_manage_audience"] = can_manage.into();
        let data = row.as_object_mut().ok_or_else(Problem::invalid)?;
        if can_manage {
            data.insert("audience".into(), json!(&self.fields.audience));
        } else {
            data.remove("audience");
        }
        Ok(())
    }

    pub(super) fn json(&self, actor: &AccountActor, role: i32) -> Result<Value> {
        let mut data = self.raw_json(role)?;
        self.project_creator(&mut data);
        if let Some(editor) = &self.updated_by {
            data["updated_by"] = editor.clone();
        }
        if let Some(change) = &self.change {
            change.0.project(&mut data)?;
        }
        self.visibility_json(&mut data, actor, role)?;
        Ok(data)
    }

    fn project_creator(&self, data: &mut Value) {
        data["created_by_id"] = self.created_by_id.into();
        data["created"] = stamp(Some(self.created)).into();
        if let Some(creator) = &self.created_by {
            data["created_by"] = creator.clone();
        }
        if let Some(source) = &self.created_source {
            data["created_source"] = source.clone().into();
        }
    }

    fn raw_json(&self, role: i32) -> Result<Value> {
        let mut data = serde_json::to_value(&self.fields).map_err(|_| Problem::invalid())?;
        data["id"] = self.id.into();
        data["space_id"] = self.space_id.into();
        data["created"] = stamp(Some(self.created)).into();
        data["updated"] = stamp(Some(self.updated)).into();
        data["created_by_id"] = self.created_by_id.into();
        data["updated_by_id"] = self.updated_by_id.into();
        data["excerpt"] = self.excerpt.clone().into();
        data["image_count"] = self.image_count.into();
        data["content_bytes"] = self.content_bytes.into();
        data["max_permission"] = role.into();
        Ok(data)
    }
}

async fn load(db: &mut PgConnection, sid: i64, id: i64, body: bool) -> Result<Entry> {
    sqlx::query_as(const_str::concat!(
        "SELECT ",
        META,
        ",CASE WHEN $3 THEN COALESCE(content,'') ELSE '' END AS content
            FROM compass_entries WHERE id=$1 AND space_id=$2"
    ))
    .bind(id)
    .bind(sid)
    .bind(body)
    .fetch_optional(db)
    .await?
    .ok_or(ABSENT)
}

#[derive(sqlx::FromRow)]
pub(super) struct Revision {
    id: i64,
    entry_id: i64,
    revision: i64,
    title: String,
    kind: String,
    state: String,
    updated_by_id: i64,
    updated_by: Option<Value>,
    created: NaiveDateTime,
    content_bytes: i64,
    #[sqlx(flatten)]
    change: credit::Change,
}

impl Revision {
    pub(super) fn summary(&self) -> Result<Value> {
        let mut data = json!({
            "id":self.id,"entry_id":self.entry_id,"revision":self.revision,
            "title":self.title,"kind":self.kind,"state":self.state,
            "created":stamp(Some(self.created)),"content_bytes":self.content_bytes
        });
        self.project_editor(&mut data)?;
        Ok(data)
    }

    fn project_editor(&self, data: &mut Value) -> Result<()> {
        data["updated_by_id"] = self.updated_by_id.into();
        if let Some(editor) = &self.updated_by {
            data["updated_by"] = editor.clone();
        }
        self.change.project(data)
    }
}

pub(super) const REVISION_META: &str = const_str::concat!(
    "r.id,r.entry_id,r.revision,r.title,r.kind,r.state,r.updated_by_id,r.created,r.content_bytes,
    r.source,r.restored_from_revision,",
    credit::REVISION_ACTIONS,
    " AS actions,",
    credit::REVISION_EDITOR
);
pub(super) const REVISION_FROM: &str =
    " FROM compass_revisions r JOIN compass_entries ON compass_entries.id=r.entry_id";

#[derive(sqlx::FromRow)]
struct SavedRevision {
    snapshot: String,
    #[sqlx(flatten)]
    details: Revision,
}

async fn revision(db: &mut PgConnection, entry: &Entry, version: i64) -> Result<Value> {
    let id = entry.id;
    let saved: SavedRevision = sqlx::query_as(const_str::concat!(
        "SELECT r.snapshot,",
        REVISION_META,
        REVISION_FROM,
        " WHERE r.entry_id=$1 AND r.revision=$2"
    ))
    .bind(id)
    .bind(version)
    .fetch_optional(db)
    .await?
    .ok_or(ABSENT)?;
    let mut row: Value = serde_json::from_str(&saved.snapshot).map_err(|_| ABSENT)?;
    if row["space_id"] != entry.space_id || row["id"] != id || row["revision"] != version {
        return Err(ABSENT);
    }
    let data = row.as_object_mut().ok_or(ABSENT)?;
    for field in [
        "created_by",
        "created_source",
        "updated_by",
        "actions",
        "source",
        "restored_from_revision",
    ] {
        data.remove(field);
    }
    // Attribute the event from the revision row, where the saving account and
    // timestamp are recorded. The imported body snapshot can predate the event.
    row["updated"] = stamp(Some(saved.details.created)).into();
    saved.details.project_editor(&mut row)?;
    Ok(row)
}

pub(super) async fn read(
    State(app): State<Application>,
    actor: AccountActor,
    Path(id): Path<i64>,
    headers: HeaderMap,
) -> Result<Response> {
    conditional(&headers, read_payload(State(app), actor, Path(id)).await?)
}
pub(super) async fn read_payload(
    State(app): State<Application>,
    actor: AccountActor,
    Path(id): Path<i64>,
) -> Result<Json<Value>> {
    let mut tx = snapshot(&app, &actor).await?;
    let sid = parent(&mut tx, id).await?;
    let role = access(&mut tx, actor.id(), sid, false).await?;
    audience::visible(&mut tx, actor.id(), sid, id, false).await?;
    let row = load(&mut tx, sid, id, true).await?;
    tx.commit().await?;
    Ok(Json(row.json(&actor, role)?))
}

pub(super) async fn version(
    State(app): State<Application>,
    actor: AccountActor,
    Path((id, n)): Path<(i64, i64)>,
    headers: HeaderMap,
) -> Result<Response> {
    conditional(
        &headers,
        version_payload(State(app), actor, Path((id, n))).await?,
    )
}
pub(super) async fn version_payload(
    State(app): State<Application>,
    actor: AccountActor,
    Path((id, n)): Path<(i64, i64)>,
) -> Result<Json<Value>> {
    let mut tx = snapshot(&app, &actor).await?;
    let sid = parent(&mut tx, id).await?;
    let role = access(&mut tx, actor.id(), sid, false).await?;
    audience::visible(&mut tx, actor.id(), sid, id, false).await?;
    let entry = load(&mut tx, sid, id, false).await?;
    let mut row = revision(&mut tx, &entry, n).await?;
    // Never use permissions or original authorship captured in the snapshot.
    row["max_permission"] = role.into();
    entry.project_creator(&mut row);
    entry.visibility_json(&mut row, &actor, role)?;
    tx.commit().await?;
    Ok(Json(row))
}

pub(super) enum Write {
    Create(i64, Fields),
    Replace(i64, Fields, bool),
    Patch(i64, Value),
    ToolPatch(i64, Value),
    Restore(i64, i64, i64),
}

#[derive(Clone, Copy, PartialEq)]
enum Origin {
    Account,
    ApiToken,
    Arona,
}

impl Origin {
    fn from_account(actor: &AccountActor) -> Self {
        match actor {
            AccountActor::Human(_) => Self::Account,
            AccountActor::Key(_) => Self::ApiToken,
        }
    }

    fn name(self) -> &'static str {
        match self {
            Self::Account => "account",
            Self::ApiToken => "api_token",
            Self::Arona => "arona",
        }
    }
}

fn actions(old: Option<&Entry>, new: &Fields, restored: Option<i64>) -> Vec<String> {
    let Some(old) = old.map(|row| &row.fields) else {
        return vec!["created".into()];
    };
    if restored.is_some() {
        return vec!["restored_revision".into()];
    }
    let mut actions = Vec::new();
    if new.writing_changed(old) {
        actions.push("edited".into());
    }
    if new.state != old.state {
        actions.push(
            match new.state.as_str() {
                "archived" => "archived",
                "trashed" => "trashed",
                _ => "restored_to_library",
            }
            .into(),
        );
    }
    if new.pinned != old.pinned {
        actions.push(if new.pinned { "pinned" } else { "unpinned" }.into());
    }
    if new.audience != old.audience {
        actions.push("audience_changed".into());
    }
    actions
}

impl Write {
    /// Authorization before processing HTML, followed by a fresh check and
    /// revision comparison at commit time. No DB lock is held during decode.
    async fn prepare(
        self,
        app: &Application,
        actor: &AccountActor,
    ) -> Result<(i64, Option<Entry>, Fields)> {
        let mut tx = snapshot(app, actor).await?;
        let id = match self {
            Self::Create(sid, mut fields) => {
                access(&mut tx, actor.id(), sid, false).await?;
                fields.revision = 0;
                tx.commit().await?;
                return Ok((sid, None, fields));
            }
            Self::Replace(id, ..)
            | Self::Patch(id, _)
            | Self::ToolPatch(id, _)
            | Self::Restore(id, ..) => id,
        };
        let sid = parent(&mut tx, id).await?;
        let role = access(&mut tx, actor.id(), sid, false).await?;
        audience::visible(&mut tx, actor.id(), sid, id, false).await?;
        let old = load(&mut tx, sid, id, true).await?;
        let manage_audience = old.can_manage_audience(actor, role);
        let edits_audience = |patch: &Value| {
            patch.get("audience").is_some()
                || patch.as_array().is_some_and(|operations| {
                    operations
                        .iter()
                        .any(|op| op["path"] == "/audience" || op["from"] == "/audience")
                })
        };
        let fields = match self {
            Self::Replace(_, mut fields, supplied) => {
                if supplied && old.team_space && !manage_audience {
                    return Err(Problem::denied());
                }
                if !supplied {
                    fields.audience = old.fields.audience.clone();
                }
                fields
            }
            Self::Patch(_, patch) => {
                if old.team_space && !manage_audience && edits_audience(&patch) {
                    return Err(Problem::denied());
                }
                Form::Entry.patch(old.raw_json(role)?, patch, true)?
            }
            Self::ToolPatch(_, patch) => {
                if edits_audience(&patch) {
                    return Err(Problem::denied());
                }
                Form::Entry.patch(old.raw_json(role)?, patch, false)?
            }
            Self::Restore(_, n, expected) => {
                if expected != old.fields.revision {
                    return Err(STALE);
                }
                let row = revision(&mut tx, &old, n).await?;
                let mut fields: Fields = serde_json::from_value(row).map_err(|_| ABSENT)?;
                fields.state = old.fields.state.clone();
                fields.pinned = old.fields.pinned;
                fields.revision = expected;
                fields.audience = old.fields.audience.clone();
                fields
            }
            Self::Create(..) => unreachable!(),
        };
        tx.commit().await?;
        if fields.revision != old.fields.revision {
            return Err(STALE);
        }
        Ok((sid, Some(old), fields))
    }

    async fn save(self, app: &Application, actor: &AccountActor) -> Result<Json<Value>> {
        self.persist(app, actor, Origin::from_account(actor), None)
            .await
    }
    /// The agent can repeat references already visible within this space.
    /// The model may never turn an arbitrary Drive ID into a shared file.
    pub(super) async fn persist_agent(
        self,
        app: &Application,
        actor: &Actor,
    ) -> Result<Json<Value>> {
        self.persist(app, &AccountActor::from(actor), Origin::Arona, None)
            .await
    }
    async fn persist(
        self,
        app: &Application,
        actor: &AccountActor,
        origin: Origin,
        receipt: Option<crate::creation::Receipt>,
    ) -> Result<Json<Value>> {
        let restored_from_revision = match &self {
            Self::Restore(_, source, _) => Some(*source),
            _ => None,
        };
        let allow_drive = origin != Origin::Arona;
        let (sid, old, mut f) = self.prepare(app, actor).await?;
        let (ids, excerpt) = f.normalize().await?;
        let target = old.as_ref().map(|row| row.id);
        let previous = old.as_ref().and_then(|row| row.fields.audience.as_ref());
        let next = f.audience.as_ref();
        let audience_changed = previous != next;
        if audience_changed && (!allow_drive || !matches!(actor, AccountActor::Human(_))) {
            return Err(Problem::denied());
        }
        let prepared = Prepared::load(
            app,
            actor,
            sid,
            target,
            if allow_drive { &ids } else { &[] },
        )
        .await?;
        let mut tx = actor.begin(app).await?;
        let role = access(&mut tx, actor.id(), sid, true).await?;
        // A receipt cannot grant access. Lock and authorize the requested
        // space before resolving a retry, and never replay a stale snapshot.
        if let Some(receipt) = &receipt
            && let Some(id) = receipt.claim(&mut tx).await?
        {
            let row = sqlx::query_as::<_, Entry>(const_str::concat!(
                "SELECT ",
                META,
                ",COALESCE(content,'') AS content FROM compass_entries
                 WHERE id=$1 AND space_id=$2 AND created_by_id=$3 AND revision=1"
            ))
            .bind(id)
            .bind(sid)
            .bind(actor.id())
            .fetch_optional(&mut *tx)
            .await?
            .ok_or_else(|| receipt.conflict())?;
            f.revision = 1;
            if row.fields != f {
                return Err(receipt.conflict());
            }
            actor.revalidate(&mut tx).await?;
            tx.commit().await?;
            return Ok(Json(row.json(actor, role)?));
        }
        let existing = if let Some(row) = &old {
            audience::visible(&mut tx, actor.id(), sid, row.id, true).await?;
            let revision = sqlx::query_scalar::<_, i64>(
                "SELECT revision FROM compass_entries
                WHERE id=$1 AND space_id=$2 FOR UPDATE",
            )
            .bind(row.id)
            .bind(sid)
            .fetch_optional(&mut *tx)
            .await?
            .ok_or(ABSENT)?;
            if revision != f.revision {
                return Err(STALE);
            }
            if audience_changed && !row.can_manage_audience(actor, role) {
                return Err(Problem::denied());
            }
            if row.fields == f {
                actor.revalidate(&mut tx).await?;
                tx.commit().await?;
                return Ok(Json(row.json(actor, role)?));
            }
            Some(row.id)
        } else {
            None
        };
        if audience_changed && let Some(next) = next {
            next.0
                .validate(&mut tx, actor.id(), sid, previous.map(|a| &a.0))
                .await?;
        }
        prepared.ensure(&mut tx, actor, sid, target, &ids).await?;
        let created = now();
        let actions = actions(old.as_ref(), &f, restored_from_revision);
        let sql = if existing.is_some() {
            "UPDATE compass_entries SET kind=$2,title=$3,subtitle=$4,content=$5,quote=$6,category=$7,tags=$8,
                tags_search=$9,theme=$10,pinned=$11,state=$12,updated=$13,updated_by_id=$14,excerpt=$15,
                image_count=$16,content_bytes=$17,revision=revision+1 WHERE space_id=$1 AND id=$18 AND revision=$19 RETURNING id"
        } else {
            "INSERT INTO compass_entries(space_id,kind,title,subtitle,content,quote,category,tags,tags_search,
                theme,pinned,state,created,updated,created_by_id,updated_by_id,excerpt,image_count,content_bytes,revision)
                VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$13,$14,$14,$15,$16,$17,1) RETURNING id"
        };
        let mut query = sqlx::query_scalar::<_, i64>(sql)
            .bind(sid)
            .bind(f.kind)
            .bind(f.title)
            .bind(f.subtitle)
            .bind(&f.content)
            .bind(f.quote)
            .bind(f.category)
            .bind(sqlx::types::Json(&f.tags))
            .bind(format!("\n{}\n", f.tags.join("\n")))
            .bind(f.theme)
            .bind(f.pinned)
            .bind(f.state)
            .bind(created)
            .bind(actor.id())
            .bind(excerpt)
            .bind(ids.len() as i32)
            .bind(f.content.len() as i64);
        if let Some(id) = existing {
            query = query.bind(id).bind(f.revision)
        }
        let id = query.fetch_optional(&mut *tx).await?.ok_or(STALE)?;

        if audience_changed {
            if let Some(next) = &f.audience {
                sqlx::query(
                    "INSERT INTO astering_compass_audiences(entry_id,audience) VALUES($1,$2)
                    ON CONFLICT(entry_id) DO UPDATE SET audience=excluded.audience",
                )
                .bind(id)
                .bind(next)
                .execute(&mut *tx)
                .await?;
            } else {
                sqlx::query("DELETE FROM astering_compass_audiences WHERE entry_id=$1")
                    .bind(id)
                    .execute(&mut *tx)
                    .await?;
            }
        }

        // Preserve historical links even when an image disappears from this
        // version. Only a permanent delete releases all links for the entry.
        sqlx::query("UPDATE compass_entry_media SET current=false WHERE entry_id=$1 AND current AND NOT(file_id=ANY($2))")
            .bind(id).bind(&ids).execute(&mut *tx).await?;
        if !ids.is_empty() {
            sqlx::query(
                "INSERT INTO compass_entry_media(entry_id,space_id,file_id,current)
                SELECT $1,$2,f,true FROM unnest($3::bigint[]) AS f
                ON CONFLICT(entry_id,file_id) DO UPDATE SET current=true",
            )
            .bind(id)
            .bind(sid)
            .bind(&ids)
            .execute(&mut *tx)
            .await?;
        }
        let mut row = load(&mut tx, sid, id, true).await?;
        let mut historical = row.raw_json(role)?;
        historical
            .as_object_mut()
            .ok_or_else(Problem::invalid)?
            .remove("audience");
        let snapshot = serde_json::to_string(&historical).map_err(|_| Problem::invalid())?;
        let source = origin.name();
        sqlx::query("INSERT INTO compass_revisions(entry_id,revision,title,kind,state,updated_by_id,created,content_bytes,snapshot,
            actions,source,restored_from_revision)
            SELECT id,revision,title,kind,state,updated_by_id,updated,content_bytes,$2,$3,$4,$5
            FROM compass_entries WHERE id=$1")
            .bind(id).bind(snapshot).bind(&actions).bind(source).bind(restored_from_revision)
            .execute(&mut *tx).await?;
        row.change = Some(DbJson(credit::Change {
            actions: Some(actions),
            source: Some(source.into()),
            restored_from_revision,
        }));
        if old.is_none() {
            row.created_source = Some(source.into());
        }
        let result = row.json(actor, role)?;
        if f.audience.is_none() {
            touch(&mut tx, sid, created).await?;
        }
        if let Some(receipt) = receipt {
            receipt.confirm(&mut tx, id).await?;
        }
        actor.revalidate(&mut tx).await?;
        tx.commit().await?;
        Ok(Json(result))
    }
}

async fn touch(db: &mut PgConnection, sid: i64, updated: NaiveDateTime) -> Result<()> {
    sqlx::query("UPDATE compass_spaces SET updated=$2 WHERE id=$1")
        .bind(sid)
        .bind(updated)
        .execute(db)
        .await?;
    Ok(())
}

pub(super) async fn create(
    State(app): State<Application>,
    actor: AccountActor,
    Path(sid): Path<i64>,
    headers: HeaderMap,
    NamedJson(fields): NamedJson<Value>,
) -> Result<(StatusCode, Json<Value>)> {
    let receipt = crate::creation::COMPASS.request(actor.id(), &headers)?;
    Ok((
        StatusCode::CREATED,
        Write::Create(sid, Form::Entry.decode(fields)?)
            .persist(&app, &actor, Origin::from_account(&actor), receipt)
            .await?,
    ))
}

pub(super) async fn replace(
    State(app): State<Application>,
    actor: AccountActor,
    Path(id): Path<i64>,
    NamedJson(fields): NamedJson<Value>,
) -> Result<Json<Value>> {
    let supplied = fields.get("audience").is_some();
    Write::Replace(id, Form::Entry.decode(fields)?, supplied)
        .save(&app, &actor)
        .await
}

pub(super) async fn patch(
    State(app): State<Application>,
    actor: AccountActor,
    Path(id): Path<i64>,
    crate::partial::Document(patch): crate::partial::Document,
) -> Result<Json<Value>> {
    Write::Patch(id, patch).save(&app, &actor).await
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Restore {
    #[serde(rename = "$schema")]
    _schema: Option<serde::de::IgnoredAny>,
    expected_revision: i64,
}

pub(super) async fn restore(
    State(app): State<Application>,
    actor: AccountActor,
    Path((id, n)): Path<(i64, i64)>,
    NamedJson(body): NamedJson<Restore>,
) -> Result<Json<Value>> {
    if body.expected_revision <= 0 || n <= 0 {
        return Err(Problem::invalid());
    }
    Write::Restore(id, n, body.expected_revision)
        .save(&app, &actor)
        .await
}

#[derive(Deserialize)]
pub(super) struct Guard {
    revision: i64,
}

pub(super) async fn remove(
    State(app): State<Application>,
    actor: AccountActor,
    Path(id): Path<i64>,
    guard: std::result::Result<Query<Guard>, axum::extract::rejection::QueryRejection>,
) -> Result<StatusCode> {
    let Query(guard) = guard.map_err(|_| Problem::invalid())?;
    if guard.revision <= 0 {
        return Err(Problem::invalid());
    }
    let mut tx = actor.begin(&app).await?;
    let sid = parent(&mut tx, id).await?;
    let role = access(&mut tx, actor.id(), sid, true).await?;
    audience::visible(&mut tx, actor.id(), sid, id, true).await?;
    if role < 2 {
        return Err(Problem::denied());
    }
    let (version, state, restricted) = sqlx::query_as::<_, (i64, String, bool)>(
        "SELECT revision,state,EXISTS(SELECT FROM astering_compass_audiences WHERE entry_id=$1)
        FROM compass_entries WHERE id=$1 AND space_id=$2 FOR UPDATE",
    )
    .bind(id)
    .bind(sid)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or(ABSENT)?;
    if version != guard.revision {
        return Err(STALE);
    }
    if state != "trashed" {
        return Err(invalid(
            "Move this entry to trash before permanently deleting it.",
        ));
    }
    sqlx::query("DELETE FROM compass_revisions WHERE entry_id=$1")
        .bind(id)
        .execute(&mut *tx)
        .await?;
    sqlx::query("DELETE FROM compass_entry_media WHERE entry_id=$1")
        .bind(id)
        .execute(&mut *tx)
        .await?;
    sqlx::query("DELETE FROM compass_entries WHERE id=$1 AND space_id=$2")
        .bind(id)
        .bind(sid)
        .execute(&mut *tx)
        .await?;
    gc(&mut tx, sid).await?;
    if !restricted {
        touch(&mut tx, sid, now()).await?;
    }
    actor.revalidate(&mut tx).await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}
