//! Drive-backed chat files use the exact same object names and commit guards
//! as the drive API. Only the encrypted conversation and legacy blobs are local.
use super::{BUSY, Bucket, Uploaded};
use crate::{Problem, Result, drive::Store};
use astering_conversations::{Directory, DriveStorage, Error, PendingDriveUpload};
use reqwest::StatusCode;
use std::{
    io::{Seek, Write},
    sync::Arc,
    time::Duration,
};

struct ChatStorage(Arc<Bucket>);

impl Store {
    pub(crate) fn bind_conversations(
        &self,
        directory: &mut Directory,
    ) -> std::result::Result<(), &'static str> {
        if let Some(bucket) = &self.remote {
            directory
                .drive_storage(ChatStorage(bucket.clone()))
                .map_err(|_| "Cannot configure conversation storage")?;
        }
        Ok(())
    }
}

// The directory invokes these operations on a bounded blocking worker. In
// particular, a failed request must not be retried against a local numeric file.
fn transfer<T>(operation: impl Future<Output = Result<T>>) -> astering_conversations::Result<T> {
    tokio::runtime::Handle::current().block_on(async {
        tokio::time::timeout(Duration::from_secs(60), operation)
            .await
            .map_err(|_| Error::Busy)?
            .map_err(|e| match e {
                Problem::Request(StatusCode::NOT_FOUND, ..) => Error::Missing,
                _ => Error::Storage,
            })
    })
}

impl DriveStorage for ChatStorage {
    fn read(&self, id: i64, size: i64) -> astering_conversations::Result<Vec<u8>> {
        transfer(async {
            let _slot = self.0.transfers.acquire().await.map_err(|_| BUSY)?;
            let mut reply = self.0.get_original(id, size).await?;
            let limit = usize::try_from(size).map_err(|_| BUSY)?;
            let mut data = Vec::with_capacity(limit);
            while let Some(chunk) = reply.chunk().await.map_err(|_| BUSY)? {
                if chunk.len() > limit - data.len() {
                    return Err(BUSY);
                }
                data.extend_from_slice(&chunk);
            }
            if data.len() != limit {
                return Err(BUSY);
            }
            Ok(data)
        })
    }

    fn stage(
        &self,
        id: i64,
        bytes: &[u8],
    ) -> astering_conversations::Result<Box<dyn PendingDriveUpload>> {
        // The signed PUT uses a seekable source. An unnamed staging file cannot
        // be mistaken for an original by local recovery or migration tools.
        let mut file = tempfile::tempfile_in(self.0.staging.path()).map_err(|_| Error::Storage)?;
        file.write_all(bytes).map_err(|_| Error::Storage)?;
        file.rewind().map_err(|_| Error::Storage)?;
        let upload = transfer(async {
            let _slot = self.0.transfers.acquire().await.map_err(|_| BUSY)?;
            self.0.put_original(id, file, bytes.len() as i64).await
        })?;
        Ok(Box::new(upload))
    }
}

impl PendingDriveUpload for Uploaded {
    fn keep(&mut self) {
        Self::keep(self);
    }
}
