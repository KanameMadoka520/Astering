use super::*;
use crate::object::Object;
use astering_conversations::camera::{self, MAX_CAMERA_BYTES};
use axum::extract::{FromRequestParts, Multipart};
use axum::http::request::Parts;
use axum::{
    http::{HeaderMap, header},
    response::{IntoResponse, Response},
};
use base64::{Engine as _, engine::general_purpose::STANDARD};
use image::{ImageDecoder, ImageFormat, Limits, codecs::jpeg::JpegEncoder};
use sha2::{Digest, Sha256};
use std::io::Cursor;
use tokio::sync::Semaphore;

const MODEL_LIMIT: usize = 2 * 1024 * 1024;
const LARGE: Problem =
    Problem::Request(StatusCode::PAYLOAD_TOO_LARGE, 0, "wellness_photo_too_large");
static INBOUND: Semaphore = Semaphore::const_new(3);

/// Acquire after authentication and before buffering either multipart or
/// legacy JSON. Small water and text requests don't compete with photo uploads.
pub(super) struct Upload {
    pub(super) actor: Actor,
    _slot: Option<tokio::sync::SemaphorePermit<'static>>,
}
impl FromRequestParts<Application> for Upload {
    type Rejection = Problem;
    async fn from_request_parts(parts: &mut Parts, app: &Application) -> Result<Self> {
        let actor = Actor::from_request_parts(parts, app).await?;
        if actor.0.is_automation() {
            return Err(Problem::denied());
        }
        let length = parts
            .headers
            .get(header::CONTENT_LENGTH)
            .and_then(|v| v.to_str().ok())
            .and_then(|v| v.parse::<usize>().ok());
        let slot = if length.is_some_and(|n| n < 128 * 1024) {
            None
        } else {
            Some(INBOUND.try_acquire().map_err(|_| {
                Problem::Request(StatusCode::TOO_MANY_REQUESTS, 0, "wellness_photo_busy")
            })?)
        };
        Ok(Self { actor, _slot: slot })
    }
}

fn multipart_error(err: axum::extract::multipart::MultipartError) -> Problem {
    if err.status() == StatusCode::PAYLOAD_TOO_LARGE {
        LARGE
    } else {
        Problem::invalid()
    }
}

async fn parts(mut form: Multipart, meal: bool) -> Result<(Option<entries::Edit>, Vec<u8>)> {
    let (mut file, mut edit) = (None, None);
    while let Some(mut field) = form.next_field().await.map_err(multipart_error)? {
        let is_file = match field.name() {
            Some("file") if file.is_none() => true,
            Some("entry") if meal && edit.is_none() => false,
            _ => return Err(Problem::invalid()),
        };
        let limit = if is_file { MAX_CAMERA_BYTES } else { 16 * 1024 };
        let mut bytes = Vec::new();
        while let Some(chunk) = field.chunk().await.map_err(multipart_error)? {
            if chunk.len() > limit - bytes.len() {
                return Err(LARGE);
            }
            bytes.extend_from_slice(&chunk);
        }
        if is_file {
            if bytes.is_empty() {
                return Err(BAD_PHOTO);
            }
            file = Some(bytes);
        } else {
            let Object(input) = serde_json::from_slice::<Object<entries::Edit>>(&bytes)
                .map_err(|_| Problem::invalid())?;
            if input.photo.is_some()
                || input.photo_ids.is_some()
                || input.clear_photo
                || input.kind == "water"
            {
                return Err(Problem::invalid());
            }
            edit = Some(input);
        }
    }
    Ok((edit, file.ok_or(BAD_PHOTO)?))
}

pub(super) async fn meal(form: Multipart) -> Result<(entries::Edit, Vec<u8>)> {
    let (input, file) = parts(form, true).await?;
    Ok((input.ok_or_else(Problem::invalid)?, file))
}

pub(super) async fn staged(form: Multipart) -> Result<Vec<u8>> {
    let (_, file) = parts(form, false).await?;
    prepare(None, Some(file)).await?.ok_or(BAD_PHOTO)
}

#[derive(Deserialize)]
pub(super) struct Preview {
    max_edge: Option<u32>,
}

/// An authenticated, non-persistent conversion for clients without HEIF
/// decoding. Never place source or derivative in the account's drive.
pub(super) async fn convert(
    State(app): State<Application>,
    upload: Upload,
    Query(preview): Query<Preview>,
    form: Multipart,
) -> Result<Response> {
    let edge = preview.max_edge.unwrap_or(4096);
    if !(64..=4096).contains(&edge) {
        return Err(Problem::invalid());
    }
    let (_, bytes) = parts(form, false).await?;
    let jpeg = blocking(move || camera::jpeg(&bytes, edge).map_err(|_| BAD_PHOTO)).await?;
    begin(&app, &upload.actor).await?.commit().await?;
    Ok((
        [
            (header::CONTENT_TYPE, "image/jpeg"),
            (header::X_CONTENT_TYPE_OPTIONS, "nosniff"),
            (header::CACHE_CONTROL, "private, no-store"),
        ],
        jpeg,
    )
        .into_response())
}

