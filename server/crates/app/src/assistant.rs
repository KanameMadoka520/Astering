//! Domain bridge for Arona. No arbitrary HTTP requests, account selectors or
//! delegated admin authority. The runner persists its operation receipt before
//! execute. Read and write entry points below share the human web user's ACL.
mod background;
mod batch;
mod catalog;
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
};
use astering_conversations::{
    Call, Definition, Effect, Module, Options, Plan, ToolError, Tools, async_trait,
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
            .cloned()
            .collect())
    }
    async fn prepare(&self, actor: &Principal, call: &Call) -> ToolResult<Plan> {
        if !enabled(&call.function.name) {
            return Err(ToolError::Denied);
        }
        let args = catalog::arguments(call)?;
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
    async fn execute(
        &self,
        actor: &Principal,
        call: &Call,
        plan: &Plan,
        op: Uuid,
    ) -> ToolResult<Value> {
        if !enabled(&call.function.name) {
            return Err(ToolError::Denied);
        }
        let args = catalog::arguments(call)?;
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
        active(self, actor).await?;
        let answer = if projects::agent::reads(&call.function.name) {
            projects::agent::inspect(self, &Actor(actor.clone()), &call.function.name, &args)
                .await
                .map_err(map_error)?
        } else if grants::reads(&call.function.name) {
            grants::inspect(
                self,
                &Actor(actor.clone()),
                &call.function.name,
                &args,
                read::parameters(&args, true),
            )
            .await
            .map_err(map_error)?
        } else if compass::agent::reads(&call.function.name) {
            compass::agent::inspect(
                self,
                &Actor(actor.clone()),
                &call.function.name,
                &args,
                read::parameters(&args, false),
            )
            .await
            .map_err(map_error)?
        } else if notes::agent::reads(&call.function.name) {
            notes::agent::inspect(self, &Actor(actor.clone()), &call.function.name, &args)
                .await
                .map_err(map_error)?
        } else if lanes::reads(&call.function.name) {
            lanes::inspect(self, actor, &call.function.name, &args).await?
        } else if call.function.name == "get_project_background" {
            background::inspect(self, actor, &args).await?
        } else if call.function.name == "get_task_description_layout" {
            images::inspect(self, actor, &args).await?
        } else if checkpoints::reads(&call.function.name) {
            checkpoints::inspect(self, actor, &call.function.name, &args)
                .await
                .map_err(map_error)?
        } else {
            read::execute(self, Actor(actor.clone()), &call.function.name, &args).await?
        };
        active(self, actor).await?;
        Ok(answer)
    }
}
