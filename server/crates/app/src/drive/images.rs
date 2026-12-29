//! Bounded CPU and decoded image memory. Previews never serve original bytes.
pub(super) mod batch;
use super::*;
use axum::{body::Bytes, response::IntoResponse};
use image::{DynamicImage, ImageDecoder, ImageFormat, ImageReader, Limits};
use std::{
    collections::VecDeque,
    io::{BufReader, Cursor, Read, Seek},
    sync::Mutex,
};

const MAX_SOURCE: i64 = (50 * MIB) as i64;
const PIXELS: u64 = 50_000_000;
const LIMIT: Problem = Problem::Request(
    StatusCode::BAD_REQUEST,
    4032,
    "Image dimensions are invalid or exceed the decoder limits.",
);
const INVALID: Problem = Problem::Request(StatusCode::BAD_REQUEST, 0, "Uploaded file is no image.");
const CACHE_BYTES: usize = 24 * MIB;

#[derive(Clone)]
struct Thumbnail {
    data: Bytes,
    mime: &'static str,
}
struct Entry {
    id: i64,
    tag: String,
    thumbnail: Thumbnail,
}

#[derive(Default)]
pub(super) struct Cache(Mutex<VecDeque<Entry>>);
impl Cache {
    fn get(&self, tag: &str) -> Option<Thumbnail> {
        let mut rows = self.0.lock().ok()?;
        let i = rows.iter().position(|row| row.tag == tag)?;
        let item = rows.remove(i)?;
        let value = item.thumbnail.clone();
        rows.push_front(item);
        Some(value)
    }
    fn put(&self, item: Entry) {
        if let Ok(mut rows) = self.0.lock() {
            rows.retain(|row| row.tag != item.tag);
            let mut used = rows.iter().map(|r| r.thumbnail.data.len()).sum::<usize>()
                + item.thumbnail.data.len();
            while used > CACHE_BYTES || rows.len() >= 256 {
                let Some(last) = rows.pop_back() else { return };
                used -= last.thumbnail.data.len();
            }
            rows.push_front(item);
        }
    }
    pub(super) fn evict(&self, id: i64) {
        if let Ok(mut rows) = self.0.lock() {
            rows.retain(|row| row.id != id)
        }
    }
}

fn decode(source: impl Read + Seek + 'static) -> Result<DynamicImage> {
    let mut image = ImageReader::new(BufReader::new(source))
        .with_guessed_format()
        .map_err(|_| NO_PREVIEW)?;
    if !matches!(
        image.format(),
        Some(
            ImageFormat::Png
                | ImageFormat::Jpeg
                | ImageFormat::Gif
                | ImageFormat::WebP
                | ImageFormat::Bmp
                | ImageFormat::Tiff
        )
    ) {
        return Err(NO_PREVIEW);
    }
    let mut limits = Limits::default();
    limits.max_image_width = Some(65_536);
    limits.max_image_height = Some(65_536);
    limits.max_alloc = Some(256 * MIB as u64);
    image.limits(limits);
    let mut decoder = image.into_decoder().map_err(|_| NO_PREVIEW)?;
    let (width, height) = decoder.dimensions();
    if width == 0
        || height == 0
        || u64::from(width) * u64::from(height) > PIXELS
        || decoder.total_bytes() > 192 * MIB as u64
    {
        return Err(LIMIT);
    }
    let orientation = decoder.orientation().ok();
    let mut raster = DynamicImage::from_decoder(decoder).map_err(|_| NO_PREVIEW)?;
    if let Some(orientation) = orientation {
        raster.apply_orientation(orientation)
    }
    Ok(raster)
}

