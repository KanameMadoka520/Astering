use super::*;
use crate::object::NamedJson;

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
}

pub(super) const META:&str="id,space_id,kind,title,COALESCE(subtitle,'') subtitle,
    COALESCE(quote,'') AS quote,COALESCE(category,'') category,
    COALESCE(NULLIF(tags::text,'null'),'[]')::json tags,theme,pinned,state,revision,
    created,updated,created_by_id,updated_by_id,COALESCE(excerpt,'') excerpt,image_count,content_bytes";

#[derive(sqlx::FromRow)]
pub(super) struct Entry {
    id: i64,
    space_id: i64,
    created: NaiveDateTime,
    updated: NaiveDateTime,
    created_by_id: i64,
    updated_by_id: i64,
    excerpt: String,
    image_count: i32,
    content_bytes: i64,
    #[sqlx(flatten)]
    fields: Fields,
}

impl Entry {
    pub(super) fn json(&self, role: i32) -> Result<Value> {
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

async fn load(db: &mut PgConnection, sid: i64, id: i64) -> Result<Entry> {
    sqlx::query_as(const_str::concat!(
        "SELECT ",
        META,
        ",COALESCE(content,'') AS content FROM compass_entries WHERE id=$1 AND space_id=$2"
    ))
    .bind(id)
    .bind(sid)
    .fetch_optional(db)
    .await?
    .ok_or(ABSENT)
}

async fn revision(
    db: &mut PgConnection,
    sid: i64,
    id: i64,
    version: i64,
    role: i32,
) -> Result<Value> {
    let snapshot = sqlx::query_scalar::<_, String>(
        "SELECT snapshot FROM compass_revisions WHERE entry_id=$1 AND revision=$2",
    )
    .bind(id)
    .bind(version)
    .fetch_optional(db)
    .await?
    .ok_or(ABSENT)?;
    let mut row: Value = serde_json::from_str(&snapshot).map_err(|_| ABSENT)?;
    if row["space_id"] != sid || row["id"] != id || row["revision"] != version {
        return Err(ABSENT);
    }
    // Never use permissions captured by the author of the snapshot.
    row["max_permission"] = role.into();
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
    let row = load(&mut tx, sid, id).await?;
    tx.commit().await?;
    Ok(Json(row.json(role)?))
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
    let row = revision(&mut tx, sid, id, n, role).await?;
    tx.commit().await?;
    Ok(Json(row))
}

pub(super) enum Write {
    Create(i64, Fields),
    Replace(i64, Fields),
    Patch(i64, Value),
    ToolPatch(i64, Value),
    Restore(i64, i64, i64),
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
            Self::Replace(id, _)
            | Self::Patch(id, _)
            | Self::ToolPatch(id, _)
            | Self::Restore(id, ..) => id,
        };
        let sid = parent(&mut tx, id).await?;
        let role = access(&mut tx, actor.id(), sid, false).await?;
        let old = load(&mut tx, sid, id).await?;
        let fields = match self {
            Self::Replace(_, fields) => fields,
            Self::Patch(_, patch) => Form::Entry.patch(old.json(role)?, patch, true)?,
            Self::ToolPatch(_, patch) => Form::Entry.patch(old.json(role)?, patch, false)?,
            Self::Restore(_, n, expected) => {
                if expected != old.fields.revision {
                    return Err(STALE);
                }
                let row = revision(&mut tx, sid, id, n, role).await?;
                let mut fields: Fields = serde_json::from_value(row).map_err(|_| ABSENT)?;
                fields.state = old.fields.state.clone();
                fields.pinned = old.fields.pinned;
                fields.revision = expected;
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
        self.persist(app, actor, true, None).await
    }
    /// The agent can repeat references already visible within this space.
    /// The model may never turn an arbitrary Drive ID into a shared file.
    pub(super) async fn persist_agent(
        self,
        app: &Application,
        actor: &Actor,
    ) -> Result<Json<Value>> {
        self.persist(app, &AccountActor::from(actor), false, None)
            .await
    }
    async fn persist(
        self,
        app: &Application,
        actor: &AccountActor,
        allow_drive: bool,
        receipt: Option<crate::creation::Receipt>,
    ) -> Result<Json<Value>> {
        let (sid, old, mut f) = self.prepare(app, actor).await?;
        let (ids, excerpt) = f.normalize().await?;
        let prepared =
            Prepared::load(app, actor, sid, if allow_drive { &ids } else { &[] }).await?;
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
            return Ok(Json(row.json(role)?));
        }
        let existing = if let Some(row) = old {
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
            if row.fields == f {
                actor.revalidate(&mut tx).await?;
                tx.commit().await?;
                return Ok(Json(row.json(role)?));
            }
            Some(row.id)
        } else {
            None
        };
        prepared.ensure(&mut tx, actor, sid, &ids).await?;
        let created = now();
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
        let result = load(&mut tx, sid, id).await?.json(role)?;
        let snapshot = serde_json::to_string(&result).map_err(|_| Problem::invalid())?;
        sqlx::query("INSERT INTO compass_revisions(entry_id,revision,title,kind,state,updated_by_id,created,content_bytes,snapshot)
            SELECT id,revision,title,kind,state,updated_by_id,updated,content_bytes,$2
            FROM compass_entries WHERE id=$1")
            .bind(id).bind(snapshot).execute(&mut *tx).await?;
        touch(&mut tx, sid, created).await?;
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
            .persist(&app, &actor, true, receipt)
            .await?,
    ))
}

pub(super) async fn replace(
    State(app): State<Application>,
    actor: AccountActor,
    Path(id): Path<i64>,
    NamedJson(fields): NamedJson<Value>,
) -> Result<Json<Value>> {
    Write::Replace(id, Form::Entry.decode(fields)?)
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
    if access(&mut tx, actor.id(), sid, true).await? < 2 {
        return Err(Problem::denied());
    }
    let (version, state) = sqlx::query_as::<_, (i64, String)>(
        "SELECT revision,state FROM compass_entries
        WHERE id=$1 AND space_id=$2 FOR UPDATE",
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
    touch(&mut tx, sid, now()).await?;
    actor.revalidate(&mut tx).await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}
