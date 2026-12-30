//! Shared HEIC still-image import for blocking workers. No source metadata
//! (including location or thumbnails) is copied into the generated JPEG.
use crate::{Error, Result};
use image::{DynamicImage, RgbaImage, codecs::jpeg::JpegEncoder};

pub const MAX_CAMERA_BYTES: usize = 30 * 1024 * 1024;
const MAX_PIXELS: u64 = 50_000_000;
pub(crate) const MAX_EDGE: u32 = 16_384;
const MAX_FTYP: usize = 8192;

// A 48 MP canvas alone takes ~190 MiB. Keep only one HEVC decode active,
// including its tiles and codec scratch buffers, across all upload surfaces.
static DECODER: parking_lot::Mutex<()> = parking_lot::Mutex::new(());
const OPTIONS: heifer::Options = heifer::Options::new()
    .with_max_threads(1)
    .with_max_pixels(MAX_PIXELS)
    .with_max_memory_bytes(400 * 1024 * 1024);

/// Inspect a complete leading ftyp box, also usable on an 8 KiB stream prefix.
/// Generic HEIF brands need further codec and sequence checks in `decode`.
pub fn is_heic(bytes: &[u8]) -> bool {
    let Some(header) = bytes.first_chunk::<8>() else {
        return false;
    };
    if &header[4..] != b"ftyp" {
        return false;
    }
    let size = u32::from_be_bytes([header[0], header[1], header[2], header[3]]) as usize;
    let (start, end) = if size == 1 {
        let Some(length) = bytes[8..].first_chunk::<8>() else {
            return false;
        };
        let Ok(end) = usize::try_from(u64::from_be_bytes(*length)) else {
            return false;
        };
        (16, end)
    } else {
        (8, size)
    };
    let Some(brands) = bytes.get(start..end) else {
        return false;
    };
    if end > MAX_FTYP || brands.len() < 8 || !brands.len().is_multiple_of(4) {
        return false;
    }
    let mut still = false;
    for (i, brand) in brands.as_chunks::<4>().0.iter().enumerate() {
        // With mif3 the minor version holds the codec brand.
        if i == 1 && &brands[..4] != b"mif3" {
            continue;
        }
        match brand {
            b"avif" | b"avis" | b"av01" | b"msf1" | b"hevc" | b"hevx" | b"hevm" | b"hevs"
            | b"mp41" | b"mp42" | b"qt  " => return false,
            b"heic" | b"heix" | b"heim" | b"heis" | b"heif" | b"mif1" | b"mif2" => still = true,
            _ => (),
        }
    }
    still
}

pub(crate) fn fits(width: u32, height: u32) -> bool {
    width.max(height) <= MAX_EDGE
        && (1..=MAX_PIXELS).contains(&(u64::from(width) * u64::from(height)))
}

fn read(bytes: &[u8]) -> Result<RgbaImage> {
    if bytes.len() > MAX_CAMERA_BYTES || !is_heic(bytes) {
        return Err(Error::InvalidAttachment);
    }
    let info = heifer::read_info(bytes).map_err(|_| Error::InvalidAttachment)?;
    if !matches!(info.kind, heifer::FileKind::Heic | heifer::FileKind::Heif)
        || info.has_sequence
        || !info.has_primary_image
        || !fits(info.width, info.height)
    {
        return Err(Error::InvalidAttachment);
    }
    // Both entry points use the displayed dimensions, including clap, irot
    // and imir. Applying EXIF orientation again could rotate an image twice.
    let frame = heifer::decode_srgb_rgba8(bytes, &OPTIONS).map_err(|_| Error::InvalidAttachment)?;
    if (frame.width, frame.height) != (info.width, info.height) {
        return Err(Error::InvalidAttachment);
    }
    let mut image = RgbaImage::from_raw(frame.width, frame.height, frame.data)
        .ok_or(Error::InvalidAttachment)?;
    // Both Drive and chat can display opaque previews. Composite before
    // resizing or dropping alpha so invisible color samples stay invisible.
    if frame.has_alpha {
        for pixel in image.pixels_mut() {
            let alpha = u32::from(pixel[3]);
            if alpha != 255 {
                for c in &mut pixel.0[..3] {
                    *c = ((u32::from(*c) * alpha + 255 * (255 - alpha) + 127) / 255) as u8;
                }
                pixel[3] = 255;
            }
        }
    }
    Ok(image)
}

/// Decode one HEIC still to opaque display-oriented sRGB on a blocking worker.
pub fn decode(bytes: &[u8]) -> Result<DynamicImage> {
    let _slot = DECODER.lock();
    read(bytes).map(DynamicImage::ImageRgba8)
}

