//! Both identity providers submit best-effort avatar updates after completing
//! sign-in. Finish accepted work before closing PostgreSQL, including work
//! queued by an HTTP handler that was still running when SIGTERM arrived.
use super::{Application, Shared};
use std::sync::{Arc, Weak};
use tokio::sync::mpsc::Receiver;
use tokio_util::sync::CancellationToken;

pub(crate) struct ProfileUpdates {
    app: Weak<Shared>,
    closing: CancellationToken,
}

impl Application {
    pub(super) fn profile_updates(&self) -> ProfileUpdates {
        ProfileUpdates {
            app: Arc::downgrade(&self.0),
            closing: self.0.finish_profiles.clone(),
        }
    }
}

impl ProfileUpdates {
    pub(crate) async fn next<T>(&self, queue: &mut Receiver<T>) -> Option<(Application, T)> {
        let item = receive(queue, &self.closing).await?;
        // Never hold the sender alive while waiting for the next update.
        Some((Application(self.app.upgrade()?), item))
    }
}

async fn receive<T>(queue: &mut Receiver<T>, closing: &CancellationToken) -> Option<T> {
    tokio::select! {
        biased;
        _ = closing.cancelled(), if !queue.is_closed() => {
            // The application owns the senders until after the workers exit.
            // Close admission, then keep reading previously accepted items.
            queue.close();
            queue.recv().await
        }
        item = queue.recv() => item,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::{
        sync::mpsc,
        time::{Duration, timeout},
    };

    #[tokio::test]
    async fn drain_accepted_in_order_without_dropping_the_sender() {
        let (sender, mut queue) = mpsc::channel(3);
        let closing = CancellationToken::new();
        sender.try_send(1).unwrap();
        sender.try_send(2).unwrap();
        closing.cancel();
        assert_eq!(receive(&mut queue, &closing).await, Some(1));
        assert!(sender.is_closed());
        assert_eq!(receive(&mut queue, &closing).await, Some(2));
        assert_eq!(receive(&mut queue, &closing).await, None);
    }

    #[tokio::test]
    async fn the_idle_listener_wakes_at_shutdown() {
        let (sender, mut queue) = mpsc::channel::<u8>(1);
        let closing = CancellationToken::new();
        let end = closing.clone();
        let waiting = tokio::spawn(async move { receive(&mut queue, &end).await });
        tokio::task::yield_now().await;
        closing.cancel();
        assert_eq!(
            timeout(Duration::from_secs(2), waiting)
                .await
                .unwrap()
                .unwrap(),
            None
        );
        assert!(sender.is_closed());
    }
}
