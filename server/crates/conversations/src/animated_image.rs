//! Shared validation and bounded raster thumbnails for browser image surfaces.
use image::{
    AnimationDecoder, DynamicImage, Frame, Frames, ImageDecoder, ImageError, ImageFormat,
    ImageResult, Limits,
    codecs::{
        gif::{GifDecoder, GifEncoder, Repeat},
        png::PngDecoder,
        webp::WebPDecoder,
    },
    error::{DecodingError, LimitError, LimitErrorKind},
    metadata::LoopCount,
};
use std::io::{BufRead, Cursor, Seek, Write};

const MAX_EDGE: u32 = 8192;
const MAX_CANVAS_PIXELS: u64 = 12_000_000;
const MAX_TOTAL_PIXELS: u64 = 150_000_000;
const MAX_FRAMES: usize = 240;
const MAX_SOURCE_BYTES: usize = 50 * 1024 * 1024;
const MAX_THUMBNAIL_BYTES: usize = 4 * 1024 * 1024;
const MAX_THUMBNAIL_EDGE: u32 = 1024;

pub struct Animation<'a> {
    dimensions: (u32, u32),
    repeat: Option<Repeat>,
    gif_frames: Option<usize>,
    frames: Frames<'a>,
}

fn limit() -> ImageError {
    ImageError::Limits(LimitError::from_kind(LimitErrorKind::InsufficientMemory))
}

fn invalid(
    format: ImageFormat,
    error: impl Into<Box<dyn std::error::Error + Send + Sync>>,
) -> ImageError {
    ImageError::Decoding(DecodingError::new(format.into(), error))
}

fn limits() -> Limits {
    let mut limits = Limits::default();
    limits.max_image_width = Some(65_536);
    limits.max_image_height = Some(65_536);
    limits.max_alloc = Some(160 * 1024 * 1024);
    limits
}

fn canvas((width, height): (u32, u32)) -> ImageResult<()> {
    if width == 0
        || height == 0
        || width > MAX_EDGE
        || height > MAX_EDGE
        || u64::from(width) * u64::from(height) > MAX_CANVAS_PIXELS
    {
        return Err(limit());
    }
    Ok(())
}

fn frame_limit((width, height): (u32, u32)) -> usize {
    MAX_FRAMES.min((MAX_TOTAL_PIXELS / (u64::from(width) * u64::from(height))) as usize)
}

fn repeat(count: LoopCount) -> Option<Repeat> {
    match count {
        LoopCount::Infinite => Some(Repeat::Infinite),
        LoopCount::Finite(n) if n.get() == 1 => None,
        LoopCount::Finite(n) => Some(Repeat::Finite((n.get() - 1).try_into().unwrap_or(u16::MAX))),
    }
}

struct GifHeader {
    dimensions: (u32, u32),
    repeat: Option<Repeat>,
    count: usize,
}

fn gif_header(source: &mut (impl BufRead + Seek)) -> ImageResult<GifHeader> {
    let mut options = gif::DecodeOptions::new();
    options.check_frame_consistency(true);
    options.skip_frame_decoding(true);
    let gif = |error| invalid(ImageFormat::Gif, error);
    let mut decoder = options.read_info(source).map_err(gif)?;
    let dimensions = (u32::from(decoder.width()), u32::from(decoder.height()));
    canvas(dimensions)?;
    let max_frames = frame_limit(dimensions);
    let mut frames = 0;
    while let Some(frame) = decoder.next_frame_info().map_err(gif)? {
        frames += 1;
        if frame.width == 0 || frame.height == 0 || frames > max_frames {
            return Err(limit());
        }
    }
    if frames == 0 {
        return Err(invalid(ImageFormat::Gif, "missing GIF frames"));
    }
    let repeat = match decoder.repeat() {
        gif::Repeat::Finite(0) => None,
        gif::Repeat::Finite(n) => Some(Repeat::Finite(n)),
        gif::Repeat::Infinite => Some(Repeat::Infinite),
    };
    Ok(GifHeader {
        dimensions,
        repeat,
        count: frames,
    })
}

