//! Background writes are scoped to a confirmed project or an explicit
//! Drive-only save. Model arguments can reference only verified provenance.
use super::*;
use crate::{access::Tx, drive::chat_images};
use astering_conversations::ChatImage;
use base64::{Engine as _, engine::general_purpose::STANDARD};
use sha2::{Digest, Sha256};

pub(super) fn write(name: &str) -> bool {
    matches!(
        name,
        "set_project_background" | "clear_project_background" | "save_chat_image_to_drive"
    )
}

pub(super) async fn inspect(
    app: &Application,
    principal: &Principal,
    args: &Value,
) -> ToolResult<Value> {
    if !app.0.drive.backgrounds_enabled() {
        return Err(ToolError::Denied);
    }
    let project = ProjectId(number(args, "project_id")?);
    let actor = Actor(principal.clone());
    let (mut tx, access) = app.snapshot(&actor).await.map_err(map_error)?;
    access.permission(project).map_err(map_error)?;
    let result = chat_images::status(&mut tx, &actor, project)
        .await
        .map_err(map_error)?;
    tx.commit().await.map_err(|_| ToolError::Unavailable)?;
    Ok(result)
}

async fn destination(
    app: &Application,
    actor: &Actor,
    call: &Call,
    args: &Value,
) -> ToolResult<(Tx, Option<ProjectId>)> {
    if actor.0.is_automation() || !write(&call.function.name) {
        return Err(ToolError::Denied);
    }
    if call.function.name == "save_chat_image_to_drive" {
        return Ok((
            app.0
                .auth
                .begin_authorized(&actor.0)
                .await
                .map_err(|_| ToolError::Denied)?,
            None,
        ));
    }
    if !app.0.drive.backgrounds_enabled()
        || call.function.name == "set_project_background" && !app.0.drive.background_upload
    {
        return Err(ToolError::Denied);
    }
    let project = ProjectId(number(args, "project_id")?);
    let tx = app.write(actor, project).await.map_err(map_error)?;
    Ok((tx, Some(project)))
}

pub(super) async fn preflight(
    app: &Application,
    principal: &Principal,
    call: &Call,
) -> ToolResult<()> {
    let args = catalog::arguments(call)?;
    let (tx, _) = destination(app, &Actor(principal.clone()), call, &args).await?;
    tx.rollback().await.map_err(|_| ToolError::Unavailable)
}

struct Checked {
    tx: Tx,
    plan: Plan,
    project: Option<ProjectId>,
    revision: i64,
}
async fn locked(
    app: &Application,
    actor: &Actor,
    call: &Call,
    source: Option<&ChatImage>,
) -> ToolResult<Checked> {
    let args = catalog::arguments(call)?;
    if source.is_some() != (call.function.name != "clear_project_background") {
        return Err(ToolError::Denied);
    }
    let (mut tx, project) = destination(app, actor, call, &args).await?;
    let mut before = json!({});
    let mut after = json!({"request_review":args["request_review"]==true});
    let mut previous = 0;
    if let Some(id) = project {
        let (title, file) = sqlx::query_as::<_, (String, i64)>(
            "SELECT title,COALESCE(background_file_id,0) FROM projects WHERE id=$1",
        )
        .bind(id)
        .fetch_one(&mut *tx)
        .await
        .map_err(|_| ToolError::Unavailable)?;
        previous = file;
        before = json!({"project_id":id,"project_title":title,"has_background":file>0});
        after["has_background"] = source.is_some().into();
    }
    let mut revision = 0;
    if let Some(picture) = source {
        let id = args["source_id"].as_str().ok_or(ToolError::Invalid)?;
        let (kind, host, name) = picture.provenance(&actor.0, id).ok_or(ToolError::Denied)?;
        let (width, height) = picture.dimensions().ok_or(ToolError::Invalid)?;
        revision = chat_images::source_revision(app, &mut tx, actor, picture)
            .await
            .map_err(map_error)?;
        after["source_id"] = id.into();
        after["content_id"] = picture.content_id().into();
        after["source"] = kind.into();
        after["host"] = host.into();
        after["file_name"] = name.into();
        after["size"] = picture.size().into();
        after["mime"] = picture.mime().into();
        after["width"] = width.into();
        after["height"] = height.into();
        after["reused"] = (picture.file_id() > 0).into();
    }
    let binding = json!([
        actor.id(),
        call.function.name,
        previous,
        source.map(ChatImage::file_id),
        revision,
        before,
        after,
        args
    ]);
    let version = format!("{:x}", Sha256::digest(binding.to_string().as_bytes()));
    if let Some(preview) = source.and_then(ChatImage::preview_jpeg) {
        after["preview_jpeg"] = STANDARD.encode(preview).into();
    }
    if let Some(preview) = source.and_then(ChatImage::preview_gif) {
        after["preview_gif"] = STANDARD.encode(preview).into();
    }
    let plan = Plan {
        project_ids: project.iter().map(|p| p.0).collect(),
        version,
        before,
        after,
        units: 1,
    };
    Ok(Checked {
        tx,
        project,
        plan,
        revision,
    })
}

pub(super) async fn prepare(
    app: &Application,
    principal: &Principal,
    call: &Call,
    source: Option<&ChatImage>,
) -> ToolResult<Plan> {
    let checked = locked(app, &Actor(principal.clone()), call, source).await?;
    checked
        .tx
        .rollback()
        .await
        .map_err(|_| ToolError::Unavailable)?;
    Ok(checked.plan)
}

pub(super) async fn execute(
    app: &Application,
    principal: &Principal,
    call: &Call,
    source: Option<&ChatImage>,
    expected: &Plan,
    op: Uuid,
) -> ToolResult<Value> {
    if op.is_nil() {
        return Err(ToolError::Conflict);
    }
    let actor = Actor(principal.clone());
    // File creation and fsync precede SQL locks. A prepared import rolls back
    // on all early returns, including changed permissions and stale reviews.
    let import = if let Some(source) = source.filter(|s| s.file_id() == 0) {
        let args = catalog::arguments(call)?;
        let (_, _, name) = source
            .provenance(
                principal,
                args["source_id"].as_str().ok_or(ToolError::Invalid)?,
            )
            .ok_or(ToolError::Denied)?;
        Some(
            chat_images::stage(app, source, name)
                .await
                .map_err(map_error)?,
        )
    } else {
        None
    };
    let Checked {
        mut tx,
        project,
        plan,
        revision,
    } = locked(app, &actor, call, source).await?;
    if plan != *expected {
        return Err(ToolError::Conflict);
    }
    let mut result = json!({"verified":true,"preserved_original":true,"operation_id":op});
    let mut id = 0;
    if let Some(source) = source {
        let (file, name) = chat_images::save(
            &mut tx,
            &actor,
            source,
            revision,
            import.as_ref(),
            project.is_some(),
        )
        .await
        .map_err(map_error)?;
        id = file;
        result["drive_file_id"] = file.into();
        result["file_name"] = name.into();
        result["source_id"] = plan.after["source_id"].clone();
        result["content_id"] = source.content_id().into();
        result["reused"] = (source.file_id() > 0).into();
    }
    if let Some(project) = project {
        chat_images::set(&mut tx, project, id, source)
            .await
            .map_err(map_error)?;
        result["project_id"] = json!(project);
        result["has_background"] = (id > 0).into();
    }
    if let Some(stage) = import {
        stage.commit(tx).await.map_err(|_| ToolError::Unknown)?;
    } else {
        tx.commit().await.map_err(|_| ToolError::Unknown)?;
    }
    Ok(result)
}