static DECODERS: Semaphore = Semaphore::const_new(2);

async fn blocking<T: Send + 'static>(
    work: impl FnOnce() -> Result<T> + Send + 'static,
) -> Result<T> {
    let permit = DECODERS.acquire().await.map_err(|_| BAD_PHOTO)?;
    tokio::task::spawn_blocking(move || {
        let _permit = permit;
        work()
    })
    .await
    .map_err(|_| BAD_PHOTO)?
}

fn media(data: &[u8]) -> Result<&'static str> {
    match image::guess_format(data) {
        Ok(ImageFormat::Jpeg) => Ok("image/jpeg"),
        Ok(ImageFormat::Gif) => Ok("image/gif"),
        Ok(ImageFormat::WebP) => Ok("image/webp"),
        Ok(ImageFormat::Png) => Ok("image/png"),
        _ => Err(BAD_PHOTO),
    }
}

enum Rendition {
    Journal,
    Model { small: bool },
}

fn jpeg(data: &[u8], rendition: Rendition) -> Result<Vec<u8>> {
    // A dense but valid journal photo can exceed the inference byte budget.
    // Compress only the model's copy further when that happens.
    let (input_edge, pixels, edge, budget) = match rendition {
        Rendition::Journal => (16384, 50_000_000, 1600, MAX_CAMERA_BYTES),
        Rendition::Model { small } => {
            (4096, 8_000_000, if small { 768 } else { 1600 }, MODEL_LIMIT)
        }
    };
    let mut reader = image::ImageReader::new(Cursor::new(data))
        .with_guessed_format()
        .map_err(|_| BAD_PHOTO)?;
    let mut limits = Limits::default();
    limits.max_image_width = Some(input_edge);
    limits.max_image_height = Some(input_edge);
    limits.max_alloc = Some(256 * 1024 * 1024);
    reader.limits(limits);
    let mut decoder = reader.into_decoder().map_err(|_| BAD_PHOTO)?;
    let (w, h) = decoder.dimensions();
    if w == 0
        || h == 0
        || u64::from(w) * u64::from(h) > pixels
        || decoder.total_bytes() > 192 * 1024 * 1024
    {
        return Err(BAD_PHOTO);
    }
    let orientation = decoder.orientation().ok();
    let source = image::DynamicImage::from_decoder(decoder).map_err(|_| BAD_PHOTO)?;
    let mut picture = if w.max(h) > edge {
        source.thumbnail(edge, edge)
    } else {
        source
    };
    if let Some(orientation) = orientation {
        picture.apply_orientation(orientation);
    }
    let mut rgb = picture.into_rgb8();
    for (max_edge, quality) in [(edge, 88), (1152, 82), (768, 72)] {
        if rgb.width().max(rgb.height()) > max_edge {
            rgb = image::DynamicImage::ImageRgb8(rgb)
                .thumbnail(max_edge, max_edge)
                .into_rgb8();
        }
        let mut result = Vec::new();
        JpegEncoder::new_with_quality(&mut result, quality)
            .encode_image(&rgb)
            .map_err(|_| BAD_PHOTO)?;
        if result.len() <= budget {
            return Ok(result);
        }
    }
    Err(BAD_PHOTO)
}

/// Chat attachments may be original camera files. Strip metadata from stills
/// and animations, leaving the conversation's own original untouched.
pub(super) async fn from_chat(bytes: &[u8], mime: &str, hash: &str) -> Result<Vec<u8>> {
    if !(1..=32 * 1024 * 1024).contains(&bytes.len()) || media(bytes)? != mime {
        return Err(BAD_PHOTO);
    }
    // Reserve capacity before copying a potentially large, borrowed source.
    let permit = DECODERS.acquire().await.map_err(|_| BAD_PHOTO)?;
    let data = bytes.to_owned();
    let hash = hash.to_owned();
    tokio::task::spawn_blocking(move || {
        let _permit = permit;
        if hex::encode(Sha256::digest(&data)) != hash {
            return Err(Problem::conflict());
        }
        let format = image::guess_format(&data).map_err(|_| BAD_PHOTO)?;
        if let Some(animation) =
            astering_conversations::animated_image::read(Cursor::new(&data), format)
                .map_err(|_| BAD_PHOTO)?
        {
            let gif = animation.thumbnail(512, 512).map_err(|_| BAD_PHOTO)?;
            return (gif.len() <= MAX_CAMERA_BYTES)
                .then_some(gif)
                .ok_or(BAD_PHOTO);
        }
        jpeg(&data, Rendition::Journal)
    })
    .await
    .map_err(|_| BAD_PHOTO)?
}