/// A GIF, animated PNG or animated WebP with bounded decoding.
/// A single-frame GIF also returns an animation so its original format can be preserved.
pub fn read<'a>(
    mut source: impl BufRead + Seek + 'a,
    format: ImageFormat,
) -> ImageResult<Option<Animation<'a>>> {
    let mut gif_frames = None;
    let (dimensions, repeat, frames) = match format {
        ImageFormat::Gif => {
            let at = source.stream_position()?;
            let header = gif_header(&mut source)?;
            gif_frames = Some(header.count);
            source.seek(std::io::SeekFrom::Start(at))?;
            let mut decoder = GifDecoder::new(source)?;
            decoder.set_limits(limits())?;
            (header.dimensions, header.repeat, decoder.into_frames())
        }
        ImageFormat::Png => {
            let decoder = PngDecoder::with_limits(source, limits())?;
            if !decoder.is_apng()? {
                return Ok(None);
            }
            let dimensions = decoder.dimensions();
            canvas(dimensions)?;
            let decoder = decoder.apng()?;
            (
                dimensions,
                repeat(decoder.loop_count()),
                decoder.into_frames(),
            )
        }
        ImageFormat::WebP => {
            let decoder = WebPDecoder::new(source)?;
            if !decoder.has_animation() {
                return Ok(None);
            }
            let dimensions = decoder.dimensions();
            canvas(dimensions)?;
            (
                dimensions,
                repeat(decoder.loop_count()),
                decoder.into_frames(),
            )
        }
        _ => return Ok(None),
    };
    Ok(Some(Animation {
        dimensions,
        repeat,
        gif_frames,
        frames,
    }))
}

/// Validate all animation frames before preserving the uploaded bytes.
/// Static and unrecognized formats return None for the caller's own handling.
pub fn validate(bytes: &[u8]) -> ImageResult<Option<(u32, u32)>> {
    if bytes.len() > MAX_SOURCE_BYTES {
        return Err(limit());
    }
    let Ok(format) = image::guess_format(bytes) else {
        return Ok(None);
    };
    read(Cursor::new(bytes), format)?
        .map(|animation| {
            let dimensions = animation.dimensions;
            animation.scan(|_| Ok(()))?;
            Ok(dimensions)
        })
        .transpose()
}

