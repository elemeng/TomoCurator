use serde::{Deserialize, Serialize};

/// Represents a single frame in a tilt series.
///
/// IMPORTANT: zIndex is an immutable identifier that must never change.
/// - zIndex: Unique identifier for this frame (from mdoc ZValue)
/// - angle: Tilt angle in degrees
/// - mrc_path: Path to the MRC file containing this frame
/// - selected: Current selection state (mutable)
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Frame {
    pub z_index: i32,
    pub angle: f64,
    pub mrc_path: String,
    pub selected: bool,
    /// Source MRC file modification time (epoch seconds). Used by the frontend
    /// to validate whether a cached preview is still fresh for this source file.
    pub mrc_mtime: u64,
    /// DateTime from the mdoc entry (HH:MM:SS DD-Mon-YY format).
    /// Used by the frontend for time-based sorting of frames.
    #[serde(default)]
    pub date_time: String,
}

/// Represents a complete tilt series from an mdoc file.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TiltSeries {
    pub id: String,
    pub mdoc_path: String,
    pub frames: Vec<Frame>,
    pub angle_range: (f64, f64),
}

/// Configuration for scanning a project directory.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ScanConfig {
    pub mdoc_dir: String,
    pub image_dir: String,
    pub png_dir: String,
    #[serde(default)]
    pub mdoc_prefix_cut: i32,
    #[serde(default)]
    pub mdoc_suffix_cut: i32,
    #[serde(default)]
    pub image_prefix_cut: i32,
    #[serde(default)]
    pub image_suffix_cut: i32,
}

/// Request to save all mdoc changes.
#[derive(Debug, Deserialize)]
pub struct SaveAllRequest {
    /// mdoc_path -> {zIndex: selected}
    pub selections: std::collections::HashMap<String, std::collections::HashMap<i32, bool>>,
}

/// Response from save all operation.
#[derive(Debug, Serialize)]
pub struct SaveAllResponse {
    pub success: bool,
    pub saved: Vec<String>,
    pub failed: Vec<String>,
    pub deleted: Vec<String>,
    pub message: String,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub backups: Vec<String>,
}

/// Request to delete multiple mdoc files.
#[derive(Debug, Deserialize)]
pub struct DeleteAllRequest {
    pub mdoc_paths: Vec<String>,
}

/// Request for batch saving a single mdoc.
#[derive(Debug, Deserialize)]
pub struct BatchSaveRequest {
    pub mdoc_path: String,
    /// zIndex -> selected
    pub selections: std::collections::HashMap<i32, bool>,
}

/// Response from batch save operation.
#[derive(Debug, Serialize)]
pub struct BatchSaveResponse {
    pub success: bool,
    pub message: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub backup_path: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub updated_tilt_series: Option<TiltSeries>,
}

/// Response from backup-delete operation.
#[derive(Debug, Serialize)]
pub struct BackupDeleteResponse {
    pub success: bool,
    pub message: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub backup_path: Option<String>,
}