pub(super) async fn prepare(
    upload: Option<String>,
    file: Option<Vec<u8>>,
) -> Result<Option<Vec<u8>>> {
    if upload.is_none() && file.is_none() {
        return Ok(None);
    }
    blocking(move || {
        let data = match (upload, file) {
            (None, Some(bytes)) => bytes,
            (Some(value), None) => {
                if value.len() > MAX_CAMERA_BYTES.div_ceil(3) * 4 {
                    return Err(LARGE);
                }
                STANDARD.decode(value).map_err(|_| BAD_PHOTO)?
            }
            _ => return Err(BAD_PHOTO),
        };
        if data.len() > MAX_CAMERA_BYTES {
            return Err(LARGE);
        }
        if camera::is_heic(&data) {
            return camera::jpeg(&data, 1600).map(Some).map_err(|_| BAD_PHOTO);
        }
        media(&data)?;
        if let Some((w, h)) =
            astering_conversations::animated_image::validate(&data).map_err(|_| BAD_PHOTO)?
        {
            if w.max(h) > 4096 || u64::from(w) * u64::from(h) > 8_000_000 {
                return Err(BAD_PHOTO);
            }
            return Ok(Some(data));
        }
        // No EXIF/GPS from still photographs is stored or forwarded.
        jpeg(&data, Rendition::Journal).map(Some)
    })
    .await
}

/// A provider may only accept a still. The diary always keeps the animation.
pub(super) async fn for_model(content: Vec<u8>, small: bool) -> Result<Vec<u8>> {
    if !small && media(&content)? == "image/jpeg" && content.len() <= MODEL_LIMIT {
        return Ok(content);
    }
    blocking(move || jpeg(&content, Rendition::Model { small })).await
}

#[derive(Deserialize)]
pub(super) struct Selection {
    photo_id: Option<String>,
}

pub(super) async fn read(
    State(app): State<Application>,
    actor: Actor,
    Path(id): Path<i64>,
    Query(selection): Query<Selection>,
    headers: HeaderMap,
) -> Result<Response> {
    let photo_id = selection.photo_id.as_deref().map(client_id).transpose()?;
    let mut tx = begin(&app, &actor).await?;
    let (owner, revision) = access(&mut tx, actor.id(), id, false).await?;
    let photo =
        crate::drive::meals::Original::lookup(&mut tx, owner, id, photo_id.as_deref(), 0).await?;
    tx.commit().await?;
    let content = photo.read(&app.0.drive).await?;
    let viewer = actor.id();
    let response = blocking(move || photo_response(&headers, viewer, id, content)).await?;
    // Storage may have been slow. Revalidate before returning either bytes or
    // a conditional response without keeping any SQL lock over an S3 read.
    let mut tx = begin(&app, &actor).await?;
    if access(&mut tx, viewer, id, false).await? != (owner, revision) {
        return Err(MISSING);
    }
    tx.commit().await?;
    Ok(response)
}

