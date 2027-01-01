//! Domain bridge for Arona. No arbitrary HTTP requests, account selectors or
//! delegated admin authority. The runner persists its operation receipt before
//! execute. Read and write entry points below share the human web user's ACL.
mod background;
mod batch;
mod catalog;
mod files;
mod history;
mod images;
mod lanes;
mod read;
mod teamwork;
#[cfg(test)]
mod tests;
mod write;
use crate::{
    Actor, Application, Problem,
    access::{ProjectId, TaskId, ViewId},
    board,
    collaboration::agent as grants,
    compass, mutations, notes, projects,
    query::Page,
    tasks,
    versions::agent as checkpoints,
    wellness,
};
use astering_conversations::{
    Call, ChatFile, Definition, Effect, Module, Options, Plan, ToolError, Tools, async_trait,
};
use astering_identity::Principal;
use axum::{
    extract::{RawQuery, State},
    http::StatusCode,
};
use serde_json::{Value, json};
use uuid::Uuid;
type ToolResult<T> = std::result::Result<T, ToolError>;
pub(crate) fn map_error(e: Problem) -> ToolError {
    match e {
        Problem::Auth(_)
        | Problem::Request(StatusCode::UNAUTHORIZED | StatusCode::FORBIDDEN, _, _) => {
            ToolError::Denied
        }
        Problem::Request(StatusCode::NOT_FOUND, _, _) => ToolError::Missing,
        Problem::Request(StatusCode::CONFLICT | StatusCode::PRECONDITION_FAILED, _, _) => {
            ToolError::Conflict
        }
        Problem::Request(s, _, _) if s.is_client_error() => ToolError::Invalid,
        _ => ToolError::Unavailable,
    }
}
fn number(args: &Value, key: &str) -> ToolResult<i64> {
    args[key]
        .as_i64()
        .filter(|n| *n > 0)
        .ok_or(ToolError::Invalid)
}
async fn active(app: &Application, actor: &Principal) -> ToolResult<()> {
    let mut db = app
        .0
        .pool
        .acquire()
        .await
        .map_err(|_| ToolError::Unavailable)?;
    actor
        .revalidate(&mut db)
        .await
        .map_err(|_| ToolError::Denied)
}

fn enabled(name: &str) -> bool {
    !matches!(name, "list_comments" | "add_comment") || crate::features::comments()
}

