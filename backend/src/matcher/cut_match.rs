use std::path::Path;

use memchr::memmem;
use rayon::prelude::*;

/// Prefix/suffix cuts applied to filenames before matching.
///
/// The mdoc-side cuts are applied to the filename stem parsed from each
/// mdoc `SubFramePath` (`Position_1_13_006_-21.00_..._EER.eer` →
/// `Position_1_13_006_-21.00_..._EER`). The image-side cuts are applied to
/// the stem of every image file found under the image directory.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct CutParams {
    pub mdoc_prefix_cut: usize,
    pub mdoc_suffix_cut: usize,
    pub image_prefix_cut: usize,
    pub image_suffix_cut: usize,
}

impl CutParams {
    /// Build cuts from signed API values, clamping negatives to zero.
    pub fn from_i32(
        mdoc_prefix_cut: i32,
        mdoc_suffix_cut: i32,
        image_prefix_cut: i32,
        image_suffix_cut: i32,
    ) -> Self {
        Self {
            mdoc_prefix_cut: usize::try_from(mdoc_prefix_cut).unwrap_or(0),
            mdoc_suffix_cut: usize::try_from(mdoc_suffix_cut).unwrap_or(0),
            image_prefix_cut: usize::try_from(image_prefix_cut).unwrap_or(0),
            image_suffix_cut: usize::try_from(image_suffix_cut).unwrap_or(0),
        }
    }
}

/// Trim `prefix_cut` characters from the start and `suffix_cut` characters
/// from the end of `name`. Returns `None` when nothing remains.
fn cut_key(name: &str, prefix_cut: usize, suffix_cut: usize) -> Option<String> {
    let chars: Vec<char> = name.chars().collect();
    let cut_total = prefix_cut.checked_add(suffix_cut)?;
    if cut_total >= chars.len() {
        return None;
    }
    let end = chars.len() - suffix_cut;
    Some(chars[prefix_cut..end].iter().collect())
}

/// Return the final filename component of a Windows or POSIX path.
fn path_basename(path: &str) -> &str {
    path.rsplit(['/', '\\']).next().unwrap_or(path)
}

fn file_stem(name: &str) -> &str {
    Path::new(name)
        .file_stem()
        .and_then(|stem| stem.to_str())
        .unwrap_or(name)
}

/// Matches mdoc `SubFramePath` entries to image files by containment.
///
/// The cut filename stem parsed from the mdoc `SubFramePath` must be contained
/// in the cut stem of an image file in the provided directory. Extensions are
/// ignored, so an mdoc recording `.eer` or `.tif` matches `.mrc` files.
pub struct ImageMatcher {
    image_dir: String,
    cuts: CutParams,
    /// (cut image stem, full image path) for every image under `image_dir`.
    files: Vec<(String, String)>,
}

impl std::fmt::Debug for ImageMatcher {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("ImageMatcher")
            .field("image_dir", &self.image_dir)
            .field("cuts", &self.cuts)
            .field("indexed_files", &self.files.len())
            .finish()
    }
}

impl ImageMatcher {
    pub fn new(image_dir: &str, cuts: CutParams) -> Self {
        Self {
            image_dir: image_dir.to_string(),
            cuts,
            files: Vec::new(),
        }
    }

    /// Scan `image_dir` recursively and cache the cut stem of every image.
    pub fn build_cache(&mut self) {
        self.files.clear();
        let dir = Path::new(&self.image_dir);
        if !dir.exists() {
            return;
        }

        let walker = jwalk::WalkDir::new(dir)
            .max_depth(10)
            .skip_hidden(false)
            .sort(true);
        for entry in walker.into_iter().filter_map(|e| e.ok()) {
            if !entry.file_type().is_file() {
                continue;
            }
            let name = entry.file_name().to_string_lossy().to_string();
            let Some(stem) = cut_key(
                file_stem(&name),
                self.cuts.image_prefix_cut,
                self.cuts.image_suffix_cut,
            ) else {
                continue;
            };
            if stem.is_empty() {
                continue;
            }
            self.files
                .push((stem, entry.path().to_string_lossy().to_string()));
        }

        self.files.sort_by(|a, b| a.1.cmp(&b.1));
    }