fn photo_response(headers: &HeaderMap, viewer: i64, id: i64, content: Vec<u8>) -> Result<Response> {
    let mime = media(&content)?;
    let mut digest = Sha256::new();
    digest.update(viewer.to_be_bytes());
    digest.update(id.to_be_bytes());
    digest.update(&content);
    let tag = format!("\"wellness-photo-v1-{:x}\"", digest.finalize());
    let response = if crate::query::matches_etag(headers, header::IF_NONE_MATCH, &tag, true) {
        StatusCode::NOT_MODIFIED.into_response()
    } else {
        (
            [
                (header::CONTENT_TYPE, mime),
                (header::X_CONTENT_TYPE_OPTIONS, "nosniff"),
            ],
            content,
        )
            .into_response()
    };
    Ok((
        [
            (header::ETAG, tag.as_str()),
            (header::VARY, "Authorization, Cookie"),
            (header::CACHE_CONTROL, "private, no-cache"),
        ],
        response,
    )
        .into_response())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn conditional_photo_requires_matching_bytes_in_the_same_viewer_and_entry() {
        let photo = b"\xff\xd8\xff\x01".to_vec();
        let replaced = b"\xff\xd8\xff\x02".to_vec();
        let mut headers = HeaderMap::new();
        let first = photo_response(&headers, 12, 34, photo.clone()).unwrap();
        assert_eq!(first.status(), StatusCode::OK);
        assert_eq!(first.headers()[header::CONTENT_TYPE], "image/jpeg");
        headers.insert(header::IF_NONE_MATCH, first.headers()[header::ETAG].clone());

        let unchanged = photo_response(&headers, 12, 34, photo.clone()).unwrap();
        assert_eq!(unchanged.status(), StatusCode::NOT_MODIFIED);
        assert_eq!(
            unchanged.headers()[header::ETAG],
            first.headers()[header::ETAG]
        );
        assert_eq!(
            unchanged.headers()[header::CACHE_CONTROL],
            "private, no-cache"
        );
        assert_eq!(unchanged.headers()[header::VARY], "Authorization, Cookie");

        for (viewer, entry, content) in
            [(12, 34, replaced), (13, 34, photo.clone()), (12, 35, photo)]
        {
            let changed = photo_response(&headers, viewer, entry, content).unwrap();
            assert_eq!(changed.status(), StatusCode::OK);
            assert_ne!(
                changed.headers()[header::ETAG],
                first.headers()[header::ETAG]
            );
        }
    }

    #[tokio::test]
    async fn malformed_and_oversized_images_are_rejected() {
        for value in [
            "not-an-image".to_string(),
            STANDARD.encode(b"GIF89a"),
            STANDARD.encode(b"<svg/>"),
            "a".repeat(3 * 1024 * 1024),
        ] {
            assert!(prepare(Some(value), None).await.is_err());
        }
        let mut photo = Vec::new();
        image::RgbImage::new(4, 4)
            .write_to(&mut Cursor::new(&mut photo), ImageFormat::Png)
            .unwrap();
        let data = prepare(Some(STANDARD.encode(photo)), None)
            .await
            .unwrap()
            .unwrap();
        assert_eq!(media(&data).unwrap(), "image/jpeg");
    }

    #[tokio::test]
    async fn journal_accepts_detail_that_requires_a_smaller_inference_copy() {
        // A reproducible high-detail fixture without a multi-megabyte file.
        let mut pixels = image::RgbImage::new(1366, 1366);
        let mut state = 42u32;
        for byte in pixels.as_mut() {
            state = state.wrapping_mul(1664525).wrapping_add(1013904223);
            *byte = (state >> 24) as u8;
        }
        let mut file = Cursor::new(Vec::new());
        pixels.write_to(&mut file, ImageFormat::Png).unwrap();
        let stored = prepare(None, Some(file.into_inner()))
            .await
            .unwrap()
            .unwrap();
        assert!(stored.len() > MODEL_LIMIT);
        let model = for_model(stored.clone(), false).await.unwrap();
        assert!(model.len() <= MODEL_LIMIT);
        let edge = |bytes: &[u8]| {
            image::ImageReader::with_format(Cursor::new(bytes), ImageFormat::Jpeg)
                .into_dimensions()
                .unwrap()
                .0
        };
        assert_eq!(edge(&stored), 1366);
        assert!(edge(&model) < edge(&stored));
    }

    #[tokio::test]
    async fn chat_image_requires_matching_bytes_and_discards_original_metadata() {
        let mut data = Vec::new();
        image::RgbImage::new(4200, 42)
            .write_to(&mut Cursor::new(&mut data), ImageFormat::Png)
            .unwrap();
        let marker = b"private-photo-metadata";
        data.extend_from_slice(marker);
        let hash = hex::encode(Sha256::digest(&data));
        assert!(from_chat(&data, "image/jpeg", &hash).await.is_err());
        assert!(
            from_chat(&data, "image/png", &"0".repeat(64))
                .await
                .is_err()
        );
        let photo = from_chat(&data, "image/png", &hash).await.unwrap();
        assert_eq!(media(&photo).unwrap(), "image/jpeg");
        assert!(!photo.windows(marker.len()).any(|part| part == marker));
        assert_eq!(
            image::ImageReader::new(Cursor::new(&photo))
                .with_guessed_format()
                .unwrap()
                .into_dimensions()
                .unwrap(),
            (1600, 16)
        );
    }

    #[tokio::test]
    async fn journal_copy_preserves_animation_without_copying_original_metadata() {
        use image::{AnimationDecoder, Frame, Rgba, RgbaImage, codecs::gif};
        let mut bytes = Vec::new();
        {
            let mut gif = gif::GifEncoder::new(&mut bytes);
            for color in [Rgba([255, 0, 0, 255]), Rgba([0, 0, 255, 255])] {
                gif.encode_frame(Frame::new(RgbaImage::from_pixel(8, 8, color)))
                    .unwrap();
            }
        }
        let marker = b"journal-private";
        bytes.extend_from_slice(marker);
        let hash = hex::encode(Sha256::digest(&bytes));
        let copy = from_chat(&bytes, "image/gif", &hash).await.unwrap();
        assert!(!copy.windows(marker.len()).any(|part| part == marker));
        let frames = gif::GifDecoder::new(Cursor::new(copy))
            .unwrap()
            .into_frames()
            .collect_frames()
            .unwrap();
        assert_eq!(frames.len(), 2);
        assert_ne!(frames[0].buffer(), frames[1].buffer());
    }
}
