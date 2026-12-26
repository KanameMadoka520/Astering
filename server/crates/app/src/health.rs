//! A public readiness check should not create a burst of database connections.
//! Collapse concurrent probes, including a failure, for at most one second.
use super::*;
use tokio::{
    sync::Mutex,
    time::{Instant, timeout},
};

#[derive(Default)]
pub(crate) struct Probe(Mutex<Option<(Instant, bool)>>);

impl Probe {
    pub(crate) async fn database(&self, pool: &PgPool) -> bool {
        if pool.is_closed() {
            return false;
        }
        let mut last = self.0.lock().await;
        if let Some((at, ok)) = *last
            && at.elapsed() < Duration::from_secs(1)
        {
            return ok;
        }
        let ready = matches!(
            timeout(
                Duration::from_secs(2),
                sqlx::query_scalar::<_, i32>("SELECT 1").fetch_one(pool)
            )
            .await,
            Ok(Ok(1))
        );
        *last = Some((Instant::now(), ready));
        ready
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
