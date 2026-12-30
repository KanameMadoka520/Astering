use super::*;
use axum::{
    http::{HeaderMap, header},
    response::{IntoResponse, Response},
};
use base64::{Engine as _, engine::general_purpose::STANDARD};
use image::{ImageFormat, codecs::jpeg::JpegEncoder};
use std::io::Cursor;
use tokio::sync::Semaphore;

const LIMIT: usize = 2 * 1024 * 1024;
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

fn jpeg(data: &[u8]) -> Result<Vec<u8>> {
    let reader = image::ImageReader::new(Cursor::new(data))
        .with_guessed_format()
        .map_err(|_| BAD_PHOTO)?;
    let (w, h) = reader.into_dimensions().map_err(|_| BAD_PHOTO)?;
    if w == 0 || h == 0 || w > 4096 || h > 4096 || u64::from(w) * u64::from(h) > 8_000_000 {
        return Err(BAD_PHOTO);
    }
    let source = image::load_from_memory(data).map_err(|_| BAD_PHOTO)?;
    let picture = if w.max(h) > 1600 {
        source.thumbnail(1600, 1600)
    } else {
        source
    };
    let mut result = Vec::new();
    JpegEncoder::new_with_quality(&mut result, 88)
        .encode_image(&picture.to_rgb8())
        .map_err(|_| BAD_PHOTO)?;
    if result.len() > LIMIT {
        return Err(BAD_PHOTO);
    }
    Ok(result)
}

pub(super) async fn prepare(upload: Option<String>) -> Result<Option<Vec<u8>>> {
    let Some(value) = upload else { return Ok(None) };
    if value.is_empty() || value.len() > LIMIT.div_ceil(3) * 4 {
        return Err(BAD_PHOTO);
    }
    blocking(move || {
        let data = STANDARD.decode(value).map_err(|_| BAD_PHOTO)?;
        if data.len() > LIMIT {
            return Err(BAD_PHOTO);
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
        jpeg(&data).map(Some)
    })
    .await
}

/// A provider may only accept a still. The diary always keeps the animation.
pub(super) async fn for_model(content: Vec<u8>) -> Result<Vec<u8>> {
    if media(&content)? == "image/jpeg" {
        return Ok(content);
    }
    blocking(move || jpeg(&content)).await
}

pub(super) async fn store(db: &mut PgConnection, id: i64, content: Vec<u8>) -> Result<()> {
    sqlx::query(
        "INSERT INTO astering_wellness_photos(entry_id,content) VALUES ($1,$2)
                ON CONFLICT(entry_id) DO UPDATE SET content=EXCLUDED.content",
    )
    .bind(id)
    .bind(content)
    .execute(db)
    .await?;
    Ok(())
}

pub(super) async fn read(
    State(app): State<Application>,
    actor: Actor,
    Path(id): Path<i64>,
    headers: HeaderMap,
) -> Result<Response> {
    let mut tx = begin(&app, &actor).await?;
    let (_, revision) = access(&mut tx, actor.id(), id, false).await?;
    let tag = format!("\"wellness-{}-{id}-{revision}\"", actor.id());
    let response = if crate::query::matches_etag(&headers, header::IF_NONE_MATCH, &tag, true) {
        sqlx::query_scalar::<_, i64>(
            "SELECT entry_id FROM astering_wellness_photos WHERE entry_id=$1",
        )
        .bind(id)
        .fetch_optional(&mut *tx)
        .await?
        .ok_or(MISSING)?;
        StatusCode::NOT_MODIFIED.into_response()
    } else {
        let content = sqlx::query_scalar::<_, Vec<u8>>(
            "SELECT content FROM astering_wellness_photos WHERE entry_id=$1",
        )
        .bind(id)
        .fetch_optional(&mut *tx)
        .await?
        .ok_or(MISSING)?;
        (
            [
                (header::CONTENT_TYPE, media(&content)?),
                (header::X_CONTENT_TYPE_OPTIONS, "nosniff"),
            ],
            content,
        )
            .into_response()
    };
    tx.commit().await?;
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
    #[tokio::test]
    async fn malformed_and_oversized_images_are_rejected() {
        for value in [
            "not-an-image".to_string(),
            STANDARD.encode(b"GIF89a"),
            STANDARD.encode(b"<svg/>"),
            "a".repeat(3 * 1024 * 1024),
        ] {
            assert!(prepare(Some(value)).await.is_err());
        }
        let mut photo = Vec::new();
        image::RgbImage::new(4, 4)
            .write_to(&mut Cursor::new(&mut photo), ImageFormat::Png)
            .unwrap();
        let data = prepare(Some(STANDARD.encode(photo)))
            .await
            .unwrap()
            .unwrap();
        assert_eq!(media(&data).unwrap(), "image/jpeg");
    }
}
