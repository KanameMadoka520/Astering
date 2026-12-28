//! Bound file I/O and waiting separately. Waiting holds no database guard,
//! account lock, or blocking thread. Never queue work that has already started.
use crate::{Error, Result};
use std::{sync::Arc, time::Duration};
use tokio::sync::{OwnedSemaphorePermit, Semaphore, TryAcquireError};

pub(crate) struct Lane {
    active: Arc<Semaphore>,
    waiting: Semaphore,
}

impl Lane {
    pub fn new(active: usize, waiting: usize) -> Self {
        Self {
            active: Arc::new(Semaphore::new(active)),
            waiting: Semaphore::new(waiting),
        }
    }

    /// The common case allocates no queue entry or timer. A page may need
    /// settings, conversation history and several resources at the same time.
    /// Give that burst bounded FIFO backpressure before reporting Busy.
    pub async fn enter(&self) -> Result<OwnedSemaphorePermit> {
        match self.try_now() {
            Ok(permit) => return Ok(permit),
            Err(TryAcquireError::Closed) => return Err(Error::Busy),
            Err(TryAcquireError::NoPermits) => {}
        }
        let _waiting = self.waiting.try_acquire().map_err(|_| Error::Busy)?;
        tokio::time::timeout(Duration::from_secs(2), self.reserve())
            .await
            .map_err(|_| Error::Busy)?
            .map_err(|_| Error::Busy)
    }

    /// Automation requests can only come from the bounded internal runner.
    /// Their durable claim precedes the provider check and the turn write.
    #[cfg(feature = "http")]
    pub async fn for_actor(
        &self,
        actor: &astering_identity::Principal,
    ) -> Result<OwnedSemaphorePermit> {
        if actor.is_automation() {
            self.reserve().await.map_err(|_| Error::Busy)
        } else {
            self.enter().await
        }
    }

    /// Already-admitted workers wait in the same FIFO as foreground work.
    /// Their lifetime and concurrency are bounded by the owning task.
    pub async fn reserve(
        &self,
    ) -> std::result::Result<OwnedSemaphorePermit, tokio::sync::AcquireError> {
        self.active.clone().acquire_owned().await
    }

    pub fn try_now(&self) -> std::result::Result<OwnedSemaphorePermit, TryAcquireError> {
        self.active.clone().try_acquire_owned()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{
        future::Future,
        pin::Pin,
        task::{Context, Poll, Waker},
    };

    fn poll<F: Future>(f: Pin<&mut F>) -> Poll<F::Output> {
        f.poll(&mut Context::from_waker(Waker::noop()))
    }

    #[tokio::test]
    async fn bounded_queue_releases_cancelled_waiters_and_honours_fifo() {
        let lane = Lane::new(1, 1);
        let held = lane.enter().await.unwrap();
        {
            let mut first = std::pin::pin!(lane.enter());
            assert!(poll(first.as_mut()).is_pending());
            assert!(matches!(lane.enter().await, Err(Error::Busy)));
        }
        let mut next = std::pin::pin!(lane.enter());
        assert!(poll(next.as_mut()).is_pending());
        let mut receipt = std::pin::pin!(lane.reserve());
        assert!(poll(receipt.as_mut()).is_pending());
        drop(held);
        assert!(poll(receipt.as_mut()).is_pending());
        let active = next.await.unwrap();
        assert!(lane.try_now().is_err());
        drop(active);
        drop(receipt.await.unwrap());
        assert!(lane.enter().await.is_ok());
    }

    #[tokio::test]
    async fn media_does_not_queue_and_closed_lanes_cannot_dispatch() {
        let lane = Lane::new(1, 0);
        let held = lane.enter().await.unwrap();
        assert!(matches!(lane.enter().await, Err(Error::Busy)));
        drop(held);
        lane.active.close();
        assert!(matches!(lane.enter().await, Err(Error::Busy)));
    }
}