impl Animation<'_> {
    fn scan(self, mut consume: impl FnMut(Frame) -> ImageResult<()>) -> ImageResult<()> {
        let max_frames = frame_limit(self.dimensions);
        let mut count = 0;
        for frame in self.frames {
            if count == max_frames {
                return Err(limit());
            }
            let frame = frame?;
            if frame.buffer().dimensions() != self.dimensions {
                return Err(limit());
            }
            consume(frame)?;
            count += 1;
        }
        if count == 0 {
            return Err(ImageError::IoError(
                std::io::ErrorKind::UnexpectedEof.into(),
            ));
        }
        Ok(())
    }

    /// The representative frame is only available after all frames were validated.
    pub fn first_frame(self) -> ImageResult<DynamicImage> {
        let mut first = None;
        self.scan(|frame| {
            if first.is_none() {
                first = Some(DynamicImage::ImageRgba8(frame.into_buffer()));
            }
            Ok(())
        })?;
        first.ok_or_else(|| ImageError::IoError(std::io::ErrorKind::UnexpectedEof.into()))
    }

    /// Encode composed frames as a GIF thumbnail. Never copy source metadata
    /// into a preview, and bound the rendered dimensions and encoded bytes.
    pub fn thumbnail(self, width: u32, height: u32) -> ImageResult<Vec<u8>> {
        self.thumbnail_with_limit(width, height, MAX_THUMBNAIL_BYTES)?
            .ok_or_else(limit)
    }

    pub(crate) fn thumbnail_with_limit(
        self,
        width: u32,
        height: u32,
        max_bytes: usize,
    ) -> ImageResult<Option<Vec<u8>>> {
        if width == 0 || height == 0 {
            return Err(limit());
        }
        let mut out = BoundedOutput {
            bytes: Vec::new(),
            max_bytes,
            exceeded: false,
        };
        {
            let (mut width, mut height) = (
                width.min(MAX_THUMBNAIL_EDGE),
                height.min(MAX_THUMBNAIL_EDGE),
            );
            if let Some(count) = self.gif_frames {
                // A tiny source can use partial frames. The composed frames
                // are full canvases. Fit them to the byte budget before
                // quantizing instead of dropping frames or retrying decoding.
                let per_frame = max_bytes.saturating_sub(128) / count;
                let pixels = (per_frame.saturating_sub(1024) / 2).max(16 * 16);
                let (w, h) = self.dimensions;
                let scale = (pixels as f64 / (f64::from(w) * f64::from(h))).sqrt();
                if scale < 1.0 {
                    width = width.min(((f64::from(w) * scale) as u32).max(1));
                    height = height.min(((f64::from(h) * scale) as u32).max(1));
                }
            }
            let mut encoder = GifEncoder::new_with_speed(&mut out, 20);
            if let Some(repeat) = self.repeat {
                encoder.set_repeat(repeat)?;
            }
            let mut fits = true;
            self.scan(|frame| {
                if fits {
                    let delay = frame.delay();
                    let mut raster = DynamicImage::ImageRgba8(frame.into_buffer());
                    if raster.width() > width || raster.height() > height {
                        raster = raster.thumbnail(width, height);
                    }
                    match encoder.encode_frame(Frame::from_parts(raster.into_rgba8(), 0, 0, delay))
                    {
                        Err(ImageError::IoError(err))
                            if err.kind() == std::io::ErrorKind::FileTooLarge =>
                        {
                            fits = false
                        }
                        result => result?,
                    }
                }
                Ok(())
            })?;
        }
        Ok((!out.exceeded).then_some(out.bytes))
    }
}

struct BoundedOutput {
    bytes: Vec<u8>,
    max_bytes: usize,
    exceeded: bool,
}

impl Write for BoundedOutput {
    fn write(&mut self, data: &[u8]) -> std::io::Result<usize> {
        if self.exceeded || data.len() > self.max_bytes - self.bytes.len() {
            self.exceeded = true;
            return Err(std::io::ErrorKind::FileTooLarge.into());
        }
        self.bytes.write(data)
    }

