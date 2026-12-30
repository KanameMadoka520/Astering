//! Agent tools use the same editors and immutable recording segments as
//! human callers. A pending removal additionally binds the transcript state.
use super::*;
use crate::access::Tx;
use astering_conversations::{Plan, ToolError};
use sha2::{Digest, Sha256};
use uuid::Uuid;
pub(crate) fn reads(name: &str) -> bool {
    matches!(name, "list_notes" | "get_note" | "list_note_segments")
}
pub(crate) fn writes(name: &str) -> bool {
    matches!(name, "create_note" | "update_note" | "delete_note")
}

fn page(input: &str, offset: usize, limit: usize) -> Value {
    let total = input.chars().count();
    let offset = offset.min(total);
    let next = total.min(offset + limit);
    let text = input.chars().skip(offset).take(limit).collect::<String>();
    json!({"offset":offset,"next_offset":next,"total":total,"text":text,"has_more":next<total})
}
fn take(value: &mut Value, key: &str) -> String {
    match value[key].take() {
        Value::String(text) => text,
        _ => String::new(),
    }
}
pub(crate) async fn inspect(
    app: &Application,
    actor: &Actor,
    name: &str,
    args: &Value,
) -> Result<Value> {
    if name == "list_notes" {
        return search::summaries(app, actor, args).await;
    }
    let id = note_id(args["id"].as_i64().unwrap_or_default())?;
    let offset = args["offset"].as_u64().unwrap_or_default() as usize;
    let limit = args["max_chars"].as_u64().unwrap_or(8000) as usize;
    if !(1..=32000).contains(&limit) || offset > ARTICLE {
        return Err(Problem::invalid());
    }
    if name == "get_note" {
        // Fetch just the requested Unicode range and metadata. One SQL
        // statement binds the revision and the body to the same snapshot.
        #[derive(sqlx::FromRow)]
        struct Hit {
            #[sqlx(flatten)]
            note: Note,
            total: i32,
        }
        let mut tx = collab::snapshot(app, actor).await?;
        let row=sqlx::query_as::<_,Hit>(const_str::concat!("SELECT ", META, ",substring(content from $3 for $4) AS content,char_length(content) total FROM aster_notes WHERE id=$1 AND astering_note_role(id,owner_id,$2) IS NOT NULL"))
             .bind(id).bind(actor.id()).bind(offset as i32+1).bind(limit as i32).fetch_optional(&mut *tx).await?.ok_or(ABSENT)?;
        let expected = args["expected_revision"].as_i64();
        if (offset > 0 || expected.is_some()) && expected != Some(row.note.revision) {
            return Err(CONFLICT);
        }
        let total = row.total as usize;
        let offset = offset.min(total);
        let next = total.min(offset + limit);
        let mut data = row.note;
        let text = std::mem::take(&mut data.content);
        let mut info = data.json();
        collab::decorate(&mut tx, actor.id(), std::slice::from_mut(&mut info)).await?;
        tx.commit().await?;
        return Ok(
            json!({"note_id":id,"note":info,"content_page":{"text":text,"offset":offset,"next_offset":next,"total":total,"has_more":next<total}}),
        );
    }
    if name != "list_note_segments" {
        return Err(Problem::denied());
    }
    if let Some(segment) = args["segment_id"].as_i64() {
        let mut item = segments::by_id(app, actor, id, segment).await?;
        let body = take(&mut item, "text");
        item["text"] = "".into();
        return Ok(json!({"note_id":id,"segment":item,"text_page":page(&body,offset,limit)}));
    }
    let mut fields = args.clone();
    if fields["per_page"].is_null() {
        fields["per_page"] = 10.into();
    }
    let cursor = serde_json::from_value(fields).map_err(|_| Problem::invalid())?;
    let mut data = segments::list(
        State(app.clone()),
        Actor(actor.0.clone()),
        Path(id),
        Query(cursor),
    )
    .await?
    .0;
    let mut items = Vec::new();
    for row in data["items"].as_array_mut().into_iter().flatten() {
        let preview = page(&take(row, "text"), 0, 1000);
        items.push(json!({"id":row["id"],"note_id":id,"author":row["author"],"text":preview["text"],"text_chars":preview["total"],"next_text_offset":preview["next_offset"],
         "text_truncated":preview["has_more"],"start_ms":row["start_ms"],"end_ms":row["end_ms"],"timing_estimated":row["timing_estimated"]==true,"created":row["created"]}));
    }
    Ok(
        json!({"note_id":id,"items":items,"total":data["total"],"has_more":data["has_more"],"next_cursor":data["next_cursor"],"from_end":data["from_end"]}),
    )
}

