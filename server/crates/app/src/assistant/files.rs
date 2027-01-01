//! Attach exact, sent conversation originals to an authorized task.
use super::*;
use astering_conversations::ChatFile;
use sha2::{Digest, Sha256};

struct Checked {
    tx: crate::access::Tx,
    task: TaskId,
    project: ProjectId,
    revisions: Vec<i64>,
    plan: Plan,
}

async fn checked(
    app: &Application,
    actor: &Actor,
    call: &Call,
    sources: &[ChatFile],
    target: Option<ProjectId>,
) -> ToolResult<Checked> {
    let args = catalog::arguments(call)?;
    let task = TaskId(number(&args, "id")?);
    let ids = args["attachment_ids"]
        .as_array()
        .ok_or(ToolError::Invalid)?;
    if actor.0.is_automation()
        || ids.len() != sources.len()
        || sources.is_empty()
        || !ids.iter().zip(sources).all(|(id, source)| {
            id.as_str().is_some_and(|id| source.matches(&actor.0, id))
                && source.conversation() == sources[0].conversation()
        })
    {
        return Err(ToolError::Denied);
    }
    let mut sorted = (0..sources.len()).collect::<Vec<_>>();
    sorted.sort_unstable_by_key(|i| sources[*i].file_id());
    if sorted
        .windows(2)
        .any(|p| sources[p[0]].file_id() == sources[p[1]].file_id())
    {
        return Err(ToolError::Invalid);
    }
    // The conversation worker has authorized each source. Check object
    // existence before taking project, task and Drive row locks.
    for source in sources {
        crate::drive::chat_images::verify_file(app, source)
            .await
            .map_err(map_error)?;
    }
    let (mut tx, project) = mutations::begin_task(app, actor, task, target)
        .await
        .map_err(map_error)?;
    let task_row = tasks::one(&mut tx, actor, task).await.map_err(map_error)?;
    let mut revisions = vec![0; sources.len()];
    let mut existing = vec![None; sources.len()];
    let mut names = vec![String::new(); sources.len()];
    for i in sorted {
        (revisions[i], existing[i], names[i]) =
            crate::drive::chat_images::file_snapshot(app, &mut tx, actor, task, &sources[i])
                .await
                .map_err(map_error)?;
    }
    let after_files = sources
        .iter()
        .zip(names)
        .map(|(file, name)| {
            json!({"attachment_id":file.attachment_id(),"name":name,
                           "mime":file.mime(),"size":file.size()})
        })
        .collect::<Vec<_>>();
    let mut before_files = after_files.clone();
    for (item, same) in before_files.iter_mut().zip(existing) {
        item["task_attachment_id"] = json!(same);
    }
    let proof = json!({
        "conversation":sources[0].conversation(),
        "files": sources.iter().map(ChatFile::file_id).collect::<Vec<_>>(),
        "revisions":revisions
    });
    let mut after = json!({"id":task,"project_id":project,"attachment_ids":ids,
                           "attachments":after_files,"sharing":"task_readers"});
    if args["request_review"] == true {
        after["request_review"] = true.into();
    }
    let plan = Plan {
        project_ids: vec![project.0],
        units: sources.len() as u32,
        version: format!("{:x}", Sha256::digest(proof.to_string().as_bytes())),
        before: json!({"id":task,"project_id":project,"title":task_row["title"],"attachments":before_files}),
        after,
    };
    Ok(Checked {
        tx,
        task,
        project,
        revisions,
        plan,
    })
}

pub(super) async fn prepare(
    app: &Application,
    principal: &Principal,
    call: &Call,
    sources: &[ChatFile],
) -> ToolResult<Plan> {
    let result = checked(app, &Actor(principal.clone()), call, sources, None).await?;
    result
        .tx
        .rollback()
        .await
        .map_err(|_| ToolError::Unavailable)?;
    Ok(result.plan)
}

pub(super) async fn execute(
    app: &Application,
    principal: &Principal,
    call: &Call,
    sources: &[ChatFile],
    expected: &Plan,
    operation: Uuid,
) -> ToolResult<Value> {
    let [project] = expected.project_ids.as_slice() else {
        return Err(ToolError::Conflict);
    };
    if operation.is_nil() {
        return Err(ToolError::Conflict);
    }
    let actor = Actor(principal.clone());
    let Checked {
        mut tx,
        task,
        project,
        revisions,
        plan,
    } = checked(app, &actor, call, sources, Some(ProjectId(*project))).await?;
    if &plan != expected {
        return Err(ToolError::Conflict);
    }
    let mut rows = Vec::with_capacity(sources.len());
    let mut added = Vec::new();
    for (index, (source, revision)) in sources.iter().zip(revisions).enumerate() {
        let (id, inserted) =
            crate::drive::chat_images::link_file(&mut tx, &actor, task, source, revision)
                .await
                .map_err(map_error)?;
        if inserted {
            added.push(id);
        }
        rows.push(json!({"id":id,"attachment_id":source.attachment_id(),
                         "name":plan.after["attachments"][index]["name"],"inserted":inserted}));
    }
    if !added.is_empty() {
        mutations::sync_task_activity(&mut tx, task)
            .await
            .map_err(map_error)?;
    }
    principal
        .revalidate(&mut tx)
        .await
        .map_err(|_| ToolError::Denied)?;
    tx.commit().await.map_err(|_| ToolError::Unknown)?;
    for attachment in added {
        app.audit(
            &actor,
            crate::access::TaskEvent::Attached {
                task: task.0,
                attachment,
            },
        );
    }
    Ok(
        json!({"task_id":task,"project_id":project,"attachments":rows,"verified":true,"operation_id":operation}),
    )
}
