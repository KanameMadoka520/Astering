//! Bounded CPU and decoded image memory. Previews never serve original bytes.
pub(super) mod batch;
use super::*;
use astering_conversations::animated_image::{self, Animation};
use astering_conversations::camera;
use axum::{body::Bytes, response::IntoResponse};
use image::{DynamicImage, ImageDecoder, ImageFormat, ImageReader, Limits};
use std::{
    collections::VecDeque,
    io::{BufRead, BufReader, Cursor, Read, Seek},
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

#[derive(Clone, Debug, Eq, PartialEq)]
pub(super) struct Thumbnail {
    pub(super) data: Bytes,
    pub(super) mime: &'static str,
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

enum Raster<'a> {
    Static(DynamicImage),
    Animated(Animation<'a>),
}

impl Raster<'_> {
    fn first_frame(self) -> Result<DynamicImage> {
        match self {
            Self::Static(raster) => Ok(raster),
            Self::Animated(animation) => animation.first_frame().map_err(animation_error),
        }
    }
}

fn animation_error(error: image::ImageError) -> Problem {
    match error {
        image::ImageError::Limits(_) => LIMIT,
        _ => NO_PREVIEW,
    }
}

fn decode<T>(
    source: impl Read + Seek,
    operation: impl FnOnce(Raster<'_>) -> Result<T>,
) -> Result<T> {
    let mut source = BufReader::with_capacity(blob::MIME_PREFIX, source);
    if camera::is_heic(source.fill_buf().map_err(|_| NO_PREVIEW)?) {
        let mut bytes = Vec::new();
        source
            .take(camera::MAX_CAMERA_BYTES as u64 + 1)
            .read_to_end(&mut bytes)
            .map_err(|_| NO_PREVIEW)?;
        if bytes.len() > camera::MAX_CAMERA_BYTES {
            return Err(LARGE);
        }
        let raster = camera::decode(&bytes).map_err(|_| NO_PREVIEW)?;
        return operation(Raster::Static(DynamicImage::ImageRgb8(raster.into_rgb8())));
    }
    let format = ImageReader::new(&mut source)
        .with_guessed_format()
        .map_err(|_| NO_PREVIEW)?
        .format()
        .filter(|format| {
            matches!(
                format,
                ImageFormat::Png
                    | ImageFormat::Jpeg
                    | ImageFormat::Gif
                    | ImageFormat::WebP
                    | ImageFormat::Bmp
                    | ImageFormat::Tiff
            )
        })
        .ok_or(NO_PREVIEW)?;
    if let Some(animation) = animated_image::read(&mut source, format).map_err(animation_error)? {
        return operation(Raster::Animated(animation));
    }
    source.rewind().map_err(|_| NO_PREVIEW)?;
    let mut image = ImageReader::with_format(source, format);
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
    operation(Raster::Static(raster))
}

async fn process<T: Send + 'static>(
    store: &Store,
    source: impl Read + Seek + Send + 'static,
    operation: impl FnOnce(Raster<'_>) -> Result<T> + Send + 'static,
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
        decode(source, operation)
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
    process(store, Cursor::new(bytes), |raster| {
        raster.first_frame().map(|_| ())
    })
    .await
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
        let raster = raster.first_frame()?;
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
    render(store, item, width, headers, Representation::Preview).await
}

pub(super) async fn avatar(
    store: &Store,
    item: File,
    width: u32,
    headers: HeaderMap,
) -> Result<Response> {
    render(store, item, width, headers, Representation::Avatar).await
}

pub(super) async fn camera_display(
    store: &Store,
    item: File,
    headers: HeaderMap,
) -> Result<Response> {
    render(store, item, 3840, headers, Representation::Embedded).await
}

/// Remote responses are always decoded, bounded and re-encoded. Do not
/// forward a service's content headers, trailing metadata, or untrusted SVG.
pub(super) async fn external_avatar(store: &Store, data: Vec<u8>, width: u32) -> Result<Thumbnail> {
    process(store, Cursor::new(data), move |raster| {
        render_thumbnail(raster, width, width, true)
    })
    .await
}

async fn render(
    store: &Store,
    item: File,
    width: u32,
    headers: HeaderMap,
    output: Representation,
) -> Result<Response> {
    let (tag, image) = thumbnail(store, item, width, output).await?;
    Ok(blob::image_response(
        &headers,
        &tag,
        image.mime,
        image.data.into_response(),
    ))
}

enum Representation {
    Preview,
    Avatar,
    Embedded,
}

async fn thumbnail(
    store: &Store,
    item: File,
    width: u32,
    output: Representation,
) -> Result<(String, Thumbnail)> {
    if item.size > MAX_SOURCE {
        return Err(NO_PREVIEW);
    }
    let source = blob::open(store, &item).await?;
    if source.image.is_none() {
        return Err(NO_PREVIEW);
    }
    let (kind, height, avatar) = match output {
        Representation::Preview => ("thumb", width * 4, false),
        Representation::Avatar => ("avatar", width, true),
        Representation::Embedded => ("embedded", width, false),
    };
    let tag = format!("{kind}-v2-{}-{width}", source.etag);
    let image = match store.previews.get(&tag) {
        Some(cached) => cached,
        None => {
            let thumb = process(store, source.file, move |raster| {
                render_thumbnail(raster, width, height, avatar)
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

fn render_thumbnail(
    raster: Raster<'_>,
    width: u32,
    height: u32,
    avatar: bool,
) -> Result<Thumbnail> {
    let raster = match raster {
        Raster::Animated(animation) => {
            let bytes = animation
                .thumbnail(width, height)
                .map_err(animation_error)?;
            return Ok(Thumbnail {
                data: Bytes::from(bytes),
                mime: "image/gif",
            });
        }
        Raster::Static(raster) => raster,
    };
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
}

#[derive(Clone, Copy)]
pub(super) enum Use {
    Avatar,
    Background,
}

/// Apply the legacy conversion to static uploads without a preservation header.
/// Animated sources keep their original bytes after all frames are validated.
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
    let camera = source.image.is_some_and(blob::camera_image);
    process(store, source.file, move |raster| {
        use image::imageops::FilterType;
        let preserve = preserve || matches!(raster, Raster::Animated(_));
        let raster = raster.first_frame()?;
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
                    if camera {
                        raster.thumbnail(3840, 3840)
                    } else {
                        raster.resize(3840, 3840, FilterType::Lanczos3)
                    }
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

    #[tokio::test]
    async fn heic_originals_download_and_display_as_derived_images() {
        use axum::{body::to_bytes, http::header};

        let root = tempfile::tempdir().unwrap();
        let store = Store::new(
            root.path().to_owned(),
            "https://test.example/",
            "synthetic-64-character-application-secret-which-has-no-external-purpose",
            Default::default(),
        )
        .unwrap();
        let fixtures: [&[u8]; 2] = [
            include_bytes!("../../../conversations/tests/fixtures/camera/sample8.heic"),
            include_bytes!("../../../conversations/tests/fixtures/camera/sample10.heic"),
        ];
        for (index, original) in fixtures.into_iter().enumerate() {
            let id = (index + 1) as i64;
            let mime = blob::mime(original);
            assert_eq!(mime, "image/heic");
            let item = File {
                id,
                name: "camera.heic".into(),
                mime: mime.into(),
                size: original.len() as i64,
                created: None,
            };
            std::fs::write(root.path().join(id.to_string()), original).unwrap();
            assert_eq!(dimensions(&store, &item).await.unwrap(), (96, 64));

            let download = blob::download(&store, item.clone(), HeaderMap::new())
                .await
                .unwrap();
            assert_eq!(download.headers()[header::CONTENT_TYPE], "image/heic");
            let original_tag = download.headers()[header::ETAG].clone();
            assert_eq!(
                &to_bytes(download.into_body(), MIB).await.unwrap()[..],
                original
            );

            let mut range = HeaderMap::new();
            range.insert(header::RANGE, HeaderValue::from_static("bytes=4-11"));
            let partial = blob::download(&store, item.clone(), range).await.unwrap();
            assert_eq!(partial.status(), StatusCode::PARTIAL_CONTENT);
            assert_eq!(
                &to_bytes(partial.into_body(), MIB).await.unwrap()[..],
                &original[4..12]
            );

            let embedded = blob::display(&store, item.clone(), HeaderMap::new())
                .await
                .unwrap();
            assert_eq!(embedded.headers()[header::CONTENT_TYPE], "image/jpeg");
            assert_eq!(embedded.headers()[header::CONTENT_DISPOSITION], "inline");
            let embedded_tag = embedded.headers()[header::ETAG].clone();
            assert_ne!(embedded_tag, original_tag);
            let jpeg = to_bytes(embedded.into_body(), MIB).await.unwrap();
            assert_eq!(image::load_from_memory(&jpeg).unwrap().width(), 96);

            let mut conditional = HeaderMap::new();
            conditional.insert(header::IF_NONE_MATCH, embedded_tag.clone());
            let cached = blob::display(&store, item.clone(), conditional)
                .await
                .unwrap();
            assert_eq!(cached.status(), StatusCode::NOT_MODIFIED);

            let thumbnail = preview(&store, item.clone(), 48, HeaderMap::new())
                .await
                .unwrap();
            assert_eq!(thumbnail.headers()[header::CONTENT_TYPE], "image/jpeg");
            assert_ne!(thumbnail.headers()[header::ETAG], embedded_tag);
            let jpeg = to_bytes(thumbnail.into_body(), MIB).await.unwrap();
            assert_eq!(image::load_from_memory(&jpeg).unwrap().width(), 48);

            let avatar = avatar(&store, item, 32, HeaderMap::new()).await.unwrap();
            assert_eq!(avatar.headers()[header::CONTENT_TYPE], "image/png");
        }
    }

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
            assert_eq!(
                decode(file, |raster| raster.first_frame()).unwrap().width(),
                5
            );
        }
        assert!(!blob::raster(blob::mime(b"<svg></svg>")));
        assert!(!blob::raster(blob::mime(b"<html>not an image</html>")));
    }

    #[tokio::test]
    async fn animated_upload_and_size_specific_previews_keep_both_frames() {
        use axum::{body::to_bytes, http::header};
        use image::{AnimationDecoder, Delay, Frame, Rgba, RgbaImage, codecs::gif};

        let mut bytes = Vec::new();
        {
            let mut gif = gif::GifEncoder::new(&mut bytes);
            for color in [Rgba([255, 0, 0, 255]), Rgba([0, 0, 255, 255])] {
                gif.encode_frame(Frame::from_parts(
                    RgbaImage::from_pixel(96, 48, color),
                    0,
                    0,
                    Delay::from_numer_denom_ms(90, 1),
                ))
                .unwrap();
            }
        }
        let root = tempfile::tempdir().unwrap();
        let store = Store::new(
            root.path().to_owned(),
            "https://test.example/",
            "synthetic-64-character-application-secret-which-has-no-external-purpose",
            Default::default(),
        )
        .unwrap();
        let item = File {
            id: 1,
            name: "test.gif".into(),
            mime: "image/gif".into(),
            size: bytes.len() as i64,
            created: None,
        };
        std::fs::write(root.path().join("1"), &bytes).unwrap();

        let (replacement, _) = prepare(&store, &item, false, Use::Avatar).await.unwrap();
        assert!(replacement.is_none());
        let (replacement, blurhash) = prepare(&store, &item, false, Use::Background)
            .await
            .unwrap();
        assert!(replacement.is_none());
        assert!(!blurhash.is_empty());
        assert_eq!(std::fs::read(root.path().join("1")).unwrap(), bytes);

        for width in [16, 32, 48, 64, 128, 256, 512, 1024] {
            let response = avatar(&store, item.clone(), width, HeaderMap::new())
                .await
                .unwrap();
            assert_eq!(response.headers()[header::CONTENT_TYPE], "image/gif");
            assert_eq!(response.headers()[header::VARY], "Authorization, Cookie");
            assert_eq!(
                response.headers()[header::CACHE_CONTROL],
                "private, no-cache"
            );
            let tag = response.headers()[header::ETAG].clone();
            let rendered = to_bytes(response.into_body(), MIB).await.unwrap();
            let frames = gif::GifDecoder::new(Cursor::new(rendered))
                .unwrap()
                .into_frames()
                .collect_frames()
                .unwrap();
            assert_eq!(frames.len(), 2);
            assert_eq!(frames[0].buffer().width(), width.min(96));
            assert_ne!(
                frames[0].buffer().get_pixel(0, 0),
                frames[1].buffer().get_pixel(0, 0)
            );

            let mut conditional = HeaderMap::new();
            conditional.insert(header::IF_NONE_MATCH, tag);
            let unchanged = avatar(&store, item.clone(), width, conditional)
                .await
                .unwrap();
            assert_eq!(unchanged.status(), StatusCode::NOT_MODIFIED);
            assert_eq!(unchanged.headers()[header::CONTENT_TYPE], "image/gif");
        }
        let result = preview(&store, item, 32, HeaderMap::new()).await.unwrap();
        assert_eq!(result.headers()[header::CONTENT_TYPE], "image/gif");
    }
}