struct Checked {
    tx: Tx,
    id: i64,
    plan: Plan,
    edit: Option<Edit>,
}
async fn locked(app: &Application, actor: &Actor, name: &str, args: &Value) -> Result<Checked> {
    let mut tx = app.0.auth.begin_authorized(&actor.0).await?;
    let mut before = json!([]);
    let id = args["id"].as_i64().unwrap_or_default();
    let expected = args["expected_revision"].as_i64();
    let mut content = String::new();
    let mut title = String::new();
    let mut pinned = false;
    if name != "create_note" {
        let owner = collab::access(&mut tx, note_id(id)?, actor.id(), true, true).await?;
        if name == "delete_note" && actor.id() != owner {
            return Err(Problem::denied());
        }
        let mut note = sqlx::query_as::<_, Note>(const_str::concat!(
            "SELECT ",
            META,
            ",content FROM aster_notes WHERE id=$1 AND owner_id=$2 FOR UPDATE"
        ))
        .bind(note_id(id)?)
        .bind(owner)
        .fetch_optional(&mut *tx)
        .await?
        .ok_or(ABSENT)?;
        if expected != Some(note.revision) {
            return Err(CONFLICT);
        }
        content = std::mem::take(&mut note.content);
        title = note.title.clone();
        pinned = note.pinned;
        let mut info = note.json();
        info["content_sha256"] = format!("{:x}", Sha256::digest(content.as_bytes())).into();
        if name == "update_note"
            && let Some(metadata) = info.as_object_mut()
        {
            for field in ["segment_count", "transcript_bytes", "updated"] {
                metadata.remove(field);
            }
        }
        before = json!([info]);
    }
    let mut after = json!({"note_id":id});
    let edit = if name == "delete_note" {
        after["deleted"] = true.into();
        None
    } else {
        if !["title", "content", "pinned", "append_content"]
            .iter()
            .any(|k| args.get(k).is_some())
            || args.get("content").is_some() && args.get("append_content").is_some()
        {
            return Err(Problem::invalid());
        }
        if let Some(new) = args["content"].as_str() {
            content = new.into()
        }
        if let Some(fragment) = args["append_content"].as_str() {
            content.push_str(fragment);
            after["appended_bytes"] = fragment.len().into()
        }
        let mut edit = Edit {
            title: args["title"].as_str().unwrap_or(&title).into(),
            content,
            pinned: args["pinned"].as_bool().unwrap_or(pinned),
            expected_revision: expected,
        };
        edit.normalize()?;
        after["title"] = edit.title.clone().into();
        after["pinned"] = edit.pinned.into();
        after["content_bytes"] = edit.content.len().into();
        Some(edit)
    };
    let version = format!(
        "{:x}",
        Sha256::digest(json!([actor.id(), name, args, before, after]).to_string())
    );
    Ok(Checked {
        tx,
        id,
        edit,
        plan: Plan {
            version,
            before,
            after,
            ..Default::default()
        },
    })
}
pub(crate) async fn prepare(
    app: &Application,
    actor: &Actor,
    name: &str,
    args: &Value,
) -> Result<Plan> {
    let result = locked(app, actor, name, args).await?;
    result.tx.rollback().await?;
    Ok(result.plan)
}
pub(crate) async fn execute(
    app: &Application,
    actor: &Actor,
    name: &str,
    args: &Value,
    expected: &Plan,
    op: Uuid,
) -> std::result::Result<Value, ToolError> {
    let Checked {
        mut tx,
        id,
        plan,
        edit,
    } = locked(app, actor, name, args)
        .await
        .map_err(crate::assistant::map_error)?;
    if plan != *expected || op.is_nil() {
        return Err(ToolError::Conflict);
    }
    let mut result = json!({"note_id":id,"success":true,"verified":true,"operation_id":op});
    if let Some(edit) = edit {
        let mut item = if name == "create_note" {
            insert(&mut tx, actor.id(), edit, "assistant")
                .await
                .map(|row| row.json())
        } else {
            write_article(&mut tx, actor.id(), id, edit, "assistant").await
        }
        .map_err(crate::assistant::map_error)?;
        if let Some(fields) = item.as_object_mut() {
            fields.remove("content");
        }
        result["note_id"] = item["id"].clone();
        result["note"] = item;
    } else {
        let revision = args["expected_revision"]
            .as_i64()
            .ok_or(ToolError::Invalid)?;
        // The plan also compares segment count under the same row lock.
        delete_in(&mut tx, actor.id(), id, revision, None)
            .await
            .map_err(crate::assistant::map_error)?;
        result["revision"] = revision.into();
        result["deleted"] = true.into()
    }
    actor
        .0
        .revalidate(&mut tx)
        .await
        .map_err(|_| ToolError::Denied)?;
    tx.commit().await.map_err(|_| ToolError::Unknown)?;
    Ok(result)
}
