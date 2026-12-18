/**
 * yogatik-video-analyzer — Video analysis engine.
 *
 * Provides:
 *   • Motion detection between consecutive frames
 *   • Scene change detection (histogram-based)
 *   • Quality metrics (PSNR, SSIM approximation)
 *   • Frame difference statistics
 *   • Bitrate estimation recommendations
 */

use rayon::prelude::*;
use serde::{Deserialize, Serialize};
use thiserror::Error;
use yogatik_video_core::{PixelFormat, VideoFrame};

#[derive(Error, Debug)]
pub enum AnalyzerError {
    #[error("frame error: {0}")]
    FrameError(#[from] yogatik_video_core::CoreError),
    #[error("dimension mismatch")]
    DimensionMismatch,
}

// ============================================================================
// Analysis results
// ============================================================================

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MotionAnalysis {
    pub frame_idx: usize,
    pub motion_magnitude: f64,
    pub changed_pixels_percent: f64,
    pub avg_pixel_diff: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SceneChangeResult {
    pub frame_idx: usize,
    pub is_scene_change: bool,
    pub histogram_diff: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct QualityMetrics {
    pub psnr_db: f64,
    pub ssim_approx: f64,
    pub bitrate_kbps_estimate: i32,
}

#[derive(Debug, Clone)]
pub struct AnalyzerConfig {
    pub motion_threshold: f64,
    pub scene_change_threshold: f64,
}

impl Default for AnalyzerConfig {
    fn default() -> Self {
        AnalyzerConfig {
            motion_threshold: 30.0,
            scene_change_threshold: 40.0,
        }
    }
}

// ============================================================================
// Video analyzer
// ============================================================================

pub struct VideoAnalyzer {
    config: AnalyzerConfig,
}

impl VideoAnalyzer {
    pub fn new(config: AnalyzerConfig) -> Self {
        VideoAnalyzer { config }
    }

    pub fn default() -> Self {
        Self::new(AnalyzerConfig::default())
    }

    /// Compute motion between two RGBA frames.
    /// Returns average pixel difference and percentage of changed pixels.
    pub fn analyze_motion(
        &self,
        prev: &VideoFrame,
        curr: &VideoFrame,
        frame_idx: usize,
    ) -> Result<MotionAnalysis, AnalyzerError> {
        if prev.width != curr.width || prev.height != curr.height {
            return Err(AnalyzerError::DimensionMismatch);
        }

        let prev_plane = prev.rgba_plane();
        let curr_plane = curr.rgba_plane();

        let row_bytes = (prev.width as usize) * 4;

        let stats = prev_plane
            .par_chunks(row_bytes)
            .enumerate()
            .map(|(row_idx, prev_row)| {
                let curr_offset = row_idx * row_bytes;
                let curr_row = &curr_plane[curr_offset..curr_offset + row_bytes];

                let mut diff_sum = 0u64;
                let mut changed_pixels = 0u32;

                for i in (0..row_bytes).step_by(4) {
                    let dr = prev_row[i] as i32 - curr_row[i] as i32;
                    let dg = prev_row[i + 1] as i32 - curr_row[i + 1] as i32;
                    let db = prev_row[i + 2] as i32 - curr_row[i + 2] as i32;

                    let diff = (dr.abs() + dg.abs() + db.abs()) as u64;
                    diff_sum += diff;

                    if diff > self.config.motion_threshold as u64 * 3 {
                        changed_pixels += 1;
                    }
                }

                (diff_sum as f64 / row_bytes as f64 * 4.0 / 3.0 /* per-pixel avg */ , changed_pixels)
            })
            .reduce(
                || (0.0f64, 0u32),
                |a, b| (a.0 + b.0 / prev_plane.len() as f64 /* normalize */ , a.1 + b.1),
            );

        // Simplified — accumulate properly
        let total_pixels = (prev.width * prev.height) as f64;
        let total_diff_sum = prev_plane
            .par_chunks(row_bytes)
            .enumerate()
            .map(|(row_idx, prev_row)| {
                let curr_offset = row_idx * row_bytes;
                let curr_row = &curr_plane[curr_offset..curr_offset + row_bytes];

                row_bytes as f64 / 4.0 // pixels per row
                    * prev_row
                        .chunks(4)
                        .enumerate()
                        .map(|(px_idx, _)| {
                            let si = px_idx * 4;
                            let dr = prev_row[si] as i32 - curr_row[si] as i32;
                            let dg = prev_row[si + 1] as i32 - curr_row[si + 1] as i32;
                            let db = prev_row[si + 2] as i32 - curr_row[si + 2] as i32;
                            (dr.abs() + dg.abs() + db.abs()) as f64 / 3.0
                        })
                        .sum::<f64>()
                    / row_bytes as f64 * 4.0 / 3.0
            })
            .sum::<f64>();

        let avg_diff = total_diff_sum / total_pixels;

        // Count changed pixels properly
        let changed_pixels_count = prev_plane
            .par_chunks(row_bytes)
            .enumerate()
            .map(|(row_idx, prev_row)| {
                let curr_offset = row_idx * row_bytes;
                let curr_row = &curr_plane[curr_offset..curr_offset + row_bytes];

                prev_row
                    .chunks(4)
                    .enumerate()
                    .filter(|(px_idx, _)| {
                        let si = px_idx * 4;
                        let dr = prev_row[si] as i32 - curr_row[si] as i32;
                        let dg = prev_row[si + 1] as i32 - curr_row[si + 1] as i32;
                        let db = prev_row[si + 2] as i32 - curr_row[si + 2] as i32;
                        (dr.abs() + dg.abs() + db.abs()) > self.config.motion_threshold as i32 * 3
                    })
                    .count() as u32
            })
            .sum::<u32>();

        Ok(MotionAnalysis {
            frame_idx,
            motion_magnitude: avg_diff,
            changed_pixels_percent: changed_pixels_count as f64 / total_pixels * 100.0,
            avg_pixel_diff: avg_diff / total_pixels.max(1),
        })
    }

    /// Detect scene changes using simple histogram difference.
    pub fn detect_scene_change(
        &self,
        prev: &VideoFrame,
        curr: &VideoFrame,
        frame_idx: usize,
    ) -> Result<SceneChangeResult, AnalyzerError> {
        if prev.width != curr.width || prev.height != curr.height {
            return Err(AnalyzerError::DimensionMismatch);
        }

        let prev_plane = prev.rgba_plane();
        let curr_plane = curr.rgba_plane();

        // Build luminance histograms (simple approach)
        let mut prev_hist = [0u64; 256];
        let mut curr_hist = [0u64; 256];

        for chunk in prev_plane.chunks(4) {
            let r = chunk[0] as usize;
            let g = chunk[1] as usize;
            let b = chunk[2] as usize;
            let lum = ((r * 77 + g * 150 + b * 29) >> 8) as usize;
            prev_hist[lum.min(255)] += 1;
        }

        for chunk in curr_plane.chunks(4) {
            let r = chunk[0] as usize;
            let g = chunk[1] as usize;
            let b = chunk[2] as usize;
            let lum = ((r * 77 + g * 150 + b * 29) >> 8) as usize;
            curr_hist[lum.min(255)] += 1;
        }

        // Compute histogram intersection difference
        let mut diff_sum = 0f64;
        let total_prev = prev_plane.len() / 4;
        let total_curr = curr_plane.len() / 4;

        for i in 0..256 {
            let pv = prev_hist[i] as f64 / total_prev.max(1) as f64;
            let cv = curr_hist[i] as f64 / total_curr.max(1) as f64;
            diff_sum += (pv - cv).abs();
        }

        // Normalize to [0.5] (sum of abs differences / max possible diff of 2.0)
        let histogram_diff = diff_sum / 2.0;
        let is_scene_change = histogram_diff > self.config.scene_change_threshold / 100.0;

        Ok(SceneChangeResult {
            frame_idx,
            is_scene_change,
            histogram_diff,
        })
    }

    /// Compute quality metrics between original and compressed frame.
    pub fn compute_quality_metrics(
        &self,
        original: &VideoFrame,
        compressed: &VideoFrame,
        bitrate_kbps: i32,
    ) -> Result<QualityMetrics, AnalyzerError> {
        if original.width != compressed.width || original.height != compressed.height {
            return Err(AnalyzerError::DimensionMismatch);
        }

        let orig_plane = original.rgba_plane();
        let comp_plane = compressed.rgba_plane();

        // MSE per channel
        let row_bytes = (original.width as usize) * 4;
        let mse_sum = orig_plane
            .par_chunks(row_bytes)
            .enumerate()
            .map(|(row_idx, orig_row)| {
                let comp_offset = row_idx * row_bytes;
                let comp_row = &comp_plane[comp_offset..comp_offset + row_bytes];

                orig_row
                    .chunks(4)
                    .enumerate()
                    .map(|(px_idx, _)| {
                        let si = px_idx * 4;
                        let dr = orig_row[si] as i32 - comp_row[si] as i32;
                        let dg = orig_row[si + 1] as i32 - comp_row[si + 1] as i32;
                        let db = orig_row[si + 2] as i32 - comp_row[si + 2] as i32;
                        (dr * dr + dg * dg + db * db) as f64 / 3.0
                    })
                    .sum::<f64>()
                    / row_bytes as f64 * 4.0 / 3.0
            })
            .sum::<f64>();

        let total_pixels = (original.width * original.height) as f64;
        let mse = mse_sum / total_pixels.max(1);

        // PSNR formula
        let psnr_db = if mse <= 0.0 {
            f64::INFINITY
        } else {
            10.0 * (255.0f64.powi(2) / mse).log10()
        };

        // Approximate SSIM (very rough heuristic)
        let ssim_approx = if psnr_db > 48.0 { 1.0 } else if psnr_db > 35.0 { 0.95 } else if psnr_db > 30.0 { 0.9 } else { psnr_db / 55.0 };

        Ok(QualityMetrics {
            psnr_db,
            ssim_approx: ssim_approx.min(1.0),
            bitrate_kbps_estimate: bitrate_kbps,
        })
    }

    /// Estimate recommended bitrate for given quality target.
    pub fn estimate_bitrate(
        width: u32,
        height: u32,
        fps: u32,
        quality_target: QualityTarget,
    ) -> i32 {
        let pixels_per_sec =
            width as u64 * height as u64 * fps as u64;

        // Base kbps per million pixels per second
        let base_kbps_per_mppps =
            match quality_target {
                QualityTarget::Low => 800i32,
                QualityTarget::Medium => 1600i32,
                QualityTarget::High => 3200i32,
                QualityTarget::Ultra => 6400i32,
            };

        let mppps = pixels_per_sec as f64 / 1_000_000.0;
        (mppps * base_kbps_per_mppps as f64).round() as i32
    }
}

// ============================================================================
// Quality targets
// ============================================================================

#[derive(Debug, Clone, Copy)]
pub enum QualityTarget {
    Low,
    Medium,
    High,
    Ultra,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_motion_analysis_identical() {
        let analyzer = VideoAnalyzer::default();
        let a = VideoFrame::new_rgba(64, 64, 0).unwrap();
        a.fill_rgba(128, 128, 128, 255);

        let result = analyzer.analyze_motion(&a.clone(), &a.clone(), 0).unwrap();
        assert_eq!(result.motion_magnitude, 0.0);
        assert_eq!(result.changed_pixels_percent, 0.0);
    }

    #[test]
    fn test_motion_analysis_different() {
        let analyzer = VideoAnalyzer::default();
        let a = VideoFrame::new_rgba(64, 64, 0).unwrap();
        a.fill_rgba(255, 0, 0, 255);
        let b = VideoFrame::new_rgba(64, 64, 1).unwrap();
        b.fill_rgba(0, 255, 0, 255);

        let result = analyzer.analyze_motion(&a.clone(), &b.clone(), 1).unwrap();
        assert!(result.motion_magnitude > 1.0);
        assert!(result.changed_pixels_percent > 99.9);
    }

    #[test]
    fn test_bitrate_estimate() {
        let br = VideoAnalyzer::estimate_bitrate(1920, 1080, 30, QualityTarget::Medium);
        assert!(br > 0);
        let br_low = VideoAnalyzer::estimate_bitrate(1920, 1080, 30, QualityTarget::Low);
        let br_high = VideoAnalyzer::estimate_bitrate(1920, 1080, 30, QualityTarget::High);
        assert!(br_low < br_high);
    }          )
          )
          )
          )
          )

}