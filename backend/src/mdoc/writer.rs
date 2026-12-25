use std::collections::HashMap;
use std::io::{BufWriter, Write};
use std::path::{Path, PathBuf};

/// Path of the permanent original snapshot for an mdoc file.
///
/// `Foo.mdoc` → `Foo.mdoc.bak`
pub fn original_backup_path(mdoc_path: &Path) -> PathBuf {
    mdoc_path.with_extension("mdoc.bak")
}

/// Preserve the original mdoc as `.mdoc.bak`.
///
/// The backup is created at most once: if `.mdoc.bak` already exists it is
/// never overwritten, so the original content stays protected forever.
pub fn ensure_original_backup(mdoc_path: &Path) -> Result<PathBuf, String> {
    let backup = original_backup_path(mdoc_path);
    if !backup.exists() {
        std::fs::copy(mdoc_path, &backup)
            .map_err(|e| format!("failed to create original backup: {e}"))?;
    }
    Ok(backup)
}

/// True when `mdoc_path` parses as an mdoc with zero `[ZValue]` blocks
/// (header only). Older versions wrote such a file when every frame of a tilt
/// series was deselected instead of deleting it.
pub fn is_header_only_mdoc(mdoc_path: &Path) -> bool {
    let Ok(file) = std::fs::File::open(mdoc_path) else {
        return false;
    };
    let Ok(mdoc) = emdoc::Mdoc::from_reader(std::io::BufReader::new(file)) else {
        return false;
    };
    mdoc.blocks().is_empty()
}

/// Delete a header-only mdoc leftover (all frames were deselected by an older
/// version). Only removes the working file when the original snapshot
/// `.mdoc.bak` exists, so the original can never be lost. Returns `true` when
/// the leftover was removed.
pub fn remove_empty_leftover(mdoc_path: &Path) -> bool {
    if !is_header_only_mdoc(mdoc_path) {
        return false;
    }
    if !original_backup_path(mdoc_path).is_file() {
        return false;
    }
    std::fs::remove_file(mdoc_path).is_ok()
}

/// Clone `mdoc` and remove every block whose ZValue is explicitly deselected.
///
/// Blocks not present in `selections` are kept (`true` by default).
pub fn apply_selections(mdoc: &emdoc::Mdoc, selections: &HashMap<i32, bool>) -> emdoc::Mdoc {
    let mut filtered = mdoc.clone();
    let to_remove: Vec<usize> = filtered
        .blocks()
        .iter()
        .filter(|block| {
            let z = block.z();
            // If selections doesn't have this zIndex, keep it (default true)
            // Only remove if explicitly set to false
            !selections.get(&(z as i32)).copied().unwrap_or(true)
        })
        .map(|block| block.z())
        .collect();

    for z in &to_remove {
        let _ = filtered.remove(*z);
    }
    filtered
}

