use ndarray::Array2;
use rayon::prelude::*;
use wide::f32x8;

/// Lanczos-3 windowed sinc kernel.
fn lanczos3(x: f32) -> f32 {
    if x == 0.0 {
        return 1.0;
    }
    let ax = x.abs();
    if ax >= 3.0 {
        return 0.0;
    }
    let pix = std::f32::consts::PI * x;
    let a = pix.sin() / pix;
    let b = (pix / 3.0).sin() / (pix / 3.0);
    a * b
}

/// Precomputed normalized Lanczos-3 taps for one resize axis.
///
/// Stored as flat slices (`offsets` is `out_len + 1` long) so the inner loops
/// read a single contiguous weight buffer instead of chasing per-pixel `Vec`s.
struct AxisWeights {
    first: Vec<usize>,
    offsets: Vec<usize>,
    values: Vec<f32>,
}

impl AxisWeights {
    fn build(in_len: usize, out_len: usize) -> Self {
        let ratio = in_len as f32 / out_len as f32;
        let scale = ratio.max(1.0);
        let support = 3.0 * scale;

        let mut first = Vec::with_capacity(out_len);
        let mut offsets = Vec::with_capacity(out_len + 1);
        let mut values = Vec::new();
        offsets.push(0);

        for out_idx in 0..out_len {
            let center = (out_idx as f32 + 0.5) * ratio;
            let center_minus = center - 0.5;
            let left = ((center - support).floor() as i64).clamp(0, in_len as i64 - 1) as usize;
            let right =
                ((center + support).ceil() as i64).clamp(left as i64 + 1, in_len as i64) as usize;

            let start = values.len();
            values.extend((left..right).map(|i| lanczos3((i as f32 - center_minus) / scale)));
            let sum: f32 = values[start..].iter().sum();
            if sum.abs() > f32::EPSILON {
                for w in &mut values[start..] {
                    *w /= sum;
                }
            }
            first.push(left);
            offsets.push(values.len());
        }

        Self {
            first,
            offsets,
            values,
        }
    }

    #[inline]
    fn taps(&self, out_idx: usize) -> (usize, &[f32]) {
        let start = self.offsets[out_idx];
        let end = self.offsets[out_idx + 1];
        (self.first[out_idx], &self.values[start..end])
    }
}

/// Resize a 2D f32 image to `new_w × new_h` with a Lanczos-3 filter.
///
/// Separable two-pass implementation:
/// 1. Vertical pass over output rows, vectorized across columns with
///    `wide::f32x8` (the row weight is constant across the whole row) and
///    parallelized with `rayon`.
/// 2. Horizontal pass over output rows, parallelized with `rayon`.
///
/// Values are not clamped: the caller's contrast step clamps to `[0, 1]`.
pub fn resize_lanczos3(arr: &Array2<f32>, new_w: usize, new_h: usize) -> Array2<f32> {
    let (h, w) = arr.dim();
    if h == 0 || w == 0 || new_h == 0 || new_w == 0 {
        return Array2::zeros((new_h, new_w));
    }
    if h == new_h && w == new_w {
        return arr.clone();
    }

    // Borrow contiguous storage when possible instead of always copying.
    let owned: Vec<f32>;
    let data: &[f32] = match arr.as_slice() {
        Some(slice) => slice,
        None => {
            owned = arr.iter().copied().collect();
            &owned
        }
    };

    let weights_y = AxisWeights::build(h, new_h);
    let weights_x = AxisWeights::build(w, new_w);

    // Pass 1: vertical resize -> (new_h, w), SIMD across x.
    //
    // Weights are broadcast once per tap; four `f32x8` accumulators (32
    // columns) are kept in registers across all taps to hide FMA latency and
    // keep each source row access sequential.
    let mut vertical = vec![0.0f32; new_h * w];
    vertical
        .par_chunks_mut(w)
        .enumerate()
        .for_each(|(out_y, out_row)| {
            let (first_y, weights) = weights_y.taps(out_y);
            let taps = weights.len();
            let src = &data[first_y * w..(first_y + taps) * w];
            let simd_len = w / 32 * 32;

            for x in (0..simd_len).step_by(32) {
                let mut acc0 = f32x8::ZERO;
                let mut acc1 = f32x8::ZERO;
                let mut acc2 = f32x8::ZERO;
                let mut acc3 = f32x8::ZERO;

                for (i, &weight) in weights.iter().enumerate() {
                    let row = &src[i * w + x..i * w + x + 32];
                    let wv = f32x8::splat(weight);
                    let v0 = f32x8::from_array([
                        row[0], row[1], row[2], row[3], row[4], row[5], row[6], row[7],
                    ]);
                    let v1 = f32x8::from_array([
                        row[8], row[9], row[10], row[11], row[12], row[13], row[14], row[15],
                    ]);
                    let v2 = f32x8::from_array([
                        row[16], row[17], row[18], row[19], row[20], row[21], row[22], row[23],
                    ]);
                    let v3 = f32x8::from_array([
                        row[24], row[25], row[26], row[27], row[28], row[29], row[30], row[31],
                    ]);
                    acc0 = v0.mul_add(wv, acc0);
                    acc1 = v1.mul_add(wv, acc1);
                    acc2 = v2.mul_add(wv, acc2);
                    acc3 = v3.mul_add(wv, acc3);
                }

                out_row[x..x + 8].copy_from_slice(&acc0.to_array());
                out_row[x + 8..x + 16].copy_from_slice(&acc1.to_array());
                out_row[x + 16..x + 24].copy_from_slice(&acc2.to_array());
                out_row[x + 24..x + 32].copy_from_slice(&acc3.to_array());
            }

            // Remaining pixels (fewer than 32): scalar tail.
            for x in simd_len..w {
                let mut sum = 0.0f32;
                for (i, &weight) in weights.iter().enumerate() {
                    sum += src[i * w + x] * weight;
                }
                out_row[x] = sum;
            }
        });

    // Pass 2: horizontal resize -> (new_h, new_w), parallel over rows.
    // Plain scalar per-row loop: the horizontal taps are contiguous and the
    // earlier gather-based SIMD variant was slower than this due to per-lane
    // bounds checks, so it is kept simple.
    let mut output = vec![0.0f32; new_h * new_w];
    output
        .par_chunks_mut(new_w)
        .enumerate()
        .for_each(|(out_y, out_row)| {
            let in_row = &vertical[out_y * w..(out_y + 1) * w];
            for (out_x, cell) in out_row.iter_mut().enumerate() {
                let (first_x, weights) = weights_x.taps(out_x);
                let mut sum = 0.0f32;
                for (i, &weight) in weights.iter().enumerate() {
                    sum += in_row[first_x + i] * weight;
                }
                *cell = sum;
            }
        });

    Array2::from_shape_vec((new_h, new_w), output).expect("resized dimensions are consistent")
}

