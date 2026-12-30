use super::capture::{Capture, Sentence};
use super::*;
use crate::object::NamedJson;

#[derive(sqlx::FromRow)]
struct Segment {
    id: i64,
    note_id: i64,
    created: NaiveDateTime,
    article_appended: bool,
    #[sqlx(rename = "signed_by")]
    author_id: i64,
    author_username: Option<String>,
    author_name: Option<String>,
    #[sqlx(flatten)]
    capture: Capture,
}

impl Segment {
    fn json(self) -> Value {
        let c = self.capture;
        let mut result = json!({"id":self.id,"note_id":self.note_id,"client_id":c.client_id,
            "start_ms":c.start_ms,"end_ms":c.end_ms,"created":stamp(Some(self.created)),
            "article_appended":self.article_appended});
        result["text"] = Value::String(c.text);
        if let Some(username) = self.author_username {
            result["author"] = collab::contributor(
                self.author_id,
                self.author_name.as_deref().unwrap_or_default(),
                &username,
            );
        }
        if c.timing_estimated {
            result["timing_estimated"] = true.into()
        }
        if c.append_to_article {
            result["append_to_article"] = true.into()
        }
        if !c.recording_id.is_empty() {
            result["recording_id"] = c.recording_id.into()
        }
        if !c.timezone.is_empty() {
            result["timezone"] = c.timezone.into()
        }
        if c.recording_offset_ms != 0 {
            result["recording_offset_ms"] = c.recording_offset_ms.into()
        }
        if c.recording_started_at.is_some() {
            result["recording_started_at"] = stamp(c.recording_started_at).into()
        }
        if c.captured_at.is_some() {
            result["captured_at"] = stamp(c.captured_at).into()
        }
        result
    }
}

// Only the pre-sharing owner-only writer can leave author_id at its legacy default.
const SELECT: &str = "SELECT s.*,COALESCE(NULLIF(s.author_id,0),n.owner_id) AS signed_by,
                             u.username AS author_username,u.name AS author_name
                      FROM aster_note_segments s JOIN aster_notes n ON n.id=s.note_id
                      LEFT JOIN users u ON u.id=COALESCE(NULLIF(s.author_id,0),n.owner_id)";

#[derive(Deserialize)]
pub(super) struct Cursor {
    #[serde(default)]
    after_id: i64,
    per_page: Option<i64>,
    #[serde(default)]
    latest: bool,
}

pub(super) async fn page(
    app: State<Application>,
    actor: Actor,
    Key(id): Key,
    axum::extract::RawQuery(query): axum::extract::RawQuery,
) -> Result<Json<Value>> {
    // Echo/Huma uses the first query value and treats empty fields as
    // omitted. Keep typed agent arguments separate from URL decoding.
    let query = query.as_deref().unwrap_or_default();
    let field = |key: &str| {
        url::form_urlencoded::parse(query.as_bytes())
            .find(|(name, _)| name == key)
            .map(|(_, value)| value)
            .filter(|value| !value.is_empty())
    };
    let number = |name| {
        field(name)
            .map(|s| s.parse::<i64>())
            .transpose()
            .map_err(|_| Problem::invalid())
    };
    let cursor = Cursor {
        after_id: number("after_id")?.unwrap_or_default(),
        per_page: number("per_page")?,
        latest: match field("latest").as_deref() {
            None | Some("false" | "False" | "FALSE" | "f" | "F" | "0") => false,
            Some("true" | "True" | "TRUE" | "t" | "T" | "1") => true,
            _ => return Err(Problem::invalid()),
        },
    };
    list(app, actor, Path(id), Query(cursor)).await
}