/// Produce a displayable JPEG on a blocking worker, without upscaling.
pub fn jpeg(bytes: &[u8], max_edge: u32) -> Result<Vec<u8>> {
    if max_edge == 0 {
        return Err(Error::InvalidAttachment);
    }
    let _slot = DECODER.lock();
    let mut picture = DynamicImage::ImageRgba8(read(bytes)?);
    if picture.width().max(picture.height()) > max_edge {
        picture = picture.thumbnail(max_edge, max_edge);
    }
    let mut out = Vec::new();
    JpegEncoder::new_with_quality(&mut out, 88)
        .encode_image(&picture.into_rgb8())
        .map_err(|_| Error::InvalidAttachment)?;
    if out.len() > MAX_CAMERA_BYTES {
        return Err(Error::InvalidAttachment);
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use image::GenericImageView;

    // Synthetic red/blue halves, generated in 8-bit and Main 10.
    const HEIC: &[u8] = include_bytes!("../tests/fixtures/camera/sample8.heic");
    const MAIN10: &[u8] = include_bytes!("../tests/fixtures/camera/sample10.heic");

    #[test]
    fn camera_dimension_budget() {
        assert!(fits(8064, 6048));
        assert!(fits(5000, 10000));
        assert!(!fits(5000, 10001));
        assert!(!fits(0, 1));
        assert!(!fits(1, MAX_EDGE + 1));
        assert!(!fits(u32::MAX, u32::MAX));
    }

    #[test]
    fn concurrent_imports_have_stable_digests() {
        let expected = jpeg(MAIN10, 48).unwrap();
        std::thread::scope(|scope| {
            for _ in 0..4 {
                scope.spawn(|| assert_eq!(jpeg(MAIN10, 48).unwrap(), expected));
            }
        });
    }

    #[test]
    fn only_a_complete_still_brand_list_qualifies() {
        assert!(is_heic(b"\0\0\0\x14ftypmif1\0\0\0\0heic"));
        assert!(is_heic(b"\0\0\0\x14ftypmiaf\0\0\0\0heix"));
        assert!(!is_heic(b"\0\0\0\x14ftypavif\0\0\0\0mif1"));
        assert!(!is_heic(b"\0\0\0\x14ftypmif1\0\0\0\0avif"));
        assert!(!is_heic(b"\0\0\0\x14ftypheic\0\0\0\0msf1"));
        assert!(!is_heic(b"\0\0\0\x10ftypmp41\0\0\0\0heic"));
        assert!(!is_heic(b"\0\0\0\x14ftypheic\0\0\0\0"));
        assert!(decode(&HEIC[..32]).is_err());
        assert!(jpeg(MAIN10, 0).is_err());
    }

    fn check_colors(frame: &DynamicImage) {
        let (w, h) = frame.dimensions();
        let (red, blue) = if w > h {
            ((w / 4, h / 2), (w * 3 / 4, h / 2))
        } else {
            ((w / 2, h / 4), (w / 2, h * 3 / 4))
        };
        // Original sRGB samples, allowing for lossy HEVC and JPEG quantization.
        for ((x, y), expected) in [(red, [237, 47, 37]), (blue, [39, 82, 219])] {
            let actual = frame.get_pixel(x, y);
            for (i, value) in expected.into_iter().enumerate() {
                assert!(actual[i].abs_diff(value) <= 8, "{actual:?} vs {expected:?}");
            }
        }
    }

    #[test]
    fn display_rotation_is_applied_once() {
        // Same pixels as sample8, tagged by heif-enc --rotate-cw 90.
        let bytes = include_bytes!("../tests/fixtures/camera/rotated.heic");
        let encoded = jpeg(bytes, 4096).unwrap();
        for frame in [
            decode(bytes).unwrap(),
            image::load_from_memory(&encoded).unwrap(),
        ] {
            assert_eq!(frame.dimensions(), (64, 96));
            check_colors(&frame);
        }
    }

    #[test]
    fn still_color_depth_and_jpeg_size() {
        for bytes in [HEIC, MAIN10] {
            assert!(is_heic(bytes));
            let original = decode(bytes).unwrap();
            assert_eq!(original.dimensions(), (96, 64));
            check_colors(&original);
            let derived = jpeg(bytes, 48).unwrap();
            assert_eq!(
                image::guess_format(&derived).unwrap(),
                image::ImageFormat::Jpeg
            );
            let small = image::load_from_memory(&derived).unwrap();
            assert_eq!(small.dimensions(), (48, 32));
            check_colors(&small);
        }
    }
}
