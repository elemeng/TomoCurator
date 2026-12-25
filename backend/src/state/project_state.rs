use std::collections::HashMap;
use std::sync::LazyLock;
use tokio::sync::{Mutex, RwLock};

use crate::models::types::{ScanConfig, TiltSeries};

/// Simple in-memory project state.
///
/// Besides the parsed tilt series, the parsed `emdoc` documents are kept in
/// memory (keyed by mdoc path). Saves rebuild the file content from this
/// in-memory copy, never re-reading the working mdoc from disk. The original
/// file (before any edits) is preserved as `.mdoc.bak` during scan.
pub struct ProjectState {
    pub config: RwLock<Option<ScanConfig>>,
    pub tilt_series: RwLock<HashMap<String, TiltSeries>>,
    /// Parsed mdoc documents, keyed by mdoc path (populated during scan).
    pub mdoc_docs: RwLock<HashMap<String, emdoc::Mdoc>>,
    /// Serializes destructive operations (save-all / delete-all) so concurrent
    /// requests cannot interleave disk writes or memory updates.
    pub write_lock: Mutex<()>,
}

impl ProjectState {
    pub fn new() -> Self {
        Self {
            config: RwLock::new(None),
            tilt_series: RwLock::new(HashMap::new()),
            mdoc_docs: RwLock::new(HashMap::new()),
            write_lock: Mutex::new(()),
        }
    }

    pub async fn set_config(&self, config: ScanConfig) {
        let mut cfg = self.config.write().await;
        *cfg = Some(config);
        self.tilt_series.write().await.clear();
        self.mdoc_docs.write().await.clear();
    }

    pub async fn add_tilt_series(&self, ts: TiltSeries, mdoc: emdoc::Mdoc) {
        self.mdoc_docs
            .write()
            .await
            .insert(ts.mdoc_path.clone(), mdoc);
        self.tilt_series.write().await.insert(ts.id.clone(), ts);
    }

    pub async fn get_tilt_series(&self, ts_id: &str) -> Option<TiltSeries> {
        self.tilt_series.read().await.get(ts_id).cloned()
    }

    pub async fn list_tilt_series(&self) -> Vec<TiltSeries> {
        self.tilt_series.read().await.values().cloned().collect()
    }

    pub async fn get_mdoc_doc(&self, mdoc_path: &str) -> Option<emdoc::Mdoc> {
        self.mdoc_docs.read().await.get(mdoc_path).cloned()
    }

    /// Replace the in-memory document after a successful save so the next
    /// save rebuilds from the current (already filtered) content.
    pub async fn set_mdoc_doc(&self, mdoc_path: &str, doc: emdoc::Mdoc) {
        self.mdoc_docs
            .write()
            .await
            .insert(mdoc_path.to_string(), doc);
    }

    /// Remove a tilt series (and its in-memory mdoc) by mdoc path and return
    /// the removed series so callers can purge its preview artifacts.
    pub async fn take_tilt_series_by_mdoc_path(&self, mdoc_path: &str) -> Option<TiltSeries> {
        self.mdoc_docs.write().await.remove(mdoc_path);
        let mut ts_map = self.tilt_series.write().await;
        let ts_id = ts_map
            .values()
            .find(|ts| ts.mdoc_path == mdoc_path)
            .map(|ts| ts.id.clone())?;
        ts_map.remove(&ts_id)
    }

    pub async fn update_tilt_series_frames(
        &self,
        mdoc_path: &str,
        selections: &std::collections::HashMap<i32, bool>,
    ) -> Result<(), String> {
        let mut ts_map = self.tilt_series.write().await;
        let ts = ts_map
            .values()
            .find(|ts| ts.mdoc_path == mdoc_path)
            .cloned();

        if let Some(mut ts) = ts {
            let mut updated_frames = Vec::new();
            let mut min_angle = f64::MAX;
            let mut max_angle = f64::MIN;

            for frame in &ts.frames {
                if selections.get(&frame.z_index).copied().unwrap_or(true) {
                    if frame.angle < min_angle {
                        min_angle = frame.angle;
                    }
                    if frame.angle > max_angle {
                        max_angle = frame.angle;
                    }
                    updated_frames.push(frame.clone());
                }
            }

            if !updated_frames.is_empty() {
                ts.frames = updated_frames;
                ts.angle_range = if min_angle.is_finite() && max_angle.is_finite() {
                    (min_angle, max_angle)
                } else {
                    (0.0, 0.0)
                };
                ts_map.insert(ts.id.clone(), ts);
            } else {
                ts.frames = Vec::new();
                ts_map.insert(ts.id.clone(), ts);
            }
            Ok(())
        } else {
            Err(format!("tilt series not found for mdoc path: {mdoc_path}"))
        }
    }
}

/// Global project state instance
pub static PROJECT_STATE: LazyLock<ProjectState> = LazyLock::new(ProjectState::new);
