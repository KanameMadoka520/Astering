//! No administrator, shared project or service-token access. Each confirmation
//! is scoped to the current human session, revision, owner and operation.
use super::*;
use crate::collaboration::AiUsage;
use serde::Serialize;
use std::time::{Duration, Instant};

mod cleanup;
mod confirmation;
mod disk;
mod inventory;
mod receipts;
pub(super) use confirmation::Storage;
const UNAVAILABLE: Problem =
    Problem::Request(StatusCode::SERVICE_UNAVAILABLE, 0, "storage_unavailable");
const INVALID: Problem = Problem::Request(StatusCode::BAD_REQUEST, 0, "storage_invalid_selection");
const BUDGET: Duration = Duration::from_secs(10);

pub(super) fn routes() -> Router<Application> {
    Router::new()
        .route("/user/storage", get(inventory::summary))
        .route("/user/storage/files", get(inventory::list))
        .route("/user/storage/cleanup/preview", post(cleanup::preview))
        .route("/user/storage/cleanup/execute", post(cleanup::execute))
        .layer(DefaultBodyLimit::max(512 * 1024))
}

async fn checked(
    app: &Application,
    actor: &Actor,
    schema: &str,
    value: Value,
) -> Result<Json<Value>> {
    app.0
        .auth
        .begin_authorized(&actor.0)
        .await?
        .commit()
        .await?;
    Ok(app.envelope(schema, value))
}
