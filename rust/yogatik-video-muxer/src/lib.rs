/**
 * yogatik-video-muxer — Container muxing for MP4/MKV/WebM.
 *
 * Provides high-level muxing abstractions. The actual bitstream writing
 * delegates to FFmpeg via subprocess or the mp4 crate for MP4.
 *
 * Features:
 *   • MP4 muxing with fast-start (moov atom at beginning)
 *   • MKV/WebM muxing
 *   • Chapter and metadata support
 */

use serde::{Deserialize, Serialize};
use thiserror::Error;

#[derive(Error, Debug)]
pub enum MuxerError {
    #[error("io error: {0}")]
    IoError(#[from] std::io::Error),
    #[error("unsupported container: {0}")]
    UnsupportedContainer(String),
    #[error("track error: {0}")]
    TrackError(String),
}

// ============================================================================
// Container types
// ============================================================================

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ContainerFormat {
    Mp4,
    Mkv,
    Webm,
}

impl ContainerFormat {
    pub fn extension(self) -> &'static str {
        match self {
            ContainerFormat::Mp4 => "mp4",
            ContainerFormat::Mkv => "mkv",
            ContainerFormat::Webm => "webm",
        }
    }

    pub fn mime_type(self) -> &'static str {
        match self {
            ContainerFormat::Mp4 => "video/mp4",
            ContainerFormat::Mkv => "video/x-matroska",
            ContainerFormat::Webm => "video/webm",
        }
    }
}

// ============================================================================
// Track configuration
// ============================================================================

#[derive(Debug, Clone)]
pub struct TrackConfig {
    pub track_type: TrackType,
    pub codec: String,
    pub width: Option<u32>,
    pub height: Option<u32>,
    pub fps: Option<f64>,
    pub sample_rate: Option<u32>,
    pub channels: Option<u32>,
}

#[derive(Debug, Clone)]
pub enum TrackType {
    Video,
    Audio,
}

impl TrackConfig {
    pub fn video(codec: String, width: u32, height: u32, fps: f64) -> Self {
        TrackConfig {
            track_type: TrackType::Video,
            codec,
            width: Some(width),
            height: Some(height),
            fps: Some(fps),
            sample_rate: None,
            channels: None,
        }
    }

    pub fn audio(codec: String, sample_rate: u32, channels: u32) -> Self {
        TrackConfig {
            track_type: TrackType::Audio,
            codec,
            width: None,
            height: None,
            fps: None,
            sample_rate: Some(sample_rate),
            channels: Some(channels),
        }
    }
}

// ============================================================================
// Muxer configuration
// ============================================================================

#[derive(Debug, Clone)]
pub struct MuxerConfig {
    pub container: ContainerFormat,
    pub fast_start: bool,
    pub metadata: Vec<(String, String)>,
}

impl Default for MuxerConfig {
    fn default() -> Self {
        MuxerConfig {
            container: ContainerFormat::Mp4,
            fast_start: true,
            metadata: Vec::new(),
        }
    }
}

// ============================================================================
// FFmpeg-based muxer command builder
// ============================================================================

pub struct MuxerCommandBuilder;

impl MuxerCommandBuilder {
    /// Build FFmpeg command args for muxing raw frames + audio into a container.
    /// Returns (input_args, output_args).
    pub fn mux_args(
        input_video_path: &str,
        output_path: &str,
        config: &MuxerConfig,
        tracks: &[TrackConfig],
    ) -> Vec<String> {
        let mut args = Vec::new();

        // Input
        args.push("-i".into());
        args.push(input_video_path.into());

        // Video codec
        if let Some(vtrack) = tracks.iter().find(|t| matches!(t.track_type, TrackType::Video)) {
            args.push("-c:v".into());
            args.push(vtrack.codec.clone());
            if let Some(w) = vtrack.width {
                args.push("-s:v".into());
                args.push(format!("{}x{}", w, vtrack.height.unwrap_or(720)));
            }
            if let Some(fps) = vtrack.fps {
                args.push("-r:v".into());
                args.push(fps.to_string());
            }
            args.push("-pix_fmt".into());
            args.push("yuv420p".into());
        }

        // Audio codec
        if let Some(atrack) = tracks.iter().find(|t| matches!(t.track_type, TrackType::Audio)) {
            args.push("-c:a".into());
            args.push(atrack.codec.clone());
            if let Some(sr) = atrack.sample_rate {
                args.push("-ar".into());
                args.push(sr.to_string());
            }
            if let Some(ch) = atrack.channels {
                args.push("-ac".into());
                args.push(ch.to_string());
            }
        }

        // Container-specific flags
        match config.container {
            ContainerFormat::Mp4 => {
                if config.fast_start {
                    args.push("-movflags".into());
                    args.push("+faststart".into());
                }
                args.push("-brand".into());
                args.push("mp42".into());
            }
            ContainerFormat::Webm => {
                args.push("-deadline".into());
                args.push("good".into());
            }
            ContainerFormat::Mkv => {}
        }

        // Metadata
        for (key, value) in &config.metadata {
            args.push("-metadata".into());
            args.push(format!("{}={}", key, value));
        }

        // Output
        args.push("-y".into()); // overwrite
        args.push(output_path.into());

        args
    }

    /// Build FFmpeg command for segment-based muxing (HLS/DASH).
    pub fn segment_args(
        input_path: &str,
        output_pattern: &str,
        segment_duration_sec: f64,
    ) -> Vec<String> {
        vec![
            "-i".into(),
            input_path.into(),
            "-c".into(),
            "copy".into(),
            "-f".into(),
            "segment".into(),
            "-segment_time".into(),
            segment_duration_sec.to_string(),
            "-reset_timestamps".into(),
            "1".into(),
            "-y".into(),
            output_pattern.into(),
        ]
    }
}

// ============================================================================
// MP4-specific helpers
// ============================================================================

/// Generate QT fast-start metadata string for MP4.
pub fn mp4_brand_string() -> String {
    "mp42isom".to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_container_extension() {
        assert_eq!(ContainerFormat::Mp4.extension(), "mp4");
        assert_eq!(ContainerFormat::Webm.extension(), "webm");
        assert_eq!(ContainerFormat::Mkv.extension(), "mkv");
    }

    #[test]
    fn test_mux_args_mp4() {
        let config = MuxerConfig::default();
        let tracks = vec![TrackConfig::video("libx264".into(), 1920, 1080, 30.0)];
        let args = MuxerCommandBuilder::mux_args(
            "input.mp4",
            "output.mp4",
            &config,
            &tracks,
        );

        assert!(args.contains(&"-c:v".into()));
        assert!(args.contains(&"libx264".into()));
        assert!(args.contains(&"-movflags".into()));
        assert!(args.contains(&"+faststart".into()));
        assert!(args.contains(&"-y".into()));
        assert!(args.contains(&"output.mp4".into()));
    }

    #[test]
    fn test_segment_args() {
        let args = MuxerCommandBuilder::segment_args(
            "input.ts",
            "out%03d.ts",
            6.0,
        );
        assert!(args.contains(&"-f".into()));
        assert!(args.contains(&"segment".into()));
        assert!(args.contains(&"-segment_time".into()));
        assert!(args.contains(&"6".into()));
    }
}
