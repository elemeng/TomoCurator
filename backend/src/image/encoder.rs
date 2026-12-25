use image::codecs::webp::WebPEncoder;
use image::{ExtendedColorType, ImageEncoder};
use ndarray::Array2;
use std::io::Cursor;
use std::path::{Path, PathBuf};

/// Output image format for previews.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ImageFormat {
    WebP,
    Png,
}

impl ImageFormat {
    pub fn from_query(value: Option<&str>) -> Self {
        match value.map(str::to_ascii_lowercase).as_deref() {
            Some("png") => Self::Png,
            _ => Self::WebP,
        }
    }

    pub fn extension(self) -> &'static str {
        match self {
            Self::WebP => "webp",
            Self::Png => "png",
        }
    }

    pub fn content_type(self) -> &'static str {
        match self {
            Self::WebP => "image/webp",
            Self::Png => "image/png",
        }
    }
}

fn row_major_u8(img: &Array2<u8>) -> (Vec<u8>, u32, u32) {
    let (h, w) = img.dim();
    let data: Vec<u8> = img.as_standard_layout().iter().copied().collect();
    (data, w as u32, h as u32)
}

/// Encode a u8 grayscale array as lossless WebP bytes.
pub fn encode_webp(img: &Array2<u8>) -> Result<Vec<u8>, String> {
    let (data, width, height) = row_major_u8(img);
    if width == 0 || height == 0 {
        return Err(format!("cannot encode empty image {width}x{height}"));
    }

    let mut buffer = Vec::new();
    WebPEncoder::new_lossless(Cursor::new(&mut buffer))
        .write_image(&data, width, height, ExtendedColorType::L8)
        .map_err(|e| format!("failed to encode WebP: {e}"))?;
    Ok(buffer)
}

/// Encode a u8 grayscale array as PNG bytes (fast compression).
pub fn encode_png(img: &Array2<u8>) -> Result<Vec<u8>, String> {
    use image::codecs::png::{CompressionType, FilterType, PngEncoder};
    let (data, width, height) = row_major_u8(img);
    if width == 0 || height == 0 {
        return Err(format!("cannot encode empty image {width}x{height}"));
    }

    let mut buffer = Vec::new();
    PngEncoder::new_with_quality(
        Cursor::new(&mut buffer),
        CompressionType::Fast,
        FilterType::Adaptive,
    )
    .write_image(&data, width, height, ExtendedColorType::L8)
    .map_err(|e| format!("failed to encode PNG: {e}"))?;
    Ok(buffer)
}

/// Encode a u8 grayscale array in the requested preview format.
pub fn encode_image(img: &Array2<u8>, format: ImageFormat) -> Result<Vec<u8>, String> {
    match format {
        ImageFormat::WebP => encode_webp(img),
        ImageFormat::Png => encode_png(img),
    }
}

/// Build the on-disk cache path for an encoded preview.
pub fn cache_disk_path(
    png_dir: &str,
    ts_id: &str,
    frame_id: i32,
    bin: i32,
    format: ImageFormat,
) -> PathBuf {
    Path::new(png_dir)
        .join(ts_id)
        .join(format!("bin{bin}"))
        .join(format!("frame_{frame_id:04}.{}", format.extension()))
}

/// Write encoded preview bytes atomically (write a unique temp file then rename).
///
/// The temp name includes process id and a monotonic counter so parallel
/// renders of the same frame can never clobber each other's temp file.
pub fn save_encoded(data: &[u8], path: &Path) -> Result<(), String> {
    use std::sync::atomic::{AtomicU64, Ordering};
    static NEXT_TMP: AtomicU64 = AtomicU64::new(0);

    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)
            .map_err(|e| format!("failed to create directory {}: {e}", parent.display()))?;
    }
    let ext = path.extension().and_then(|e| e.to_str()).unwrap_or("bin");
    let tmp = path.with_extension(format!(
        "{ext}.{}.{}.tmp",
        std::process::id(),
        NEXT_TMP.fetch_add(1, Ordering::Relaxed)
    ));
    std::fs::write(&tmp, data).map_err(|e| format!("failed to write {}: {e}", tmp.display()))?;
    std::fs::rename(&tmp, path).map_err(|e| format!("failed to rename {}: {e}", tmp.display()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn webp_and_png_encoders_produce_decodable_images() {
        let img = Array2::from_shape_vec((4, 4), (0..16).map(|v| (v * 16) as u8).collect())
            .expect("build array");

        let webp = encode_webp(&img).expect("encode webp");
        assert!(webp.len() > 12);
        assert_eq!(&webp[..4], b"RIFF");
        let decoded = image::load_from_memory_with_format(&webp, image::ImageFormat::WebP)
            .expect("decode webp")
            .to_luma8();
        assert_eq!(decoded.dimensions(), (4, 4));
        assert_eq!(
            decoded.into_raw(),
            img.as_standard_layout()
                .iter()
                .copied()
                .collect::<Vec<u8>>()
        );

        let png = encode_png(&img).expect("encode png");
        assert_eq!(&png[..8], b"\x89PNG\r\n\x1a\n");
        let decoded = image::load_from_memory_with_format(&png, image::ImageFormat::Png)
            .expect("decode png")
            .to_luma8();
        assert_eq!(decoded.dimensions(), (4, 4));
    }
}
