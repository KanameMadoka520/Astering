//! Call after account removal is committed. Never release an executing lease
//! manually: the worker still holds an Arc and may be finishing a write.
use super::*;
impl Live {
    pub(crate) async fn drain_account(&self, owner: Owner) -> Result<()> {
        let deadline = Instant::now() + Duration::from_secs(3);
        loop {
            let running: Vec<_> = self
                .slots
                .lock()
                .iter()
                .filter(|((id, _), _)| *id == owner.0)
                .map(|(_, slot)| slot.cancel.clone())
                .collect();
            if running.is_empty() {
                return Ok(());
            }
            for task in running {
                task.cancel();
            }
            if Instant::now() >= deadline {
                return Err(Error::Busy);
            }
            tokio::time::sleep(Duration::from_millis(30)).await;
        }
    }
}
