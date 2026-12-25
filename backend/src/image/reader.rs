use ndarray::Array2;
use std::path::Path;

/// Read a single-slice MRC/TIFF image file as a 2D f32 array.
///
/// Supports `.mrc`, `.mrcs`, `.rec` (MRC/CCP4) and `.tif`, `.tiff` (TIFF).
/// Only single-slice MRC files (nz == 1) are accepted; multi-slice volumes
/// return an explicit error so the caller can surface it in the UI.
pub fn read_image(path: &str) -> Result<Array2<f32>, String> {
    let p = Path::new(path);
    let ext = p
        .extension()
        .ok_or_else(|| format!("cannot extract extension from path: {path}"))?
        .to_str()
        .ok_or_else(|| format!("non-UTF-8 extension in path: {path}"))?
        .to_lowercase();

    match ext.as_str() {
        "mrc" | "mrcs" | "rec" => read_mrc_slice(path),
        "tif" | "tiff" => read_tiff(path),
        _ => Err(format!("unsupported image format: {ext}")),
    }
}

fn read_mrc_slice(path: &str) -> Result<Array2<f32>, String> {
    let reader =
        mrc::Reader::open(path).map_err(|e| format!("failed to open MRC file {path}: {e}"))?;
    let shape = reader.shape();
    if shape.nz != 1 {
        return Err(format!(
            "MRC file {path} has {} slices; only single-slice MRC (nz = 1) is supported",
            shape.nz
        ));
    }
    let nx = shape.nx;
    let ny = shape.ny;
    let slice_len = nx * ny;
    if slice_len == 0 {
        return Err(format!("MRC file {path}: empty slice dimensions"));
    }

    // Read the single slice zero-copy. `subregion` yields a borrowed DataView
    // for native-endian files; Float16 (EER detector) and integer modes are
    // then converted in parallel chunks using vectorized slice kernels.
    let block = reader
        .subregion([0, 0, 0], [nx, ny, 1])
        .map_err(|e| format!("failed to read MRC slice from {path}: {e}"))?;
    let flat: Vec<f32> = {
        use mrc::DataView;
        match block.data() {
            DataView::Float32(slice) => slice.to_vec(),
            DataView::Float16(slice) => convert_f16_parallel(slice),
            DataView::Int8(slice) => convert_par(slice, |v| v as f32),
            DataView::Int16(slice) => convert_par(slice, |v| v as f32),
            DataView::Uint16(slice) => convert_par(slice, |v| v as f32),
            _ => {
                reader
                    .convert::<f32>()
                    .subregion([0, 0, 0], [nx, ny, 1])
                    .map_err(|e| format!("failed to read MRC slice from {path}: {e}"))?
                    .data
            }
        }
    };

    if flat.len() != slice_len {
        return Err(format!(
            "MRC file {path}: expected {slice_len} pixels but got {}",
            flat.len()
        ));
    }

    Array2::from_shape_vec((ny, nx), flat)
        .map_err(|e| format!("failed to create array from MRC data from {path}: {e}"))
}

/// Chunk size (elements) for parallel slice conversions.
const CONVERT_CHUNK: usize = 65_536;

/// Parallel conversion of an `f16` slice to `f32`, using `half`'s
/// F16C (x86) / NEON (aarch64) vectorized slice conversion.
fn convert_f16_parallel(src: &[mrc::f16]) -> Vec<f32> {
    use half::slice::HalfFloatSliceExt;
    use rayon::prelude::*;

    let mut dst = vec![0.0f32; src.len()];
    dst.par_chunks_mut(CONVERT_CHUNK)
        .enumerate()
        .for_each(|(chunk_idx, out)| {
            let start = chunk_idx * CONVERT_CHUNK;
            src[start..start + out.len()].convert_to_f32_slice(out);
        });
    dst
}

/// Parallel conversion of an integer slice to `f32`.
fn convert_par<T: Copy + Send + Sync>(src: &[T], cast: fn(T) -> f32) -> Vec<f32> {
    use rayon::prelude::*;

    src.par_chunks(CONVERT_CHUNK)
        .map(|chunk| chunk.iter().map(|&v| cast(v)).collect::<Vec<f32>>())
        .collect::<Vec<_>>()
        .concat()
}

fn read_tiff(path: &str) -> Result<Array2<f32>, String> {
    let img = image::ImageReader::open(path)
        .map_err(|e| format!("failed to open TIFF file {path}: {e}"))?
        .decode()
        .map_err(|e| format!("failed to decode TIFF file {path}: {e}"))?;
    let gray = img.to_luma32f();
    let (width, height) = gray.dimensions();
    let data: Vec<f32> = gray.into_raw();
    Array2::from_shape_vec((height as usize, width as usize), data)
        .map_err(|e| format!("failed to create array from TIFF data from {path}: {e}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_dir() -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!("tomocurator-reader-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).expect("create temp directory");
        dir
    }

    #[test]
    fn reads_single_slice_mrc() {
        let dir = temp_dir();
        let path = dir.join("one_slice.mrc");
        let data: Vec<f32> = (0..16).map(|i| i as f32).collect();
        mrc::write_as(&path, &data, [4, 4, 1]).expect("write test MRC");

        let image = read_image(path.to_str().expect("utf-8 path")).expect("read slice");
        assert_eq!(image.dim(), (4, 4));
        assert!((image[[1, 2]] - 6.0).abs() < 1e-6);

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn rejects_multi_slice_mrc_with_clear_error() {
        let dir = temp_dir();
        let path = dir.join("two_slices.mrc");
        let data = vec![0.0f32; 4 * 4 * 2];
        mrc::write_as(&path, &data, [4, 4, 2]).expect("write test MRC");

        let err = read_image(path.to_str().expect("utf-8 path"))
            .expect_err("multi-slice MRC must be rejected");
        assert!(
            err.contains("2 slices") && err.contains("single-slice"),
            "unexpected error: {err}"
        );

        let _ = std::fs::remove_dir_all(&dir);
    }
}