async fn process<T: Send + 'static>(
    store: &Store,
    source: impl Read + Seek + Send + 'static,
    operation: impl FnOnce(DynamicImage) -> Result<T> + Send + 'static,
) -> Result<T> {
    // Give bursts from the picker and the board a short FIFO wait. Do not
    // retain unbounded file handles or release a decoder while still blocking.
    let waiting = store.image_waiters.try_acquire().map_err(|_| BUSY)?;
    let permit = tokio::time::timeout(
        std::time::Duration::from_secs(2),
        store.image_slots.clone().acquire_owned(),
    )
    .await
    .map_err(|_| BUSY)?
    .map_err(|_| BUSY)?;
    drop(waiting);
    tokio::task::spawn_blocking(move || {
        let _slot = permit;
        operation(decode(source)?)
    })
    .await
    .map_err(|_| NO_PREVIEW)?
}

pub(super) async fn validate(store: &Store, item: &File) -> Result<()> {
    dimensions(store, item).await.map(|_| ())
}

// Bytes shares the gateway's bounded payload and retains its permit even if
// the request is cancelled while the decoder is running.
pub(super) async fn validate_proxy(store: &Store, bytes: Bytes) -> Result<()> {
    process(store, Cursor::new(bytes), |_| Ok(())).await
}

pub(super) async fn validate_pending(store: &Store, item: &File) -> Result<()> {
    if item.size > MAX_SOURCE {
        return Err(LARGE);
    }
    shape(store, blob::local(store, item).await?)
        .await
        .map(|_| ())
}
pub(super) async fn dimensions(store: &Store, item: &File) -> Result<(i32, i32)> {
    if item.size > MAX_SOURCE {
        return Err(LARGE);
    }
    shape(store, blob::open(store, item).await?).await
}

async fn shape(store: &Store, source: blob::Opened) -> Result<(i32, i32)> {
    if source.image.is_none() {
        return Err(NO_PREVIEW);
    }
    process(store, source.file, |raster| {
        Ok((raster.width() as i32, raster.height() as i32))
    })
    .await
}

pub(super) async fn preview(
    store: &Store,
    item: File,
    width: u32,
    headers: HeaderMap,
) -> Result<Response> {
    render(store, item, width, headers, false).await
}
pub(super) async fn avatar(
    store: &Store,
    item: File,
    width: u32,
    headers: HeaderMap,
) -> Result<Response> {
    render(store, item, width, headers, true).await
}

/// Remote responses are always decoded, bounded and re-encoded. Do not
/// forward a service's content headers, trailing metadata, or untrusted SVG.
pub(super) async fn external_avatar(store: &Store, data: Vec<u8>, width: u32) -> Result<Bytes> {
    process(store, Cursor::new(data), move |raster| {
        let mut out = Cursor::new(Vec::new());
        let scaled = if raster.width() <= width && raster.height() <= width {
            raster
        } else {
            raster.thumbnail(width, width)
        };
        scaled
            .write_to(&mut out, ImageFormat::Png)
            .map_err(|_| NO_PREVIEW)?;
        Ok(Bytes::from(out.into_inner()))
    })
    .await
}

async fn render(
    store: &Store,
    item: File,
    width: u32,
    headers: HeaderMap,
    avatar: bool,
) -> Result<Response> {
    let (tag, image) = thumbnail(store, item, width, avatar).await?;
    Ok(blob::image_response(
        &headers,
        &tag,
        image.mime,
        image.data.into_response(),
    ))
}

async fn thumbnail(
    store: &Store,
    item: File,
    width: u32,
    avatar: bool,
) -> Result<(String, Thumbnail)> {
    if item.size > MAX_SOURCE {
        return Err(NO_PREVIEW);
    }
    let source = blob::open(store, &item).await?;
    if source.image.is_none() {
        return Err(NO_PREVIEW);
    }
    let kind = if avatar { "avatar" } else { "thumb" };
    let tag = format!("{kind}-v1-{}-{width}", source.etag);
    let height = if avatar { width } else { width * 4 };
    let image = match store.previews.get(&tag) {
        Some(cached) => cached,
        None => {
            let thumb = process(store, source.file, move |raster| {
                let scaled = if raster.width() <= width && raster.height() <= height {
                    raster
                } else {
                    raster.thumbnail(width, height)
                };
                let mut out = Cursor::new(Vec::new());
                let transparent =
                    scaled.color().has_alpha() && scaled.to_rgba8().pixels().any(|p| p.0[3] != 255);
                let mime = if avatar || transparent {
                    scaled
                        .write_to(&mut out, ImageFormat::Png)
                        .map_err(|_| NO_PREVIEW)?;
                    "image/png"
                } else {
                    scaled
                        .to_rgb8()
                        .write_to(&mut out, ImageFormat::Jpeg)
                        .map_err(|_| NO_PREVIEW)?;
                    "image/jpeg"
                };
                Ok(Thumbnail {
                    data: Bytes::from(out.into_inner()),
                    mime,
                })
            })
            .await?;
            store.previews.put(Entry {
                id: item.id,
                tag: tag.clone(),
                thumbnail: thumb.clone(),
            });
            thumb
        }
    };
    Ok((tag, image))
}

