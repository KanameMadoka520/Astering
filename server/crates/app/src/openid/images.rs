//! Profile pictures are optional. A picture may be suggested by an untrusted
//! tenant user, so never send credentials, follow redirects, or repurpose the
//! IdP's permission for arbitrary internal GETs.
use super::{AuthError, UNAVAILABLE, checked_get, private};
use crate::{Application, Shared};
use astering_identity::openid::Picture;
use std::sync::{Arc, Weak};
use tokio::sync::mpsc;

pub(super) type Sender = mpsc::Sender<Picture>;
pub(crate) struct Pending {
    queue: mpsc::Receiver<Picture>,
    private: Option<Arc<private::Pin>>,
}

pub(super) fn channel(pin: Option<Arc<private::Pin>>) -> (Sender, Pending) {
    let (sender, queue) = mpsc::channel(24);
    (
        sender,
        Pending {
            queue,
            private: pin,
        },
    )
}

impl Pending {
    pub(crate) fn listen(mut self, app: Weak<Shared>) {
        tokio::spawn(async move {
            while let Some(picture) = self.queue.recv().await {
                let Some(shared) = app.upgrade() else { break };
                let app = Application(shared);
                if self.accept(&app, &picture).await.is_err() {
                    tracing::warn!("OpenID profile image update declined or failed");
                }
            }
        });
    }

    async fn accept(&self, app: &Application, picture: &Picture) -> Result<(), AuthError> {
        if picture.url.is_none() {
            sqlx::query(
                "UPDATE users SET avatar_provider='default',updated=clock_timestamp()
                WHERE id=$1 AND issuer=$2 AND subject=$3 AND updated=$4
                AND status=0 AND COALESCE(bot_owner_id,0)=0 AND avatar_provider='openid'",
            )
            .bind(picture.uid)
            .bind(&picture.issuer)
            .bind(&picture.subject)
            .bind(picture.updated)
            .execute(&app.0.pool)
            .await?;
            return Ok(());
        }
        let current: bool = sqlx::query_scalar(
            "SELECT EXISTS(SELECT FROM users
            WHERE id=$1 AND issuer=$2 AND subject=$3 AND updated=$4
            AND status=0 AND COALESCE(bot_owner_id,0)=0
            AND (COALESCE(avatar_provider,'') IN ('','default','openid')
                 OR ($5 AND avatar_provider='initials' AND COALESCE(avatar_file_id,0)=0)))",
        )
        .bind(picture.uid)
        .bind(&picture.issuer)
        .bind(&picture.subject)
        .bind(picture.updated)
        .bind(picture.first_login)
        .fetch_one(&app.0.pool)
        .await?;
        if !current {
            return Ok(());
        }
        let bytes = tokio::time::timeout(crate::config::outgoing(8), self.download(picture))
            .await
            .map_err(|_| UNAVAILABLE)??;
        app.openid_avatar(picture, &bytes)
            .await
            .map_err(|_| UNAVAILABLE)
    }

    async fn download(&self, picture: &Picture) -> Result<Vec<u8>, AuthError> {
        let url = picture.url.as_ref().ok_or(UNAVAILABLE)?;
        let builder = if let Some(pin) = self.private.as_ref()
            && pin.owns(&picture.provider, url)?
        {
            pin.image(url)?
        } else {
            checked_get(url.clone()).await.map_err(|_| UNAVAILABLE)?
        };
        const LIMIT: usize = 2 * 1024 * 1024;
        let mut response = builder.send().await.map_err(|_| UNAVAILABLE)?;
        if !response.status().is_success()
            || response
                .content_length()
                .is_some_and(|size| size > LIMIT as u64)
            || !response
                .headers()
                .get(reqwest::header::CONTENT_TYPE)
                .and_then(|v| v.to_str().ok())
                .and_then(|v| v.split(';').next())
                .is_some_and(|mime| {
                    matches!(
                        mime,
                        "image/png" | "image/jpeg" | "image/webp" | "image/gif"
                    )
                })
        {
            return Err(UNAVAILABLE);
        }
        let mut result = Vec::new();
        while let Some(chunk) = response.chunk().await.map_err(|_| UNAVAILABLE)? {
            if result.len() + chunk.len() > LIMIT {
                return Err(UNAVAILABLE);
            }
            result.extend_from_slice(&chunk);
        }
        Ok(result)
    }
}
