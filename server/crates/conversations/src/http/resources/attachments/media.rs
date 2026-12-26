use crate::{Error, Result, detail::wire::ChatAttachment, storage::media::MAX_BYTES};
use image::{ImageFormat, ImageReader, Limits};
use ring::digest::{SHA256, digest};
use std::io::Cursor;

pub(super) fn clean(name: &str) -> Option<String> {
    let leaf = name.rsplit(['/', '\\']).next()?;
    let cleaned: String = leaf.chars().filter(|c| !c.is_control()).collect();
    if matches!(cleaned.trim(), "" | "." | "..") || cleaned.chars().count() > 255 {
        return None;
    }
    Some(cleaned)
}

pub(crate) fn hash(bytes: &[u8]) -> String {
    use std::fmt::Write;
    let mut text = String::with_capacity(64);
    for b in digest(&SHA256, bytes).as_ref() {
        let _ = write!(text, "{b:02x}");
    }
    text
}

pub(super) fn is_image(mime: &str) -> bool {
    matches!(
        mime,
        "image/png" | "image/jpeg" | "image/webp" | "image/gif"
    )
}

pub(super) fn content_type(data: &[u8]) -> &'static str {
    // Use byte signatures. Never promote the client-provided filename or MIME
    // to the content type for rendering or model input.
    if let Ok(format) = image::guess_format(data) {
        match format {
            ImageFormat::Jpeg => return "image/jpeg",
            ImageFormat::Png => return "image/png",
            ImageFormat::Gif => return "image/gif",
            ImageFormat::WebP => return "image/webp",
            _ => (),
        }
    }
    if let Some(kind) = infer::get(data) {
        return kind.mime_type();
    }
    let head = &data[..data.len().min(512)];
    if head.iter().any(|b| matches!(b,0..=8|11|14..=26|28..=31)) {
        return "application/octet-stream";
    }
    "text/plain; charset=utf-8"
}

pub(super) fn decode(data: &[u8]) -> Result<image::DynamicImage> {
    let invalid = |_| Error::InvalidAttachment;
    let format = image::guess_format(data).map_err(invalid)?;
    let (width, height) = ImageReader::with_format(Cursor::new(data), format)
        .into_dimensions()
        .map_err(invalid)?;
    let pixels = u64::from(width) * u64::from(height);
    if !(1..=50_000_000).contains(&pixels) {
        return Err(Error::InvalidAttachment);
    }
    let mut limits = Limits::default();
    limits.max_image_width = Some(width);
    limits.max_image_height = Some(height);
    limits.max_alloc = Some(512 * 1024 * 1024);
    let mut reader = ImageReader::with_format(Cursor::new(data), format);
    reader.limits(limits);
    reader.decode().map_err(invalid)
}

pub(super) fn inspect(name: &str, data: &[u8], drive: i64) -> Result<ChatAttachment> {
    if !(1..=MAX_BYTES).contains(&data.len()) {
        return Err(Error::InvalidAttachment);
    }
    let name = clean(name).ok_or(Error::InvalidAttachment)?;
    let mime = content_type(data);
    if is_image(mime) {
        decode(data)?;
    }
    Ok(ChatAttachment {
        id: hash(data),
        name,
        mime: mime.into(),
        size: data.len() as i64,
        drive_file_id: drive,
        missing: false,
    })
}

#[test]
fn raster_detection_does_not_depend_on_filename() {
    for (format, mime) in [
        (ImageFormat::Png, "image/png"),
        (ImageFormat::Jpeg, "image/jpeg"),
        (ImageFormat::WebP, "image/webp"),
        (ImageFormat::Gif, "image/gif"),
    ] {
        let mut bytes = Cursor::new(Vec::new());
        image::DynamicImage::new_rgb8(8, 8)
            .write_to(&mut bytes, format)
            .unwrap();
        let file = inspect("../../图像.txt", bytes.get_ref(), 0).unwrap();
        assert_eq!(file.name, "图像.txt");
        assert_eq!(file.mime, mime);
    }
    assert!(matches!(
        inspect("..", b"data", 0),
        Err(Error::InvalidAttachment)
    ));
    assert!(matches!(
        inspect("tiny", b"", 0),
        Err(Error::InvalidAttachment)
    ));
}