    /// Number of indexed image files.
    pub fn len(&self) -> usize {
        self.files.len()
    }

    /// Match an mdoc `SubFramePath` to an image file in `image_dir`.
    ///
    /// Search uses a SIMD-accelerated substring finder (`memchr::memmem`) and
    /// searches candidate image stems in parallel with `rayon`.
    pub fn match_subframe_path(&self, subframe_path: &str) -> Option<String> {
        let filename = path_basename(subframe_path.trim());
        if filename.is_empty() {
            return None;
        }
        let stem = file_stem(filename);
        let needle = cut_key(stem, self.cuts.mdoc_prefix_cut, self.cuts.mdoc_suffix_cut)?;
        if needle.is_empty() {
            return None;
        }

        let finder = memmem::Finder::new(needle.as_bytes());
        // Avoid rayon dispatch overhead for small candidate sets.
        if self.files.len() < 64 {
            return self.files.iter().find_map(|(image_stem, path)| {
                finder
                    .find(image_stem.as_bytes())
                    .map(|_| path.clone())
            });
        }

        self.files
            .par_iter()
            .find_map_first(|(image_stem, path)| {
                finder
                    .find(image_stem.as_bytes())
                    .map(|_| path.clone())
            })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_dir(label: &str) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "tomocurator-matcher-{label}-{}",
            uuid::Uuid::new_v4()
        ));
        std::fs::create_dir_all(&dir).expect("create temp directory");
        dir
    }

    fn matcher_with(dir: &Path, cuts: CutParams) -> ImageMatcher {
        let mut matcher = ImageMatcher::new(dir.to_str().expect("utf-8 temp path"), cuts);
        matcher.build_cache();
        matcher
    }

    #[test]
    fn matches_subframe_stem_against_mrc_stem() {
        let dir = temp_dir("match");
        let mrc = dir.join("Position_1_13_006_-21.00_20260527_144344_EER.mrc");
        std::fs::write(&mrc, b"").expect("write image placeholder");

        let matcher = matcher_with(&dir, CutParams::default());
        let path = matcher.match_subframe_path(
            r"\\192.168.10.81\StorageServer\OffloadData\supervisor_20260527_apoF\Position_1_13_006_-21.00_20260527_144344_EER.eer",
        );
        assert_eq!(path.as_deref(), Some(mrc.to_string_lossy().as_ref()));

        assert_eq!(
            matcher.match_subframe_path("Position_1_13_007_-3.00_20260527_144438_EER.eer"),
            None
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn cuts_apply_to_subframe_stem_and_image_stem() {
        let dir = temp_dir("cuts");
        let mrc = dir.join("raw_TS001_frame_x.mrc");
        std::fs::write(&mrc, b"").expect("write image placeholder");

        let cuts = CutParams {
            mdoc_prefix_cut: 0,
            mdoc_suffix_cut: "_EER".len(),
            image_prefix_cut: "raw_".len(),
            image_suffix_cut: "_x".len(),
        };
        let matcher = matcher_with(&dir, cuts);
        let path = matcher.match_subframe_path("TS001_frame_EER.eer");
        assert_eq!(path.as_deref(), Some(mrc.to_string_lossy().as_ref()));
        // Unmatched if the mdoc-side cut does not produce "TS001_frame".
        assert_eq!(matcher.match_subframe_path("OTHER_frame_EER.eer"), None);

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn overlong_cuts_do_not_panic_or_match() {
        let dir = temp_dir("overlong");
        std::fs::write(dir.join("TS001_frame.mrc"), b"").expect("write image placeholder");

        let cuts = CutParams {
            mdoc_prefix_cut: 99,
            mdoc_suffix_cut: 99,
            image_prefix_cut: 0,
            image_suffix_cut: 0,
        };
        let matcher = matcher_with(&dir, cuts);
        assert_eq!(matcher.match_subframe_path("TS001_frame.eer"), None);
        assert_eq!(cut_key("short", 10, 10), None);

        let _ = std::fs::remove_dir_all(&dir);
    }
}