/// Overwrite the mdoc file in place (truncate + write).
///
/// There is no temp file and no rename: the working mdoc is always written
/// directly to its destination (NFS). The original snapshot lives in
/// `.mdoc.bak`, created once during scan.
pub fn write_mdoc_direct(mdoc_path: &Path, mdoc: &emdoc::Mdoc) -> Result<(), String> {
    if !mdoc_path.exists() {
        return Err(format!("mdoc file not found: {}", mdoc_path.display()));
    }
    let file = std::fs::File::create(mdoc_path)
        .map_err(|e| format!("failed to open mdoc for writing: {e}"))?;
    let mut writer = BufWriter::new(file);
    mdoc.write(&mut writer)
        .map_err(|e| format!("failed to write mdoc: {e}"))?;
    writer
        .flush()
        .map_err(|e| format!("failed to flush mdoc: {e}"))?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::BufReader;

    const SAMPLE: &str = "DataMode = 6\nImageFile = test.mrc\n\n[ZValue = 0]\nTiltAngle = -60.00\nSubFramePath = C:\\data\\a.eer\nDateTime = 27-May-2026  14:43:45\n\n[ZValue = 1]\nTiltAngle = 0.00\nSubFramePath = C:\\data\\b.eer\nDateTime = 27-May-2026  14:44:45\n\n[ZValue = 2]\nTiltAngle = 60.00\nSubFramePath = C:\\data\\c.eer\nDateTime = 27-May-2026  14:45:45\n";

    fn temp_dir(label: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "tomocurator-writer-{label}-{}",
            uuid::Uuid::new_v4()
        ));
        std::fs::create_dir_all(&dir).expect("create temp directory");
        dir
    }

    fn parse(text: &str) -> emdoc::Mdoc {
        emdoc::Mdoc::from_reader(BufReader::new(text.as_bytes())).expect("parse fixture")
    }

    #[test]
    fn backup_is_created_once_and_never_overwritten() {
        let dir = temp_dir("backup");
        let mdoc_path = dir.join("Position_1_13.mdoc");
        std::fs::write(&mdoc_path, "original-v1").expect("write original");

        let backup = ensure_original_backup(&mdoc_path).expect("create backup");
        assert_eq!(backup, dir.join("Position_1_13.mdoc.bak"));
        assert_eq!(std::fs::read_to_string(&backup).unwrap(), "original-v1");

        // Later edits to the working file must not touch the original snapshot.
        std::fs::write(&mdoc_path, "modified-v2").expect("overwrite working copy");
        let backup_again = ensure_original_backup(&mdoc_path).expect("backup no-op");
        assert_eq!(backup_again, backup);
        assert_eq!(std::fs::read_to_string(&backup).unwrap(), "original-v1");

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn apply_selections_removes_deselected_blocks() {
        let mdoc = parse(SAMPLE);
        assert_eq!(mdoc.blocks().len(), 3);

        let selections = HashMap::from([(0, true), (1, false), (2, true)]);
        let filtered = apply_selections(&mdoc, &selections);
        let zs: Vec<usize> = filtered.blocks().iter().map(|b| b.z()).collect();
        assert_eq!(zs, vec![0, 2]);

        // Blocks not mentioned in selections are kept.
        let keep_all = apply_selections(&mdoc, &HashMap::new());
        assert_eq!(keep_all.blocks().len(), 3);
    }

    #[test]
    fn write_direct_overwrites_without_temp_files() {
        let dir = temp_dir("write");
        let mdoc_path = dir.join("Position_1_13.mdoc");
        std::fs::write(&mdoc_path, SAMPLE).expect("write fixture");

        let backup = ensure_original_backup(&mdoc_path).expect("create backup");

        let filtered = apply_selections(
            &parse(SAMPLE),
            &HashMap::from([(0, true), (1, false), (2, false)]),
        );
        write_mdoc_direct(&mdoc_path, &filtered).expect("write filtered");

        let written = std::fs::read_to_string(&mdoc_path).expect("read written mdoc");
        let reparsed = parse(&written);
        let zs: Vec<usize> = reparsed.blocks().iter().map(|b| b.z()).collect();
        assert_eq!(zs, vec![0]);

        // Original snapshot untouched.
        let original = std::fs::read_to_string(&backup).expect("read backup");
        assert_eq!(parse(&original).blocks().len(), 3);

        // No temp file left behind.
        let leftovers: Vec<_> = std::fs::read_dir(&dir)
            .unwrap()
            .filter_map(|e| e.ok())
            .map(|e| e.file_name().to_string_lossy().to_string())
            .filter(|name| name.ends_with(".tmp"))
            .collect();
        assert!(leftovers.is_empty(), "unexpected temp files: {leftovers:?}");

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn header_only_leftover_is_removed_only_with_backup() {
        let dir = temp_dir("leftover");
        let header_only = "DataMode = 6\nImageFile = test.mrc\nVoltage = 300\n";

        // Without a `.mdoc.bak` the file is left alone (original could be lost).
        let no_bak = dir.join("NoBak.mdoc");
        std::fs::write(&no_bak, header_only).expect("write header-only");
        assert!(is_header_only_mdoc(&no_bak));
        assert!(!remove_empty_leftover(&no_bak));
        assert!(no_bak.exists());

        // With a `.mdoc.bak` the leftover is deleted, backup untouched.
        let with_bak = dir.join("WithBak.mdoc");
        std::fs::write(&with_bak, header_only).expect("write header-only");
        let backup = ensure_original_backup(&with_bak).expect("create backup");
        assert!(remove_empty_leftover(&with_bak));
        assert!(!with_bak.exists());
        assert!(backup.exists());

        // A normal file with blocks is never touched.
        let normal = dir.join("Normal.mdoc");
        std::fs::write(&normal, SAMPLE).expect("write fixture");
        ensure_original_backup(&normal).expect("create backup");
        assert!(!is_header_only_mdoc(&normal));
        assert!(!remove_empty_leftover(&normal));
        assert!(normal.exists());

        let _ = std::fs::remove_dir_all(&dir);
    }
}
