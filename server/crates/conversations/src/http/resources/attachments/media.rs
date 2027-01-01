pub(crate) use crate::storage::fingerprint as hash;
use crate::{Error, Result, camera, detail::wire::ChatAttachment, storage::media::MAX_BYTES};
use image::{ImageDecoder, ImageFormat, ImageReader, Limits};
use std::io::Cursor;

pub(in crate::http) fn clean(name: &str) -> Option<String> {
    let leaf = name.rsplit(['/', '\\']).next()?;
    let cleaned: String = leaf.chars().filter(|c| !c.is_control()).collect();
    if matches!(cleaned.trim(), "" | "." | "..") || cleaned.chars().count() > 255 {
        return None;
    }
    Some(cleaned)
}

pub(in crate::http) fn safe_mime(mime: &str) -> &str {
    if mime.len() <= 128
        && mime.contains('/')
        && mime
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || b"/+.-;= ".contains(&c))
    {
        mime
    } else {
        "application/octet-stream"
    }
}

pub(in crate::http) fn is_image(mime: &str) -> bool {
    matches!(
        mime,
        "image/png" | "image/jpeg" | "image/webp" | "image/gif"
    )
}

pub(super) fn is_text(mime: &str) -> bool {
    mime.starts_with("text/") || mime == "application/json"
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
    let mut limits = Limits::default();
    limits.max_image_width = Some(camera::MAX_EDGE);
    limits.max_image_height = Some(camera::MAX_EDGE);
    limits.max_alloc = Some(512 * 1024 * 1024);
    let mut reader = ImageReader::with_format(Cursor::new(data), format);
    reader.limits(limits.clone());
    let mut decoder = reader.into_decoder().map_err(invalid)?;
    let (width, height) = decoder.dimensions();
    if !camera::fits(width, height) {
        return Err(Error::InvalidAttachment);
    }
    limits.reserve(decoder.total_bytes()).map_err(invalid)?;
    decoder.set_limits(limits).map_err(invalid)?;
    image::DynamicImage::from_decoder(decoder).map_err(invalid)
}

// Two selected Drive originals can have the same contents but independent
// owners, names and lifetimes. Keep legacy digests and image identities valid.
pub(super) fn reference_id(drive: i64, mime: &str, digest: &str) -> String {
    if drive == 0 || is_image(mime) {
        return digest.to_owned();
    }
    hash(format!("drive-chat-file:{drive}:{digest}").as_bytes())
}

fn attachment(name: String, data: &[u8], mime: &str, drive: i64) -> ChatAttachment {
    ChatAttachment {
        id: reference_id(drive, mime, &hash(data)),
        name,
        mime: mime.into(),
        size: data.len() as i64,
        drive_file_id: drive,
        missing: false,
    }
}

// Only the freshly encoded JPEG may be pinned, downloaded or passed to a tool.
// Its digest has to match the staged bytes, even for an import from Drive.
pub(super) fn camera_copy(name: &str, data: &[u8]) -> Result<(ChatAttachment, Vec<u8>)> {
    let name = clean(name).ok_or(Error::InvalidAttachment)?;
    let stem = name
        .rsplit_once('.')
        .map_or(name.as_str(), |(stem, _)| stem);
    let stem = if stem.trim().is_empty() {
        "photo"
    } else {
        stem
    };
    let name = format!("{}.jpg", stem.chars().take(251).collect::<String>());
    let jpeg = camera::jpeg(data, 4096)?;
    Ok((attachment(name, &jpeg, "image/jpeg", 0), jpeg))
}

pub(super) fn inspect(name: &str, data: &[u8], drive: i64) -> Result<ChatAttachment> {
    if !(1..=MAX_BYTES).contains(&data.len()) {
        return Err(Error::InvalidAttachment);
    }
    let name = clean(name).ok_or(Error::InvalidAttachment)?;
    let mime = content_type(data);
    if mime.starts_with("image/") && data.len() > camera::MAX_CAMERA_BYTES {
        return Err(Error::InvalidAttachment);
    }
    if is_image(mime)
        && crate::animated_image::validate(data)
            .map_err(|_| Error::InvalidAttachment)?
            .is_none()
    {
        decode(data)?;
    }
    Ok(attachment(name, data, mime, drive))
}

#[test]
fn camera_size_limit_applies_to_images_only() {
    let mut data = vec![0; MAX_BYTES];
    image::DynamicImage::new_rgb8(8, 8)
        .write_to(&mut Cursor::new(data.as_mut_slice()), ImageFormat::Png)
        .unwrap();
    let at_limit = &data[..camera::MAX_CAMERA_BYTES];
    assert_eq!(inspect("photo.dat", at_limit, 3).unwrap().mime, "image/png");
    let over = &data[..camera::MAX_CAMERA_BYTES + 1];
    assert!(matches!(
        inspect("photo.dat", over, 3),
        Err(Error::InvalidAttachment)
    ));
    data[..16].fill(0);
    assert_eq!(
        inspect("data.bin", &data, 3).unwrap().size,
        MAX_BYTES as i64
    );
    let heic = include_bytes!("../../../../tests/fixtures/camera/sample8.heic");
    data[..heic.len()].copy_from_slice(heic);
    assert!(camera::is_heic(&data));
    assert!(camera::decode(&data[..camera::MAX_CAMERA_BYTES + 1]).is_err());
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