#[derive(Clone, Copy)]
pub(super) enum Use {
    Avatar,
    Background,
}

/// Validate both client-converted WebP and original uploads by decoding.
/// Without a preservation header the server applies the .81 conversion.
pub(super) async fn prepare(
    store: &Store,
    item: &File,
    preserve: bool,
    usage: Use,
) -> Result<(Option<Vec<u8>>, String)> {
    if item.size > MAX_SOURCE {
        return Err(LARGE);
    }
    let source = blob::local(store, item).await?;
    if source.image.is_none() {
        return Err(INVALID);
    }
    process(store, source.file, move |raster| {
        use image::imageops::FilterType;
        let mut hash = String::new();
        if matches!(usage, Use::Background) {
            let tile = raster.resize_exact(32, 32, FilterType::Nearest).to_rgba8();
            hash = blurhash::encode(4, 3, 32, 32, tile.as_raw()).map_err(|_| INVALID)?;
        }
        if preserve {
            return Ok((None, hash));
        }
        let mut out = Cursor::new(Vec::new());
        match usage {
            Use::Avatar => {
                let side = raster.width().min(raster.height()).min(1024);
                raster
                    .resize_to_fill(side, side, FilterType::Lanczos3)
                    .write_to(&mut out, ImageFormat::Png)
                    .map_err(|_| INVALID)?;
            }
            Use::Background => {
                let scaled = if raster.width() > 3840 || raster.height() > 3840 {
                    raster.resize(3840, 3840, FilterType::Lanczos3)
                } else {
                    raster
                };
                image::codecs::jpeg::JpegEncoder::new_with_quality(&mut out, 80)
                    .encode_image(&scaled.into_rgb8())
                    .map_err(|_| INVALID)?;
            }
        }
        Ok((Some(out.into_inner()), hash))
    })
    .await
    .map_err(|e| match e {
        Problem::Request(StatusCode::UNPROCESSABLE_ENTITY, ..) => INVALID,
        other => other,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn raster_formats_checked_independently_of_extension() {
        for format in [
            ImageFormat::Png,
            ImageFormat::Jpeg,
            ImageFormat::Gif,
            ImageFormat::WebP,
            ImageFormat::Bmp,
            ImageFormat::Tiff,
        ] {
            let mut out = Cursor::new(Vec::new());
            DynamicImage::new_rgb8(5, 2)
                .write_to(&mut out, format)
                .unwrap();
            let bytes = out.into_inner();
            let kind = blob::mime(&bytes[..bytes.len().min(64)]);
            assert!(blob::raster(kind), "Unexpected MIME {kind} for {format:?}");
            let fd =
                rustix::fs::memfd_create("astering-drive-check", rustix::fs::MemfdFlags::CLOEXEC)
                    .unwrap();
            let mut file = std::fs::File::from(fd);
            use std::io::{Seek, Write};
            file.write_all(&bytes).unwrap();
            file.rewind().unwrap();
            assert_eq!(decode(file).unwrap().width(), 5);
        }
        assert!(!blob::raster(blob::mime(b"<svg></svg>")));
        assert!(!blob::raster(blob::mime(b"<html>not an image</html>")));
    }
}