pub(super) async fn list(
    State(app): State<Application>,
    actor: Actor,
    Path(id): Path<i64>,
    Query(q): Query<Cursor>,
) -> Result<Json<Value>> {
    let size = q.per_page.unwrap_or(100);
    if !(1..=100).contains(&size) || q.after_id < 0 || q.latest && q.after_id != 0 {
        return Err(invalid("note_invalid_cursor"));
    }
    let mut tx = app.0.pool.begin().await?;
    sqlx::query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY")
        .execute(&mut *tx)
        .await?;
    collab::access(&mut tx, note_id(id)?, actor.id(), false, false).await?;
    let total = sqlx::query_scalar::<_, i64>("SELECT segment_count FROM aster_notes WHERE id=$1")
        .bind(id)
        .fetch_one(&mut *tx)
        .await?;
    const LOOKUP: &str =
        const_str::concat!(SELECT, " WHERE s.note_id=$1 AND s.id>$2 ORDER BY s.id ");
    let mut rows = sqlx::query_as::<_, Segment>(if q.latest {
        const_str::concat!(LOOKUP, "DESC LIMIT $3")
    } else {
        const_str::concat!(LOOKUP, "ASC LIMIT $3")
    })
    .bind(id)
    .bind(q.after_id)
    .bind(if q.latest { size } else { size + 1 })
    .fetch_all(&mut *tx)
    .await?;
    tx.commit().await?;
    let more = rows.len() > size as usize;
    rows.truncate(size as usize);
    if q.latest {
        rows.reverse()
    }
    let cursor = rows.last().map_or(q.after_id, |r| r.id);
    let mut result =
        json!({"total":total,"next_cursor":cursor,"has_more":more,"from_end":q.latest});
    result["items"] = Value::Array(rows.into_iter().map(Segment::json).collect());
    Ok(app.envelope("AsterNoteSegmentPage", result))
}

#[derive(sqlx::FromRow)]
struct Stats {
    revision: i64,
    segment_count: i64,
    transcript_bytes: i64,
    updated: NaiveDateTime,
    content_bytes: i64,
    excerpt: String,
}

impl Stats {
    fn json(&self) -> Value {
        json!({"article_revision":self.revision,"segment_count":self.segment_count,
            "transcript_bytes":self.transcript_bytes,"updated":stamp(Some(self.updated))})
    }
}

const STATS: &str = "revision,segment_count,transcript_bytes,updated,content_bytes,excerpt";

#[derive(Clone, Copy)]
enum Input {
    Append,
    Import,
    Live,
}

/// Shared commit point for imported speech and live-ASR final frames.
/// Return to the client only after the row, counters and optional article line
/// commit together. Never pass an audio buffer to this layer.
async fn persist(
    app: &Application,
    actor: &Actor,
    id: i64,
    input: Sentence,
    mode: Input,
) -> Result<(Segment, Stats)> {
    let mut tx = app.0.auth.begin_authorized(&actor.0).await?;
    let owner = collab::access(&mut tx, note_id(id)?, actor.id(), true, true).await?;
    let stats = sqlx::query_as::<_, Stats>(const_str::concat!(
        "SELECT ",
        STATS,
        " FROM aster_notes WHERE id=$1"
    ))
    .bind(id)
    .fetch_one(&mut *tx)
    .await?;
    let mut c = input.normalize()?;
    c.validate_zone(&mut tx).await?;
    let placed =
        matches!(mode, Input::Live) || matches!(mode, Input::Import) && !c.recording_id.is_empty();
    if let Some(old) = sqlx::query_as::<_, Segment>(const_str::concat!(
        SELECT,
        " WHERE s.note_id=$1 AND s.client_id=$2"
    ))
    .bind(id)
    .bind(&c.client_id)
    .fetch_optional(&mut *tx)
    .await?
    {
        if old.author_id != actor.id() || !c.same_sentence(&old.capture, placed) {
            return Err(Problem::Request(
                StatusCode::CONFLICT,
                0,
                "note_segment_conflict",
            ));
        }
        tx.commit().await?;
        return Ok((old, stats));
    }
    if placed {
        c.place(&mut tx, id, actor.id(), matches!(mode, Input::Import))
            .await?;
    }
    let mut line = String::new();
    if c.append_to_article {
        line = c.line(&mut tx, stats.content_bytes > 0).await?;
        if stats.content_bytes > ARTICLE as i64 - line.len() as i64 {
            line.clear()
        }
    }
    let mirror = !line.is_empty();
    let created = now();
    let row=sqlx::query_as::<_,Segment>(
        "WITH segment AS (
            INSERT INTO aster_note_segments(note_id,client_id,text,start_ms,end_ms,timing_estimated,recording_id,
                recording_started_at,recording_offset_ms,captured_at,timezone,append_to_article,article_appended,created,author_id)
                VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15) RETURNING *
         ) SELECT s.*,s.author_id AS signed_by,u.username AS author_username,u.name AS author_name
           FROM segment s LEFT JOIN users u ON u.id=s.author_id")
        .bind(id).bind(&c.client_id).bind(&c.text).bind(c.start_ms).bind(c.end_ms).bind(c.timing_estimated)
        .bind(&c.recording_id).bind(c.recording_started_at).bind(c.recording_offset_ms).bind(c.captured_at)
        .bind(&c.timezone).bind(c.append_to_article).bind(mirror).bind(created).bind(actor.id())
        .fetch_one(&mut *tx).await?;

    // No article read on the wire. The accumulated excerpt already contains
    // all significant prefix characters, and a new line always has a separator.
    const UPDATE: &str = "UPDATE aster_notes SET segment_count=segment_count+1,transcript_bytes=transcript_bytes+$3, updated=$4";
    const PATCH: &str =
        ",content=content||$6,content_bytes=content_bytes+$7,excerpt=$8,revision=revision+1";
    const GUARD: &str = const_str::concat!(
        " WHERE id=$1 AND owner_id=$2 AND revision=$5 RETURNING ",
        STATS
    );
    let mut query = sqlx::query_as::<_, Stats>(if mirror {
        const_str::concat!(UPDATE, PATCH, GUARD)
    } else {
        const_str::concat!(UPDATE, GUARD)
    })
    .bind(id)
    .bind(owner)
    .bind(c.text.len() as i64)
    .bind(created)
    .bind(stats.revision);
    if mirror {
        query = query
            .bind(&line)
            .bind(line.len() as i64)
            .bind(excerpt(&(stats.excerpt + &line)));
    }
    let stats = query.fetch_optional(&mut *tx).await?.ok_or(CONFLICT)?;
    collab::speech(
        &mut tx,
        id,
        actor.id(),
        stats.revision,
        row.id,
        &line,
        matches!(mode, Input::Import),
    )
    .await?;
    tx.commit().await?;
    Ok((row, stats))
}

