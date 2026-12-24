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

/// Precompute normalized Lanczos-3 weights for one resize axis.
///
/// Returns `(first_input_index, weights)` for each output coordinate. The
/// filter support is scaled by `max(1, in_len / out_len)` so downscaling
/// widens the kernel (proper anti-aliasing) and upscaling keeps the 3-lobe
/// kernel.
fn build_weights(in_len: usize, out_len: usize) -> Vec<(usize, Vec<f32>)> {
    let ratio = in_len as f32 / out_len as f32;
    let scale = ratio.max(1.0);
    let support = 3.0 * scale;

    (0..out_len)
        .map(|out_idx| {
            let center = (out_idx as f32 + 0.5) * ratio;
            let center_minus = center - 0.5;
            let left = ((center - support).floor() as i64).clamp(0, in_len as i64 - 1) as usize;
            let right =
                ((center + support).ceil() as i64).clamp(left as i64 + 1, in_len as i64) as usize;

            let mut weights: Vec<f32> = (left..right)
                .map(|i| lanczos3((i as f32 - center_minus) / scale))
                .collect();
            let sum: f32 = weights.iter().sum();
            if sum.abs() > f32::EPSILON {
                for w in &mut weights {
                    *w /= sum;
                }
            }
            (left, weights)
        })
        .collect()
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
pub fn resize_lanczos3(
    arr: &Array2<f32>,
    new_w: usize,
    new_h: usize,
) -> Array2<f32> {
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

    let weights_y = build_weights(h, new_h);
    let weights_x = build_weights(w, new_w);

    // Pass 1: vertical resize -> (new_h, w), SIMD across x.
    let mut vertical = vec![0.0f32; new_h * w];
    vertical
        .par_chunks_mut(w)
        .enumerate()
        .for_each(|(out_y, out_row)| {
            let (first_y, weights) = &weights_y[out_y];
            let simd_len = w / 8 * 8;

            for x in (0..simd_len).step_by(8) {
                let mut acc = f32x8::ZERO;
                for (i, &weight) in weights.iter().enumerate() {
                    let row_start = (first_y + i) * w + x;
                    let values = f32x8::from_array([
                        data[row_start],
                        data[row_start + 1],
                        data[row_start + 2],
                        data[row_start + 3],
                        data[row_start + 4],
                        data[row_start + 5],
                        data[row_start + 6],
                        data[row_start + 7],
                    ]);
                    acc = values.mul_add(f32x8::splat(weight), acc);
                }
                let sums = acc.to_array();
                out_row[x..x + 8].copy_from_slice(&sums);
            }

            for x in simd_len..w {
                let mut sum = 0.0f32;
                for (i, &weight) in weights.iter().enumerate() {
                    sum += data[(first_y + i) * w + x] * weight;
                }
                out_row[x] = sum;
            }
        });

    // Pass 2: horizontal resize -> (new_h, new_w), parallel over rows.
    let mut output = vec![0.0f32; new_h * new_w];
    output
        .par_chunks_mut(new_w)
        .enumerate()
        .for_each(|(out_y, out_row)| {
            let in_row = &vertical[out_y * w..(out_y + 1) * w];
            for (out_x, cell) in out_row.iter_mut().enumerate() {
                let (first_x, weights) = &weights_x[out_x];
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
        let src: Vec<f32> = (0..h * w).map(|i| ((i * 37) % 101) as f32 / 100.0).collect();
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