#[async_trait]
impl Tools for Application {
    async fn catalog(&self, actor: &Principal, options: &Options) -> ToolResult<Vec<Definition>> {
        active(self, actor).await?;
        Ok(catalog::TOOLS
            .iter()
            .filter(|tool| enabled(&tool.name) && options.allows(tool))
            .filter(|tool| tool.module != Module::Wellness || !actor.is_automation())
            .filter(|tool| {
                tool.name != "attach_chat_files_to_task"
                    || (self.0.drive.attachments && !actor.is_automation())
            })
            .cloned()
            .collect())
    }
    async fn prepare(&self, actor: &Principal, call: &Call) -> ToolResult<Plan> {
        if !enabled(&call.function.name) || call.function.name == "attach_chat_files_to_task" {
            return Err(ToolError::Denied);
        }
        let args = catalog::arguments(call)?;
        if call.function.name == "find_task_assignees" {
            let (_, project) = tasks::assignees::candidate_scope(
                self,
                &Actor(actor.clone()),
                TaskId(number(&args, "id")?),
            )
            .await
            .map_err(map_error)?;
            return Ok(Plan {
                project_ids: vec![project.0],
                ..Default::default()
            });
        }
        if wellness::agent::writes(&call.function.name) {
            return wellness::agent::prepare(
                self,
                &Actor(actor.clone()),
                &call.function.name,
                &args,
                &[],
            )
            .await;
        }
        if wellness::sleep_agent::writes(&call.function.name) {
            return wellness::sleep_agent::prepare(
                self,
                &Actor(actor.clone()),
                &call.function.name,
                &args,
            )
            .await;
        }
        if batch::writes(&call.function.name) {
            return batch::prepare(self, &Actor(actor.clone()), &call.function.name, &args).await;
        }
        if projects::agent::writes(&call.function.name) {
            return projects::agent::prepare(
                self,
                &Actor(actor.clone()),
                &call.function.name,
                &args,
            )
            .await
            .map_err(map_error);
        }
        if grants::writes(&call.function.name) {
            return grants::prepare(self, &Actor(actor.clone()), &call.function.name, &args)
                .await
                .map_err(map_error);
        }
        if teamwork::writes(&call.function.name) {
            return teamwork::prepare(self, &Actor(actor.clone()), &call.function.name, &args)
                .await
                .map_err(map_error);
        }
        if compass::agent::writes(&call.function.name) {
            active(self, actor).await?;
            return compass::agent::prepare(
                self,
                &Actor(actor.clone()),
                &call.function.name,
                &args,
            )
            .await
            .map_err(map_error);
        }
        if notes::agent::writes(&call.function.name) {
            return notes::agent::prepare(self, &Actor(actor.clone()), &call.function.name, &args)
                .await
                .map_err(map_error);
        }
        if lanes::writes(&call.function.name) {
            return lanes::prepare(self, actor, call, &args).await;
        }
        if checkpoints::writes(&call.function.name) {
            return checkpoints::prepare(self, actor, &call.function.name, &args)
                .await
                .map_err(map_error);
        }
        if !write::mutating(call) {
            return Ok(Plan::default());
        }
        let (tx, plan) = write::locked(self, &Actor(actor.clone()), call, &args).await?;
        // Never hold a row lock during inference or a human review.
        tx.rollback().await.map_err(|_| ToolError::Unavailable)?;
        Ok(plan)
    }
    async fn check_image_destination(&self, actor: &Principal, call: &Call) -> ToolResult<()> {
        background::preflight(self, actor, call).await
    }
    async fn prepare_image(
        &self,
        actor: &Principal,
        call: &Call,
        source: Option<&astering_conversations::ChatImage>,
    ) -> ToolResult<Plan> {
        if background::write(&call.function.name) {
            return background::prepare(self, actor, call, source).await;
        }
        images::prepare(self, actor, call, source).await
    }
    async fn execute_image(
        &self,
        actor: &Principal,
        call: &Call,
        source: Option<&astering_conversations::ChatImage>,
        plan: &Plan,
        op: Uuid,
    ) -> ToolResult<Value> {
        if background::write(&call.function.name) {
            return background::execute(self, actor, call, source, plan, op).await;
        }
        images::execute(self, actor, call, source, plan, op).await
    }
    async fn prepare_chat_files(
        &self,
        principal: &Principal,
        call: &Call,
        sources: &[ChatFile],
    ) -> ToolResult<Plan> {
        files::prepare(self, principal, call, sources).await
    }
    async fn execute_chat_files(
        &self,
        principal: &Principal,
        call: &Call,
        sources: &[ChatFile],
        plan: &Plan,
        op: Uuid,
    ) -> ToolResult<Value> {
        files::execute(self, principal, call, sources, plan, op).await
    }
    async fn prepare_wellness(
        &self,
        actor: &Principal,
        call: &Call,
        sources: &[astering_conversations::ChatImage],
    ) -> ToolResult<Plan> {
        wellness::agent::prepare(
            self,
            &Actor(actor.clone()),
            &call.function.name,
            &catalog::arguments(call)?,
            sources,
        )
        .await
    }
    async fn normalize_wellness_image(
        &self,
        actor: &Principal,
        source: &astering_conversations::ChatImage,
    ) -> ToolResult<Vec<u8>> {
        wellness::agent::normalize(&Actor(actor.clone()), source).await
    }
    async fn execute_wellness(
        &self,
        actor: &Principal,
        call: &Call,
        sources: &[astering_conversations::ChatImage],
        photos: Vec<Vec<u8>>,
        plan: &Plan,
        op: Uuid,
    ) -> ToolResult<Value> {
        wellness::agent::execute(
            self,
            &Actor(actor.clone()),
            &call.function.name,
            &catalog::arguments(call)?,
            (sources, photos),
            plan,
            op,
        )
        .await
    }
    async fn execute(
        &self,
        actor: &Principal,
        call: &Call,
        plan: &Plan,
        op: Uuid,
    ) -> ToolResult<Value> {
        if !enabled(&call.function.name) || call.function.name == "attach_chat_files_to_task" {
            return Err(ToolError::Denied);
        }
        let args = catalog::arguments(call)?;
        if wellness::agent::writes(&call.function.name) {
            return wellness::agent::execute(
                self,
                &Actor(actor.clone()),
                &call.function.name,
                &args,
                (&[], Vec::new()),
                plan,
                op,
            )
            .await;
        }
        if wellness::sleep_agent::writes(&call.function.name) {
            return wellness::sleep_agent::execute(
                self,
                &Actor(actor.clone()),
                &call.function.name,
                &args,
                plan,
                op,
            )
            .await;
        }
        if batch::writes(&call.function.name) {
            return batch::execute(
                self,
                &Actor(actor.clone()),
                &call.function.name,
                &args,
                plan,
                op,
            )
            .await;
        }
        if projects::agent::writes(&call.function.name) {
            return projects::agent::execute(
                self,
                &Actor(actor.clone()),
                &call.function.name,
                &args,
                plan,
                op,
            )
            .await;
        }
        if grants::writes(&call.function.name) {
            return grants::execute(
                self,
                &Actor(actor.clone()),
                &call.function.name,
                &args,
                plan,
                op,
            )
            .await;
        }
        if teamwork::writes(&call.function.name) {
            return teamwork::execute(
                self,
                &Actor(actor.clone()),
                &call.function.name,
                &args,
                plan,
                op,
            )
            .await;
        }
        if compass::agent::writes(&call.function.name) {
            active(self, actor).await?;
            return compass::agent::execute(
                self,
                &Actor(actor.clone()),
                &call.function.name,
                &args,
                plan,
                op,
            )
            .await
            .map_err(map_error);
        }
        if notes::agent::writes(&call.function.name) {
            return notes::agent::execute(
                self,
                &Actor(actor.clone()),
                &call.function.name,
                &args,
                plan,
                op,
            )
            .await;
        }
        if lanes::writes(&call.function.name) {
            return lanes::execute(self, actor, call, args, plan, op).await;
        }
        if checkpoints::writes(&call.function.name) {
            return checkpoints::commit(self, actor, &call.function.name, args, plan, op)
                .await
                .map_err(map_error);
        }
        if write::mutating(call) {
            return write::execute(self, &Actor(actor.clone()), call, args, plan, op).await;
        }
        read_authorized(self, actor, &call.function.name, args, &plan.project_ids).await
    }
    async fn history_access(
        &self,
        actor: &Principal,
        options: &Options,
        rows: &[astering_conversations::HistoricalResult<'_>],
    ) -> ToolResult<Vec<bool>> {
        history::visible(self, actor, options, rows).await
    }
}
async fn read_authorized(
    app: &Application,
    actor: &Principal,
    name: &str,
    args: Value,
    project_ids: &[i64],
) -> ToolResult<Value> {
    active(app, actor).await?;
    let answer = if projects::agent::reads(name) {
        projects::agent::inspect(app, &Actor(actor.clone()), name, &args)
            .await
            .map_err(map_error)?
    } else if grants::reads(name) {
        grants::inspect(
            app,
            &Actor(actor.clone()),
            name,
            &args,
            read::parameters(&args, true),
        )
        .await
        .map_err(map_error)?
    } else if compass::agent::reads(name) {
        compass::agent::inspect(
            app,
            &Actor(actor.clone()),
            name,
            &args,
            read::parameters(&args, false),
        )
        .await
        .map_err(map_error)?
    } else if wellness::agent::reads(name) {
        wellness::agent::inspect(app, &Actor(actor.clone()), name, &args)
            .await
            .map_err(map_error)?
    } else if name == "list_wellness_sleep" {
        wellness::sleep_agent::inspect(app, &Actor(actor.clone()), name, &args)
            .await
            .map_err(map_error)?
    } else if matches!(
        name,
        "list_wellness_reviews" | "get_wellness_review" | "get_wellness_report_data"
    ) {
        wellness::reviews::inspect(app, &Actor(actor.clone()), name, &args)
            .await
            .map_err(map_error)?
    } else if notes::agent::reads(name) {
        notes::agent::inspect(app, &Actor(actor.clone()), name, &args)
            .await
            .map_err(map_error)?
    } else if lanes::reads(name) {
        lanes::inspect(app, actor, name, &args).await?
    } else if name == "get_project_background" {
        background::inspect(app, actor, &args).await?
    } else if name == "get_task_description_layout" {
        images::inspect(app, actor, &args).await?
    } else if name == "find_task_assignees" {
        let [project] = project_ids else {
            return Err(ToolError::Denied);
        };
        tasks::assignees::candidates(
            app,
            &Actor(actor.clone()),
            TaskId(number(&args, "id")?),
            ProjectId(*project),
            args["query"].as_str().ok_or(ToolError::Invalid)?,
        )
        .await
        .map_err(map_error)?
    } else if checkpoints::reads(name) {
        checkpoints::inspect(app, actor, name, &args)
            .await
            .map_err(map_error)?
    } else {
        read::execute(app, Actor(actor.clone()), name, &args).await?
    };
    active(app, actor).await?;
    Ok(answer)
}
