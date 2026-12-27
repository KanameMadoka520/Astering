//! Optional, per-request telemetry. No credential material leaves the
//! authentication path. Observations never confer authority.
use std::cell::Cell;

tokio::task_local! {
    static ACTOR: Cell<Option<i64>>;
}

/// The first authenticated principal of the current HTTP request, if any.
/// Child tasks and later requests on the same thread cannot inherit it.
pub async fn observe<F: Future>(work: F) -> (F::Output, Option<i64>) {
    ACTOR
        .scope(Cell::new(None), async move {
            let response = work.await;
            (response, ACTOR.with(Cell::get))
        })
        .await
}

pub(super) fn verified(id: i64) {
    if id != 0 {
        let _ = ACTOR.try_with(|slot| {
            if slot.get().is_none() {
                slot.set(Some(id));
            }
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    async fn concurrent_callers_and_descendants_have_distinct_activity() {
        let first = observe(async {
            verified(17);
            verified(-12);
            tokio::task::yield_now().await;
            tokio::spawn(async { ACTOR.try_with(Cell::get).is_err() })
                .await
                .unwrap()
        });
        let second = observe(async {
            verified(-18);
            tokio::task::yield_now().await;
        });
        let (a, b) = tokio::join!(first, second);
        assert_eq!(a, (true, Some(17)));
        assert_eq!(b, ((), Some(-18)));
        assert_eq!(observe(async {}).await, ((), None));
    }
}
