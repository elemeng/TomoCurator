use ndarray::Array2;
use rayon::prelude::*;
use wide::f32x8;

/// Number of output bytes produced per SIMD lane block.
const SIMD_LANES: usize = 8;

/// Apply autocontrast to a 2D f32 image and return a row-major u8 array.
///
/// Pipeline:
/// 1. Robust min/max from percentiles (e.g. 0.1 / 99.9).
/// 2. Optional corner-median background subtraction (folded into the offset).
/// 3. Normalize to [0, 1], apply gamma, convert to u8.
///
/// The per-pixel map is vectorized 8 lanes at a time with `wide::f32x8`
/// (`powf_simd` for gamma, `f32x8::clamp`, `round_int` to i32) and threaded
/// over output rows with `rayon`. The tail of each row uses the scalar path.
pub fn autocontrast_minmax(
    img: &Array2<f32>,
    lower_percentile: f32,
    upper_percentile: f32,
    gamma: f32,
    bg_subtract: bool,
) -> Array2<u8> {
    let (h, w) = img.dim();
    if h == 0 || w == 0 {
        return Array2::zeros((h, w));
    }

    // Borrow contiguous storage when possible instead of always copying.
    let owned: Vec<f32>;
    let data: &[f32] = match img.as_slice() {
        Some(slice) => slice,
        None => {
            owned = img.iter().copied().collect();
            &owned
        }
    };

    let mut scratch = data.to_vec();
    let (min_val, max_val) =
        percentiles_unstable(&mut scratch, lower_percentile, upper_percentile);
    if (max_val - min_val).abs() < f32::EPSILON {
        return Array2::zeros((h, w));
    }
    drop(scratch);

    // Subtracting a background before normalizing is equivalent to shifting
    // the normalization offset by the same amount.
    let offset = if bg_subtract {
        min_val + corner_median(data, h, w)
    } else {
        min_val
    };
    let range = max_val - min_val;
    let inv_range = 1.0 / range;
    let apply_gamma = (gamma - 1.0).abs() > f32::EPSILON;

    // SIMD constants (broadcast once per stage, not per pixel).
    let offset_v = f32x8::splat(offset);
    let inv_range_v = f32x8::splat(inv_range);
    let gamma_v = f32x8::splat(gamma);
    let scale_v = f32x8::splat(255.0);
    let zero_v = f32x8::ZERO;
    let one_v = f32x8::ONE;

    let mut output = vec![0u8; h * w];
    output
        .par_chunks_mut(w)
        .enumerate()
        .for_each(|(y, out_row)| {
            let in_row = &data[y * w..(y + 1) * w];
            let simd_len = in_row.len() / SIMD_LANES * SIMD_LANES;
            let mut out_idx = 0;

            for chunk in in_row[..simd_len].chunks_exact(SIMD_LANES) {
                let values = f32x8::from_array([
                    chunk[0], chunk[1], chunk[2], chunk[3], chunk[4], chunk[5], chunk[6],
                    chunk[7],
                ]);
                let normalized = ((values - offset_v) * inv_range_v).clamp(zero_v, one_v);
                let corrected = if apply_gamma {
                    normalized.powf_simd(gamma_v)
                } else {
                    normalized
                };
                let quantized = (corrected * scale_v).round_int().to_array();
                for (i, value) in quantized.iter().enumerate() {
                    out_row[out_idx + i] = (*value).clamp(0, 255) as u8;
                }
                out_idx += SIMD_LANES;
            }

            // Scalar tail for the last < 8 pixels of the row.
            for &v in &in_row[simd_len..] {
                let normalized = ((v - offset) * inv_range).clamp(0.0, 1.0);
                let corrected = if apply_gamma {
                    normalized.powf(gamma)
                } else {
                    normalized
                };
                out_row[out_idx] = (corrected * 255.0).round() as u8;
                out_idx += 1;
            }
        });

    Array2::from_shape_vec((h, w), output).expect("output dimensions match input")
}

/// Median of the four 10×10 image corners, used for optional background removal.
fn corner_median(data: &[f32], h: usize, w: usize) -> f32 {
    const C: usize = 10;
    let rows = C.min(h);
    let cols = C.min(w);
    let h_start = h.saturating_sub(rows);
    let w_start = w.saturating_sub(cols);

    let mut corners = Vec::with_capacity(4 * rows * cols);
    for &(y0, x0) in &[
        (0, 0),
        (h_start, 0),
        (0, w_start),
        (h_start, w_start),
    ] {
        for y in y0..y0 + rows {
            let row_start = y * w;
            corners.extend_from_slice(&data[row_start + x0..row_start + x0 + cols]);
        }
    }
    if corners.is_empty() {
        return 0.0;
    }

    let mid = corners.len() / 2;
    let (_, &mut value, _) = corners.select_nth_unstable_by(mid, |a, b| {
        a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal)
    });
    value
}

/// Compute two percentiles in one pass, sharing the scratch buffer.
fn percentiles_unstable(values: &mut [f32], low_p: f32, high_p: f32) -> (f32, f32) {
    if values.is_empty() {
        return (0.0, 0.0);
    }
    let n = values.len();
    let low_idx = (((low_p / 100.0) * (n - 1) as f32).round() as usize).clamp(0, n - 1);
    let high_idx = (((high_p / 100.0) * (n - 1) as f32).round() as usize).clamp(0, n - 1);
    let (low_idx, high_idx) = if low_idx <= high_idx {
        (low_idx, high_idx)
    } else {
        (high_idx, low_idx)
    };

    let (_, &mut hi, _) = values.select_nth_unstable_by(high_idx, cmp_f32);
    let high = hi;
    if low_idx == high_idx {
        return (high, high);
    }
    let (_, &mut lo, _) = values[..high_idx].select_nth_unstable_by(low_idx, cmp_f32);
    (lo, high)
}

fn cmp_f32(a: &f32, b: &f32) -> std::cmp::Ordering {
    a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalizes_min_max_to_full_range() {
        let img = Array2::from_shape_vec((2, 2), vec![0.0, 1.0, 2.0, 3.0]).expect("build array");
        let out = autocontrast_minmax(&img, 0.0, 100.0, 1.0, false);
        assert_eq!(out[[0, 0]], 0);
        assert_eq!(out[[1, 1]], 255);
    }

    #[test]
    fn uniform_image_returns_zeros() {
        let img = Array2::from_elem((4, 4), 5.0f32);
        let out = autocontrast_minmax(&img, 0.1, 99.9, 0.75, true);
        assert!(out.iter().all(|&v| v == 0));
    }
}