    fn flush(&mut self) -> std::io::Result<()> {
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use image::{Delay, Rgba, RgbaImage};

    fn gif(repeat: Option<Repeat>, count: usize) -> Vec<u8> {
        let mut bytes = Vec::new();
        {
            let mut gif = GifEncoder::new(&mut bytes);
            if let Some(repeat) = repeat {
                gif.set_repeat(repeat).unwrap();
            }
            for i in 0..count {
                let color = if i % 2 == 0 {
                    Rgba([255, 0, 0, 255])
                } else {
                    Rgba([0, 0, 255, 255])
                };
                gif.encode_frame(Frame::from_parts(
                    RgbaImage::from_pixel(8, 4, color),
                    0,
                    0,
                    Delay::from_numer_denom_ms(if i == 0 { 70 } else { 190 }, 1),
                ))
                .unwrap();
            }
        }
        bytes
    }

    #[test]
    fn gif_thumbnail_retains_motion_delay_and_repeat() {
        for (repeat, expected) in [
            (None, gif::Repeat::Finite(0)),
            (Some(Repeat::Infinite), gif::Repeat::Infinite),
            (Some(Repeat::Finite(4)), gif::Repeat::Finite(4)),
        ] {
            let bytes = gif(repeat, 2);
            assert_eq!(validate(&bytes).unwrap(), Some((8, 4)));
            let animation = read(Cursor::new(bytes), ImageFormat::Gif).unwrap().unwrap();
            let preview = animation.thumbnail(4, 4).unwrap();
            let mut header = Cursor::new(&preview);
            let decoder = gif::DecodeOptions::new().read_info(&mut header).unwrap();
            assert_eq!(decoder.repeat(), expected);
            let frames = GifDecoder::new(Cursor::new(preview))
                .unwrap()
                .into_frames()
                .collect_frames()
                .unwrap();
            assert_eq!(frames.len(), 2);
            assert_eq!(frames[0].delay().numer_denom_ms(), (70, 1));
            assert_eq!(frames[1].delay().numer_denom_ms(), (190, 1));
            assert_eq!(frames[0].buffer().dimensions(), (4, 2));
            assert_ne!(
                frames[0].buffer().get_pixel(0, 0),
                frames[1].buffer().get_pixel(0, 0)
            );
        }
    }

    #[test]
    fn gif_frame_count_resolution_and_truncation_are_bounded() {
        assert!(validate(&gif(None, MAX_FRAMES + 1)).is_err());

        let mut too_wide = gif(None, 2);
        too_wide[6..8].copy_from_slice(&((MAX_EDGE + 1) as u16).to_le_bytes());
        assert!(validate(&too_wide).is_err());

        let mut truncated = gif(None, 2);
        truncated.truncate(truncated.len() - 3);
        assert!(validate(&truncated).is_err());
    }

    #[test]
    fn png_and_webp_animations_are_validated_and_rendered() {
        // Both synthetic originals contain a red 2×2 frame followed by a blue one.
        for (format, source) in [
            (
                ImageFormat::Png,
                &include_bytes!("animated_image/two-frames.apng")[..],
            ),
            (
                ImageFormat::WebP,
                &include_bytes!("animated_image/two-frames.webp")[..],
            ),
        ] {
            assert_eq!(validate(source).unwrap(), Some((2, 2)));
            let animation = read(Cursor::new(source), format).unwrap().unwrap();
            let preview = animation.thumbnail(2, 2).unwrap();
            let frames = GifDecoder::new(Cursor::new(preview))
                .unwrap()
                .into_frames()
                .collect_frames()
                .unwrap();
            assert_eq!(frames.len(), 2);
            assert_eq!(frames[0].delay().numer_denom_ms(), (80, 1));
            assert_eq!(frames[1].delay().numer_denom_ms(), (140, 1));
            assert_eq!(frames[0].buffer().get_pixel(0, 0), &Rgba([255, 0, 0, 255]));
            assert_eq!(frames[1].buffer().get_pixel(0, 0), &Rgba([0, 0, 255, 255]));
        }
    }

    #[test]
    fn scales_long_gif_for_the_preview_budget_without_discarding_frames() {
        let mut bytes = vec![];
        {
            let mut gif = GifEncoder::new(&mut bytes);
            for n in 0..24 {
                gif.encode_frame(Frame::new(RgbaImage::from_pixel(
                    128,
                    64,
                    Rgba([n, 64, 128, 255]),
                )))
                .unwrap();
            }
        }
        let animation = read(Cursor::new(bytes), ImageFormat::Gif).unwrap().unwrap();
        let preview = animation
            .thumbnail_with_limit(128, 64, 48 * 1024)
            .unwrap()
            .unwrap();
        let decoder = GifDecoder::new(Cursor::new(preview)).unwrap();
        assert!(decoder.dimensions().0 < 128);
        assert_eq!(decoder.into_frames().collect_frames().unwrap().len(), 24);
    }

    #[test]
    fn small_inline_budget_never_returns_a_truncated_animation() {
        let bytes = gif(Some(Repeat::Infinite), 2);
        let animation = read(Cursor::new(&bytes), ImageFormat::Gif)
            .unwrap()
            .unwrap();
        assert!(animation.thumbnail_with_limit(8, 4, 24).unwrap().is_none());

        let animation = read(Cursor::new(&bytes), ImageFormat::Gif)
            .unwrap()
            .unwrap();
        assert!(animation.thumbnail(0, 4).is_err());
    }
}