/// Downsample an array by `factor` with a Lanczos-3 filter.
///
/// Output shape is `(h / factor, w / factor)` (integer division), matching the
/// previous binning dimensions while replacing the box-averaging filter with
/// an anti-aliased Lanczos-3 resample.
pub fn bin_ndarray(arr: &Array2<f32>, factor: usize) -> Array2<f32> {
    if factor <= 1 {
        return arr.clone();
    }
    let (h, w) = arr.dim();
    let new_h = h / factor;
    let new_w = w / factor;
    if new_h == 0 || new_w == 0 {
        return Array2::zeros((new_h, new_w));
    }
    resize_lanczos3(arr, new_w, new_h)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn preserves_constant_and_dims() {
        let arr = Array2::from_elem((16, 16), 42.0f32);
        let out = bin_ndarray(&arr, 4);
        assert_eq!(out.dim(), (4, 4));
        assert!(out.iter().all(|&v| (v - 42.0).abs() < 1e-3));
    }

    #[test]
    fn trims_non_divisible_dimensions() {
        let arr = Array2::from_shape_vec((5, 5), vec![1.0f32; 25]).expect("build array");
        let binned = bin_ndarray(&arr, 2);
        assert_eq!(binned.dim(), (2, 2));
        assert!(binned.iter().all(|&v| (v - 1.0).abs() < 1e-3));
    }

    #[test]
    fn matches_image_crate_lanczos3() {
        let (h, w) = (24, 31);
        // image's f32 sampling path clamps to [0, 1], so keep the test fixture
        // in that range for an apples-to-apples comparison.
        let src: Vec<f32> = (0..h * w)
            .map(|i| ((i * 37) % 101) as f32 / 100.0)
            .collect();
        let arr = Array2::from_shape_vec((h, w), src.clone()).expect("build array");

        let (new_h, new_w) = (6, 8);
        let ours = resize_lanczos3(&arr, new_w, new_h);

        let buffer: image::ImageBuffer<image::Luma<f32>, Vec<f32>> =
            image::ImageBuffer::from_raw(w as u32, h as u32, src).expect("build image buffer");
        let reference = image::imageops::resize(
            &buffer,
            new_w as u32,
            new_h as u32,
            image::imageops::FilterType::Lanczos3,
        );

        for y in 0..new_h {
            for x in 0..new_w {
                let expected = reference.get_pixel(x as u32, y as u32).0[0];
                assert!(
                    (ours[[y, x]] - expected).abs() < 1e-2,
                    "at ({y},{x}): got {}, want {expected}",
                    ours[[y, x]]
                );
            }
        }
    }
}
