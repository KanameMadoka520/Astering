//! Keep the .81 connectivity check separate from new deployment readiness.
//! Collapse concurrent probes, including a failure, for at most one second.
use super::*;
use axum::http::StatusCode;
use tokio::{
    sync::Mutex,
    time::{Instant, timeout},
};

#[derive(Default)]
pub(crate) struct Probe {
    connectivity: Cached,
    service: Cached,
}

#[derive(Default)]
struct Cached(Mutex<Option<(Instant, bool)>>);

impl Cached {
    async fn test(&self, pool: &PgPool, operation: impl Future<Output = bool>) -> bool {
        if pool.is_closed() {
            return false;
        }
        let mut last = self.0.lock().await;
        if let Some((at, ok)) = *last
            && at.elapsed() < Duration::from_secs(1)
        {
            return ok;
        }
        let ready = timeout(Duration::from_secs(2), operation)
            .await
            .unwrap_or(false);
        *last = Some((Instant::now(), ready));
        ready
    }
}

impl Probe {
    pub(crate) async fn database(&self, pool: &PgPool) -> bool {
        self.connectivity
            .test(pool, async {
                matches!(
                    sqlx::query_scalar::<_, i32>("SELECT 1")
                        .fetch_one(pool)
                        .await,
                    Ok(1)
                )
            })
            .await
    }
}

pub(super) async fn ready(State(app): State<Application>) -> StatusCode {
    let pool = &app.0.pool;
    if app
        .0
        .readiness
        .service
        .test(pool, schema::serving(pool))
        .await
    {
        StatusCode::OK
    } else {
        StatusCode::SERVICE_UNAVAILABLE
    }
}

pub(super) async fn check(State(app): State<Application>) -> Result<Json<Value>> {
    if !app.0.readiness.database(&app.0.pool).await {
        return Err(Problem::Request(
            axum::http::StatusCode::INTERNAL_SERVER_ERROR,
            0,
            "Internal server error",
        ));
    }
    Ok(app.envelope("HealthBodyBody", app.0.auth.openid_health()))
}
