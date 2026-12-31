//! Long analyses outlive one HTTP response. The journal operation receipt
//! remains the cross-process dispatch guard. This local slot contains only a
//! request identity, counters, and a short-lived success ID or public error.
use super::{comments::Analyze, *};
use std::{
    collections::HashMap,
    sync::Mutex,
    time::{Duration, Instant},
};
use tokio::sync::watch;

type Output = (StatusCode, Json<Value>);

#[derive(Clone)]
enum Status {
    Working(&'static str, usize, usize),
    Finished(
        Instant,
        std::result::Result<Output, (StatusCode, u32, &'static str)>,
    ),
}

struct Run {
    input: Analyze,
    status: watch::Receiver<Status>,
}

#[derive(Default)]
pub(crate) struct Runs(Mutex<HashMap<(i64, i64), Run>>);

impl Runs {
    fn join(
        &self,
        app: &Application,
        actor: &Actor,
        id: i64,
        input: Analyze,
    ) -> Result<watch::Receiver<Status>> {
        let mut runs = self.0.lock().unwrap_or_else(|e| e.into_inner());
        runs.retain(|_, r| match &*r.status.borrow() {
            Status::Working(..) => r.status.has_changed().is_ok(),
            // A success must be replayed against the durable comment. The
            // author can delete it before a delayed poll reaches this server.
            Status::Finished(_, Ok(_)) => false,
            Status::Finished(when, Err(_)) => when.elapsed() < Duration::from_secs(120),
        });
        let index = (actor.id(), id);
        if let Some(run) = runs.get(&index) {
            if run.input == input {
                return Ok(run.status.clone());
            }
            if run.input.client_id == input.client_id {
                return Err(Problem::conflict());
            }
            if matches!(*run.status.borrow(), Status::Working(..)) {
                return Err(Problem::Request(
                    StatusCode::TOO_MANY_REQUESTS,
                    0,
                    "wellness_busy",
                ));
            }
        }
        let (sender, status) = watch::channel(Status::Working("reading", 0, 0));
        runs.insert(
            index,
            Run {
                input: input.clone(),
                status: status.clone(),
            },
        );
        let worker = app.clone();
        let caller = Actor(actor.0.clone());
        app.0.in_flight.spawn(async move {
            let stopping=worker.0.stopping.clone();
            let work=comments::produce(worker,caller,id,input,|phase,n,total|{
                sender.send_replace(Status::Working(phase,n,total));
            });
            let result=tokio::select! {
                result=work=>result,
                _=stopping.cancelled()=>Err(Problem::Request(StatusCode::SERVICE_UNAVAILABLE,0,"wellness_model_failed")),
            };
            let receipt=result.map_err(|e|match e {
                Problem::Request(status,code,msg)=>(status,code,msg),
                Problem::Auth(_)=>(StatusCode::FORBIDDEN,0,"wellness_settings_changed"),
            });
            sender.send_replace(Status::Finished(Instant::now(),receipt));
        });
        Ok(status)
    }
}

async fn check(app: &Application, actor: &Actor, id: i64, revision: i64) -> Result<()> {
    let mut tx = begin(app, actor).await?;
    if access(&mut tx, actor.id(), id, true).await?.1 != revision {
        return Err(Problem::conflict());
    }
    tx.commit().await?;
    Ok(())
}

pub(super) async fn serve(
    app: Application,
    actor: Actor,
    id: i64,
    mut input: Analyze,
) -> Result<Output> {
    input.client_id = client_id(&input.client_id)?;
    if !matches!(input.language.as_str(), "zh" | "en")
        || input.model_binding.as_ref().is_none_or(|v| v.len() != 64)
    {
        return Err(Problem::invalid());
    }
    let revision = input.revision;
    check(&app, &actor, id, revision).await?;
    let mut status = app.0.meal_runs.join(&app, &actor, id, input)?;
    // No DB lock or connection is retained during the wait. Reauthorize
    // even a read of progress after a friend revokes a journal grant.
    if let Ok(Err(_)) = tokio::time::timeout(
        Duration::from_secs(6),
        status.wait_for(|s| matches!(s, Status::Finished(..))),
    )
    .await
    {
        return Err(Problem::Request(
            StatusCode::BAD_GATEWAY,
            0,
            "wellness_model_failed",
        ));
    }
    check(&app, &actor, id, revision).await?;
    match status.borrow().clone() {
        Status::Working(phase, processed, total) => Ok((
            StatusCode::ACCEPTED,
            Json(json!({
                "phase":phase,"processed":processed,"total":total
            })),
        )),
        Status::Finished(_, result) => {
            result.map_err(|(status, code, msg)| Problem::Request(status, code, msg))
        }
    }
}
