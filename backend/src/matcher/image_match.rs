use std::path::{Path, PathBuf};

/// Resolves mdoc `SubFramePath` entries to `.mrc` files without scanning the
/// image directory.
///
/// In WarpTools `average` output, each frame file is named exactly like the
/// mdoc `SubFramePath` stem plus `.mrc` (the mdoc records `.eer`/`.tif`).
/// The image path is therefore constructed directly as
/// `image_dir / <SubFramePath stem>.mrc` and checked for existence.
pub struct ImageMatcher {
    image_dir: PathBuf,
}

impl std::fmt::Debug for ImageMatcher {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("ImageMatcher")
            .field("image_dir", &self.image_dir)
            .finish()
    }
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

impl ImageMatcher {
    pub fn new(image_dir: &str) -> Self {
        Self {
            image_dir: PathBuf::from(image_dir),
        }
    }

    /// Match an mdoc `SubFramePath` to a `.mrc` file in `image_dir` by
    /// constructing `image_dir/<SubFramePath stem>.mrc` and verifying it
    /// exists.
    ///
    /// Extensions recorded in the mdoc (`.eer`, `.tif`, ...) are ignored;
    /// the file on disk is always `.mrc`.
    pub fn match_subframe_path(&self, subframe_path: &str) -> Option<String> {
        let filename = path_basename(subframe_path.trim());
        if filename.is_empty() {
            return None;
        }
        let stem = file_stem(filename);
        if stem.is_empty() {
            return None;
        }

        let candidate = self.image_dir.join(format!("{stem}.mrc"));
        if candidate.is_file() {
            Some(candidate.to_string_lossy().to_string())
        } else {
            None
        }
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

    #[test]
    fn resolves_subframe_stem_to_mrc_path() {
        let dir = temp_dir("match");
        let mrc = dir.join("Position_1_13_006_-21.00_20260527_144344_EER.mrc");
        std::fs::write(&mrc, b"").expect("write image placeholder");

        let matcher = ImageMatcher::new(dir.to_str().expect("utf-8 temp path"));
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
    fn only_mrc_extension_is_resolved() {
        let dir = temp_dir("only-mrc");
        std::fs::write(dir.join("TS001_frame.tif"), b"").expect("write tif placeholder");

        let matcher = ImageMatcher::new(dir.to_str().expect("utf-8 temp path"));
        assert_eq!(matcher.match_subframe_path("TS001_frame.eer"), None);

        std::fs::write(dir.join("TS001_frame.mrc"), b"").expect("write mrc placeholder");
        assert!(matcher.match_subframe_path("TS001_frame.eer").is_some());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn empty_path_is_unmatched() {
        let dir = temp_dir("empty");
        let matcher = ImageMatcher::new(dir.to_str().expect("utf-8 temp path"));
        assert_eq!(matcher.match_subframe_path(""), None);
        assert_eq!(matcher.match_subframe_path(r"\\server\share\"), None);
        let _ = std::fs::remove_dir_all(&dir);
    }
}
