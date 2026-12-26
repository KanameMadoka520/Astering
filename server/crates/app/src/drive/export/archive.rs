//! Compression and ordinary file I/O run off Tokio's scheduler. The bounded
//! channel applies backpressure to the DB reader, including for large notes.
use super::*;
use std::io::{self, Write};
use tokio::{sync::mpsc, task::JoinHandle};
use zip::{CompressionMethod, ZipWriter, write::SimpleFileOptions};

enum Part {
    Entry(String),
    Json(Value),
    Bytes(&'static [u8]),
    File(i64, std::fs::File),
}
pub(super) struct Archive {
    sender: mpsc::Sender<Part>,
    handle: JoinHandle<io::Result<u64>>,
}
impl Archive {
    pub(super) async fn new(file: &blob::Pending) -> Result<Self> {
        let output = file.writer().await?;
        let (sender, mut rx) = mpsc::channel(4);
        let handle = tokio::task::spawn_blocking(move || {
            let mut zip = ZipWriter::new(std::io::BufWriter::new(output));
            let options =
                SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);
            while let Some(part) = rx.blocking_recv() {
                match part {
                    Part::Entry(name) => zip.start_file(name, options)?,
                    Part::Json(value) => serde_json::to_writer(&mut zip, &value)?,
                    Part::Bytes(b) => zip.write_all(b)?,
                    Part::File(id, mut source) => {
                        zip.start_file(
                            format!("files/{id}"),
                            options
                                .compression_method(CompressionMethod::Stored)
                                .large_file(true),
                        )?;
                        io::copy(&mut source, &mut zip)?;
                    }
                }
            }
            let mut f = zip.finish()?;
            f.flush()?;
            Ok(f.get_ref().metadata()?.len())
        });
        Ok(Self { sender, handle })
    }
    async fn part(&self, p: Part) -> Result<()> {
        self.sender.send(p).await.map_err(|_| STORAGE)
    }
    pub(super) async fn entry(&self, name: impl Into<String>) -> Result<()> {
        self.part(Part::Entry(name.into())).await
    }
    pub(super) async fn bytes(&self, bytes: &'static [u8]) -> Result<()> {
        self.part(Part::Bytes(bytes)).await
    }
    pub(super) async fn json(&self, value: Value) -> Result<()> {
        self.part(Part::Json(value)).await
    }
    pub(super) async fn file(&self, store: &Store, item: &File) -> Result<()> {
        let source = blob::open(store, item).await?;
        self.part(Part::File(item.id, source.file)).await
    }
    pub(super) async fn finish(self) -> Result<i64> {
        drop(self.sender);
        let size = self
            .handle
            .await
            .map_err(|_| STORAGE)?
            .map_err(|_| STORAGE)?;
        i64::try_from(size).map_err(|_| LARGE)
    }
}