pub(super) async fn append(
    State(app): State<Application>,
    actor: Actor,
    Key(id): Key,
    NamedJson(input): NamedJson<Sentence>,
) -> Result<(StatusCode, Json<Value>)> {
    let (row, _) = persist(&app, &actor, id, input, Input::Append).await?;
    Ok((StatusCode::CREATED, Json(row.json())))
}

pub(super) async fn import(
    State(app): State<Application>,
    actor: Actor,
    Key(id): Key,
    NamedJson(input): NamedJson<Sentence>,
) -> Result<(StatusCode, Json<Value>)> {
    let (row, stats) = persist(&app, &actor, id, input, Input::Import).await?;
    let mut receipt = json!({"stats":stats.json()});
    receipt["segment"] = row.json();
    Ok((
        StatusCode::CREATED,
        app.envelope("AsterNoteImportReceipt", receipt),
    ))
}

pub(crate) async fn save_live(
    app: &Application,
    actor: &Actor,
    id: i64,
    wire: Value,
) -> Result<(Value, Value)> {
    let sentence = serde_json::from_value(wire).map_err(|_| Problem::invalid())?;
    let (segment, stats) = persist(app, actor, id, sentence, Input::Live).await?;
    Ok((segment.json(), stats.json()))
}
pub(crate) async fn check_live(
    app: &Application,
    actor: &Actor,
    id: i64,
    wire: Value,
) -> Result<i64> {
    let capture = serde_json::from_value::<Sentence>(wire)
        .map_err(|_| Problem::invalid())?
        .normalize()?;
    let mut tx = app.0.auth.begin_authorized(&actor.0).await?;
    collab::access(&mut tx, note_id(id)?, actor.id(), true, false).await?;
    capture.validate_zone(&mut tx).await?;
    let offset = sqlx::query_scalar(
        "SELECT COALESCE(MAX(end_ms),0) FROM aster_note_segments WHERE note_id=$1",
    )
    .bind(id)
    .fetch_one(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(offset)
}

pub(crate) async fn check_recording(app: &Application, actor: &Actor, id: i64) -> Result<()> {
    let mut tx = app.0.auth.begin_authorized(&actor.0).await?;
    collab::access(&mut tx, note_id(id)?, actor.id(), true, false).await?;
    tx.commit().await?;
    Ok(())
}

pub(super) async fn by_id(app: &Application, actor: &Actor, note: i64, id: i64) -> Result<Value> {
    let mut tx = app.0.pool.begin().await?;
    sqlx::query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY")
        .execute(&mut *tx)
        .await?;
    collab::access(&mut tx, note_id(note)?, actor.id(), false, false).await?;
    let item = sqlx::query_as::<_, Segment>(const_str::concat!(
        SELECT,
        " WHERE s.note_id=$1 AND s.id=$2"
    ))
    .bind(note)
    .bind(id)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or(ABSENT)?;
    tx.commit().await?;
    Ok(item.json())
}
