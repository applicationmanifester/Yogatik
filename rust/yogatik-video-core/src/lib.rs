/**
 * yogatik-video-core — Video encoding orchestration: frame composition, WebCodecs config, mp4-muxer integration
 * Port of frontend/src/video/encode.ts, timeline.ts, draw.ts
 */

use mp4::{Muxer, Track, TrackType, VideoEncoder as Mp4VideoEncoder, AudioEncoder as Mp4AudioEncoder};
use image::{DynamicImage, ImageBuffer, Rgb, Rgba};
use serde::{Deserialize, Serialize};
use std::collections::VecDeque;
use thiserror::Error;

#[derive(Error, Debug)]
pub enum VideoError {
    #[error("Encoding error: {0}")]
    EncodingError(String),
    #[error("Muxer error: {0}")]
    MuxerError(String),
    #[error("Invalid frame: {0}")]
    InvalidFrame(String),
    #[error("Configuration error: {0}")]
    ConfigError(String),
}

pub type Result<T> = std::result::Result<T, VideoError>;

/// Video encoding configuration
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct VideoConfig {
    pub width: u32,
    pub height: u32,
    pub fps: u32,
    pub bitrate: u32,        // bits per second
    pub codec: VideoCodec,
    pub profile: String,     // e.g., "high", "main", "baseline"
    pub level: String,       // e.g., "4.0", "4.1", "5.0"
    pub gop_size: u32,       // Keyframe interval
    pub b_frames: u32,
    pub hardware_accel: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum VideoCodec {
    H264,
    H265,
    Vp8,
    Vp9,
    Av1,
}

impl Default for VideoConfig {
    fn default() -> Self {
        Self {
            width: 1920,
            height: 1080,
            fps: 30,
            bitrate: 8_000_000,
            codec: VideoCodec::H264,
            profile: "high".to_string(),
            level: "4.2".to_string(),
            gop_size: 30,
            b_frames: 2,
            hardware_accel: true,
        }
    }
}

/// Audio encoding configuration
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AudioConfig {
    pub sample_rate: u32,
    pub channels: u16,
    pub bitrate: u32,
    pub codec: AudioCodec,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum AudioCodec {
    Aac,
    Opus,
    Mp3,
}

impl Default for AudioConfig {
    fn default() -> Self {
        Self {
            sample_rate: 48000,
            channels: 2,
            bitrate: 128_000,
            codec: AudioCodec::Aac,
        }
    }
}

/// Complete render configuration
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RenderConfig {
    pub video: VideoConfig,
    pub audio: Option<AudioConfig>,
    pub output_path: String,
    pub fast_start: bool,    // Move moov atom to front for streaming
}

/// Frame data for encoding
#[derive(Debug, Clone)]
pub struct VideoFrame {
    pub data: Vec<u8>,       // RGB or YUV data
    pub width: u32,
    pub height: u32,
    pub timestamp: u64,      // Microseconds
    pub is_keyframe: bool,
    pub format: PixelFormat,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PixelFormat {
    Rgb24,
    Rgba32,
    Yuv420p,
    Nv12,
}

/// Audio frame data
#[derive(Debug, Clone)]
pub struct AudioFrame {
    pub samples: Vec<f32>,   // Interleaved channels
    pub sample_rate: u32,
    pub channels: u16,
    pub timestamp: u64,      // Microseconds
}

/// Video encoder wrapper
pub struct VideoEncoder {
    config: VideoConfig,
    muxer: Option<Muxer<Vec<u8>>>,
    video_track: Option<Track>,
    audio_track: Option<Track>,
    frame_count: u64,
    last_keyframe: u64,
}

impl VideoEncoder {
    pub fn new(config: RenderConfig) -> Result<Self> {
        let video_track = Track::new(TrackType::Video, config.video.width, config.video.height);

        let mut encoder = Self {
            config: config.video,
            muxer: None,
            video_track: Some(video_track),
            audio_track: None,
            frame_count: 0,
            last_keyframe: 0,
        };

        Ok(encoder)
    }

    /// Initialize muxer with output
    pub fn init_muxer(&mut self, output: Vec<u8>) -> Result<()> {
        let mut muxer = Muxer::new(output);

        if let Some(track) = self.video_track.take() {
            self.video_track = Some(muxer.add_track(track)?);
        }

        self.muxer = Some(muxer);
        Ok(())
    }

    /// Encode and write a video frame
    pub fn write_frame(&mut self, frame: VideoFrame) -> Result<()> {
        let muxer = self.muxer.as_mut().ok_or_else(|| VideoError::EncodingError("Muxer not initialized".to_string()))?;
        let track = self.video_track.as_ref().ok_or_else(|| VideoError::EncodingError("Video track not available".to_string()))?;

        // Convert frame to encoded data (simplified - real impl uses WebCodecs/hardware)
        let encoded = self.encode_frame_internal(&frame)?;

        let flags = if frame.is_keyframe { mp4::FrameFlags::KEYFRAME } else { mp4::FrameFlags::empty() };
        muxer.write(encoded, track.clone(), frame.timestamp, flags)?;

        self.frame_count += 1;
        if frame.is_keyframe {
            self.last_keyframe = self.frame_count;
        }

        Ok(())
    }

    fn encode_frame_internal(&self, frame: &VideoFrame) -> Result<Vec<u8>> {
        // In real implementation, this would use:
        // - WebCodecs VideoEncoder (browser)
        // - FFmpeg/VAAPI/NVENC (desktop)
        // For now, return raw frame data as placeholder
        Ok(frame.data.clone())
    }

    /// Write audio frame
    pub fn write_audio(&mut self, frame: AudioFrame) -> Result<()> {
        if self.config.audio.is_none() {
            return Ok(()); // No audio track
        }

        let muxer = self.muxer.as_mut().ok_or_else(|| VideoError::EncodingError("Muxer not initialized".to_string()))?;
        let track = self.audio_track.as_ref().ok_or_else(|| VideoError::EncodingError("Audio track not available".to_string()))?;

        // Encode audio (placeholder)
        let encoded = self.encode_audio_internal(&frame)?;
        muxer.write(encoded, track.clone(), frame.timestamp, mp4::FrameFlags::empty())?;

        Ok(())
    }

    fn encode_audio_internal(&self, frame: &AudioFrame) -> Result<Vec<u8>> {
        Ok(frame.samples.iter().flat_map(|&s| (s * 32767.0) as i16).flat_map(|s| s.to_le_bytes()).collect())
    }

    /// Finalize and get output
    pub fn finalize(mut self) -> Result<Vec<u8>> {
        let muxer = self.muxer.ok_or_else(|| VideoError::EncodingError("Muxer not initialized".to_string()))?;
        let output = muxer.finalize()?;
        Ok(output)
    }
}

/// Scene composition for timeline rendering
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Scene {
    pub id: String,
    pub start_time: f64,      // Seconds
    pub duration: f64,        // Seconds
    pub layers: Vec<Layer>,
    pub transitions: Vec<Transition>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Layer {
    pub id: String,
    pub layer_type: LayerType,
    pub content: LayerContent,
    pub transform: Transform,
    pub opacity: f32,
    pub blend_mode: BlendMode,
    pub start_offset: f64,    // Offset within scene
    pub duration: f64,        // Duration within scene
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum LayerType {
    Video,
    Image,
    Text,
    Shape,
    Audio,
    Particle,
    Canvas,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "type")]
pub enum LayerContent {
    Video { source: String, loop_video: bool },
    Image { source: String, fit: FitMode },
    Text { text: String, style: TextStyle },
    Shape { shape_type: ShapeType, style: ShapeStyle },
    Audio { source: String, volume: f32 },
    Particle { config: ParticleConfig },
    Canvas { draw_commands: Vec<DrawCommand> },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum FitMode {
    Cover,
    Contain,
    Fill,
    None,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TextStyle {
    pub font_family: String,
    pub font_size: f32,
    pub font_weight: String,
    pub color: String,
    pub stroke: Option<String>,
    pub stroke_width: f32,
    pub shadow: Option<Shadow>,
    pub alignment: TextAlignment,
    pub line_height: f32,
    pub letter_spacing: f32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Shadow {
    pub offset_x: f32,
    pub offset_y: f32,
    pub blur: f32,
    pub color: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum TextAlignment {
    Left,
    Center,
    Right,
    Justify,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ShapeType {
    Rectangle,
    Circle,
    Ellipse,
    RoundedRect,
    Polygon,
    Line,
    Path,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ShapeStyle {
    pub fill: Option<String>,
    pub stroke: Option<String>,
    pub stroke_width: f32,
    pub dash_pattern: Option<Vec<f32>>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ParticleConfig {
    pub count: u32,
    pub particle_type: ParticleType,
    pub color: String,
    pub size_range: (f32, f32),
    pub lifetime_range: (f32, f32),
    pub velocity_range: (f32, f32),
    pub gravity: f32,
    pub wind: f32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ParticleType {
    Circle,
    Square,
    Spark,
    Snow,
    Rain,
    Confetti,
    Bubble,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DrawCommand {
    pub command_type: DrawCommandType,
    pub params: Vec<f32>,
    pub style: Option<DrawStyle>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum DrawCommandType {
    MoveTo,
    LineTo,
    BezierCurveTo,
    QuadraticCurveTo,
    Arc,
    Rect,
    FillRect,
    StrokeRect,
    BeginPath,
    ClosePath,
    Fill,
    Stroke,
    Save,
    Restore,
    Translate,
    Rotate,
    Scale,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DrawStyle {
    pub fill_style: Option<String>,
    pub stroke_style: Option<String>,
    pub line_width: f32,
    pub line_cap: LineCap,
    pub line_join: LineJoin,
    pub global_alpha: f32,
    pub global_composite_operation: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum LineCap {
    Butt,
    Round,
    Square,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum LineJoin {
    Round,
    Bevel,
    Miter,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Transform {
    pub x: f32,
    pub y: f32,
    pub scale_x: f32,
    pub scale_y: f32,
    pub rotation: f32,
    pub anchor_x: f32,
    pub anchor_y: f32,
    pub skew_x: f32,
    pub skew_y: f32,
}

impl Default for Transform {
    fn default() -> Self {
        Self {
            x: 0.0,
            y: 0.0,
            scale_x: 1.0,
            scale_y: 1.0,
            rotation: 0.0,
            anchor_x: 0.5,
            anchor_y: 0.5,
            skew_x: 0.0,
            skew_y: 0.0,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum BlendMode {
    Normal,
    Multiply,
    Screen,
    Overlay,
    Darken,
    Lighten,
    ColorDodge,
    ColorBurn,
    HardLight,
    SoftLight,
    Difference,
    Exclusion,
    Hue,
    Saturation,
    Color,
    Luminosity,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Transition {
    pub from_layer: String,
    pub to_layer: String,
    pub transition_type: TransitionType,
    pub duration: f64,
    pub easing: EasingFunction,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum TransitionType {
    Fade,
    CrossFade,
    SlideLeft,
    SlideRight,
    SlideUp,
    SlideDown,
    WipeLeft,
    WipeRight,
    Zoom,
    CircleWipe,
    Glitch,
    Custom(String),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum EasingFunction {
    Linear,
    EaseIn,
    EaseOut,
    EaseInOut,
    EaseInQuad,
    EaseOutQuad,
    EaseInOutQuad,
    EaseInCubic,
    EaseOutCubic,
    EaseInOutCubic,
    EaseInQuart,
    EaseOutQuart,
    EaseInOutQuart,
    EaseInQuint,
    EaseOutQuint,
    EaseInOutQuint,
    EaseInSine,
    EaseOutSine,
    EaseInOutSine,
    EaseInExpo,
    EaseOutExpo,
    EaseInOutExpo,
    EaseInCirc,
    EaseOutCirc,
    EaseInOutCirc,
    EaseInBack,
    EaseOutBack,
    EaseInOutBack,
    EaseInElastic,
    EaseOutElastic,
    EaseInOutElastic,
    EaseInBounce,
    EaseOutBounce,
    EaseInOutBounce,
}

impl EasingFunction {
    pub fn apply(&self, t: f32) -> f32 {
        match self {
            EasingFunction::Linear => t,
            EasingFunction::EaseIn => t * t,
            EasingFunction::EaseOut => 1.0 - (1.0 - t) * (1.0 - t),
            EasingFunction::EaseInOut => {
                if t < 0.5 { 2.0 * t * t } else { 1.0 - 2.0 * (1.0 - t) * (1.0 - t) }
            }
            EasingFunction::EaseInQuad => t * t,
            EasingFunction::EaseOutQuad => 1.0 - (1.0 - t) * (1.0 - t),
            EasingFunction::EaseInOutQuad => {
                if t < 0.5 { 2.0 * t * t } else { 1.0 - 2.0 * (1.0 - t) * (1.0 - t) }
            }
            EasingFunction::EaseInCubic => t * t * t,
            EasingFunction::EaseOutCubic => 1.0 - (1.0 - t).powi(3),
            EasingFunction::EaseInOutCubic => {
                if t < 0.5 { 4.0 * t * t * t } else { 1.0 - (-2.0 * t + 2.0).powi(3) / 2.0 }
            }
            EasingFunction::EaseInQuart => t * t * t * t,
            EasingFunction::EaseOutQuart => 1.0 - (1.0 - t).powi(4),
            EasingFunction::EaseInOutQuart => {
                if t < 0.5 { 8.0 * t * t * t * t } else { 1.0 - (-2.0 * t + 2.0).powi(4) / 2.0 }
            }
            EasingFunction::EaseInQuint => t * t * t * t * t,
            EasingFunction::EaseOutQuint => 1.0 - (1.0 - t).powi(5),
            EasingFunction::EaseInOutQuint => {
                if t < 0.5 { 16.0 * t * t * t * t * t } else { 1.0 - (-2.0 * t + 2.0).powi(5) / 2.0 }
            }
            EasingFunction::EaseInSine => 1.0 - (t * std::f32::consts::FRAC_PI_2).cos(),
            EasingFunction::EaseOutSine => (t * std::f32::consts::FRAC_PI_2).sin(),
            EasingFunction::EaseInOutSine => -( (std::f32::consts::PI * t).cos() - 1.0 ) / 2.0,
            EasingFunction::EaseInExpo => if t == 0.0 { 0.0 } else { 2.0_f32.powf(10.0 * (t - 1.0)) },
            EasingFunction::EaseOutExpo => if t == 1.0 { 1.0 } else { 1.0 - 2.0_f32.powf(-10.0 * t) },
            EasingFunction::EaseInOutExpo => {
                if t == 0.0 { 0.0 }
                else if t == 1.0 { 1.0 }
                else if t < 0.5 { 2.0_f32.powf(20.0 * t - 10.0) / 2.0 }
                else { (2.0 - 2.0_f32.powf(-20.0 * t + 10.0)) / 2.0 }
            }
            EasingFunction::EaseInCirc => 1.0 - (1.0 - t * t).sqrt(),
            EasingFunction::EaseOutCirc => (1.0 - (1.0 - t) * (1.0 - t)).sqrt(),
            EasingFunction::EaseInOutCirc => {
                if t < 0.5 { (1.0 - (1.0 - (2.0 * t).powi(2)).sqrt()) / 2.0 }
                else { ( (1.0 - (-2.0 * t + 2.0).powi(2)).sqrt() + 1.0 ) / 2.0 }
            }
            EasingFunction::EaseInBack => {
                let c = 1.70158;
                t * t * ((c + 1.0) * t - c)
            }
            EasingFunction::EaseOutBack => {
                let c = 1.70158;
                1.0 + (t - 1.0) * ((c + 1.0) * (t - 1.0) + c)
            }
            EasingFunction::EaseInOutBack => {
                let c = 1.70158 * 1.525;
                if t < 0.5 {
                    (2.0 * t).powi(2) * ((c + 1.0) * 2.0 * t - c) / 2.0
                } else {
                    ((2.0 * t - 2.0).powi(2) * ((c + 1.0) * (2.0 * t - 2.0) + c) + 2.0) / 2.0
                }
            }
            EasingFunction::EaseInElastic => {
                if t == 0.0 { return 0.0; }
                if t == 1.0 { return 1.0; }
                let c4 = (2.0 * std::f32::consts::PI) / 3.0;
                -2.0_f32.powf(10.0 * t - 10.0) * (t * 10.0 - 10.75).sin() * c4
            }
            EasingFunction::EaseOutElastic => {
                if t == 0.0 { return 0.0; }
                if t == 1.0 { return 1.0; }
                let c4 = (2.0 * std::f32::consts::PI) / 3.0;
                2.0_f32.powf(-10.0 * t) * (t * 10.0 - 0.75).sin() * c4 + 1.0
            }
            EasingFunction::EaseInOutElastic => {
                if t == 0.0 { return 0.0; }
                if t == 1.0 { return 1.0; }
                let c5 = (2.0 * std::f32::consts::PI) / 4.5;
                if t < 0.5 {
                    -(2.0_f32.powf(20.0 * t - 10.0) * (20.0 * t - 11.125).sin() * c5) / 2.0
                } else {
                    (2.0_f32.powf(-20.0 * t + 10.0) * (20.0 * t - 11.125).sin() * c5) / 2.0 + 1.0
                }
            }
            EasingFunction::EaseInBounce => 1.0 - EasingFunction::EaseOutBounce.apply(1.0 - t),
            EasingFunction::EaseOutBounce => {
                const N1: f32 = 7.5625;
                const D1: f32 = 2.75;
                if t < 1.0 / D1 {
                    N1 * t * t
                } else if t < 2.0 / D1 {
                    N1 * (t - 1.5 / D1) * (t - 1.5 / D1) + 0.75
                } else if t < 2.5 / D1 {
                    N1 * (t - 2.25 / D1) * (t - 2.25 / D1) + 0.9375
                } else {
                    N1 * (t - 2.625 / D1) * (t - 2.625 / D1) + 0.984375
                }
            }
            EasingFunction::EaseInOutBounce => {
                if t < 0.5 {
                    (1.0 - EasingFunction::EaseOutBounce.apply(1.0 - 2.0 * t)) / 2.0
                } else {
                    (1.0 + EasingFunction::EaseOutBounce.apply(2.0 * t - 1.0)) / 2.0
                }
            }
            EasingFunction::Custom(_) => t,
        }
    }
}

/// Timeline for managing multiple scenes
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Timeline {
    pub scenes: Vec<Scene>,
    pub total_duration: f64,
    pub fps: u32,
    pub background: Option<String>,
}

impl Timeline {
    pub fn new(fps: u32) -> Self {
        Self {
            scenes: Vec::new(),
            total_duration: 0.0,
            fps,
            background: None,
        }
    }

    pub fn add_scene(&mut self, mut scene: Scene) {
        scene.start_time = self.total_duration;
        self.total_duration += scene.duration;
        self.scenes.push(scene);
    }

    pub fn get_frame_at(&self, time: f64) -> Option<&Scene> {
        self.scenes.iter().find(|s| time >= s.start_time && time < s.start_time + s.duration)
    }

    pub fn render_frame(&self, time: f64, width: u32, height: u32) -> Result<ImageBuffer<Rgba<u8>, Vec<u8>>> {
        // This would compose all active layers at the given time
        // For now, return a blank frame
        let scene = self.get_frame_at(time).ok_or_else(|| VideoError::InvalidFrame("No scene at time".to_string()))?;

        let mut frame = ImageBuffer::new(width, height);

        // Fill with background
        if let Some(bg) = &self.background {
            // Parse color and fill
        }

        // Render each layer
        for layer in &scene.layers {
            if time >= scene.start_time + layer.start_offset
                && time < scene.start_time + layer.start_offset + layer.duration {
                // Render layer
            }
        }

        Ok(frame)
    }
}

/// Ken Burns effect for images
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct KenBurnsConfig {
    pub start_scale: f32,
    pub end_scale: f32,
    pub start_x: f32,
    pub start_y: f32,
    pub end_x: f32,
    pub end_y: f32,
    pub easing: EasingFunction,
}

impl KenBurnsConfig {
    pub fn apply(&self, progress: f32, img: &DynamicImage, out_width: u32, out_height: u32) -> ImageBuffer<Rgba<u8>, Vec<u8>> {
        let eased = self.easing.apply(progress);
        let scale = self.start_scale + (self.end_scale - self.start_scale) * eased;
        let x = self.start_x + (self.end_x - self.start_x) * eased;
        let y = self.start_y + (self.end_y - self.start_y) * eased;

        let img_rgba = img.to_rgba8();
        let (src_w, src_h) = img_rgba.dimensions();

        let scaled_w = (src_w as f32 * scale) as u32;
        let scaled_h = (src_h as f32 * scale) as u32;

        let mut output = ImageBuffer::new(out_width, out_height);

        // Simple scaling (real impl would use better filtering)
        for oy in 0..out_height {
            for ox in 0..out_width {
                let sx = ((ox as f32 - x) / scale) as u32;
                let sy = ((oy as f32 - y) / scale) as u32;

                if sx < src_w && sy < src_h {
                    output.put_pixel(ox, oy, img_rgba.get_pixel(sx.min(src_w-1), sy.min(src_h-1)));
                }
            }
        }

        output
    }
}

/// WASM bindings
#[cfg(all(target_arch = "wasm32", not(target_os = "wasi")))]
mod wasm {
    use super::*;
    use wasm_bindgen::prelude::*;
    use js_sys::Uint8Array;

    #[wasm_bindgen]
    pub struct WasmVideoEncoder;

    #[wasm_bindgen]
    impl WasmVideoEncoder {
        #[wasm_bindgen(constructor)]
        pub fn new(config: JsValue) -> Result<WasmVideoEncoder, JsValue> {
            console_error_panic_hook::set_once();
            let _config: RenderConfig = serde_wasm_bindgen::from_value(config)
                .map_err(|e| JsValue::from_str(&e.to_string()))?;
            Ok(WasmVideoEncoder)
        }

        #[wasm_bindgen]
        pub fn encode_frame(&mut self, frame: JsValue) -> Result<Uint8Array, JsValue> {
            Err(JsValue::from_str("WebCodecs encoder not yet implemented in WASM"))
        }

        #[wasm_bindgen]
        pub fn finalize(&mut self) -> Result<Uint8Array, JsValue> {
            Err(JsValue::from_str("Not implemented"))
        }
    }

    #[wasm_bindgen]
    pub struct WasmTimeline;

    #[wasm_bindgen]
    impl WasmTimeline {
        #[wasm_bindgen(constructor)]
        pub fn new(fps: u32) -> Self {
            console_error_panic_hook::set_once();
            Self
        }

        #[wasm_bindgen]
        pub fn add_scene(&mut self, scene: JsValue) -> Result<(), JsValue> {
            Ok(())
        }

        #[wasm_bindgen]
        pub fn get_frame(&self, time: f64, width: u32, height: u32) -> Result<Uint8Array, JsValue> {
            Err(JsValue::from_str("Not implemented in WASM"))
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_easing_functions() {
        assert_eq!(EasingFunction::Linear.apply(0.0), 0.0);
        assert_eq!(EasingFunction::Linear.apply(1.0), 1.0);
        assert_eq!(EasingFunction::Linear.apply(0.5), 0.5);

        assert!(EasingFunction::EaseIn.apply(0.5) < 0.5);
        assert!(EasingFunction::EaseOut.apply(0.5) > 0.5);
        assert!((EasingFunction::EaseInOut.apply(0.5) - 0.5).abs() < 0.01);

        assert_eq!(EasingFunction::EaseIn.apply(0.0), 0.0);
        assert_eq!(EasingFunction::EaseIn.apply(1.0), 1.0);
        assert_eq!(EasingFunction::EaseOut.apply(0.0), 0.0);
        assert_eq!(EasingFunction::EaseOut.apply(1.0), 1.0);
    }

    #[test]
    fn test_transform_default() {
        let t = Transform::default();
        assert_eq!(t.scale_x, 1.0);
        assert_eq!(t.scale_y, 1.0);
        assert_eq!(t.rotation, 0.0);
        assert_eq!(t.anchor_x, 0.5);
        assert_eq!(t.anchor_y, 0.5);
    }

    #[test]
    fn test_timeline_duration() {
        let mut timeline = Timeline::new(30);
        assert_eq!(timeline.total_duration, 0.0);

        timeline.add_scene(Scene {
            id: "s1".into(),
            start_time: 0.0,
            duration: 5.0,
            layers: vec![],
            transitions: vec![],
        });
        assert_eq!(timeline.total_duration, 5.0);

        timeline.add_scene(Scene {
            id: "s2".into(),
            start_time: 0.0,
            duration: 3.0,
            layers: vec![],
            transitions: vec![],
        });
        assert_eq!(timeline.total_duration, 8.0);
    }

    #[test]
    fn test_ken_burns() {
        let kb = KenBurnsConfig {
            start_scale: 1.0,
            end_scale: 1.2,
            start_x: 0.0,
            start_y: 0.0,
            end_x: 50.0,
            end_y: 50.0,
            easing: EasingFunction::Linear,
        };

        let img = DynamicImage::new_rgba8(100, 100);
        let frame = kb.apply(0.5, &img, 100, 100);
        assert_eq!(frame.dimensions(), (100, 100));
    }

    #[test]
    fn test_blend_modes() {
        use BlendMode::*;
        let modes = [Normal, Multiply, Screen, Overlay, Darken, Lighten];
        for mode in modes {
            // Just test they can be created
            let _ = mode;
        }
    }

    #[test]
    fn test_transition_types() {
        use TransitionType::*;
        let types = [Fade, CrossFade, SlideLeft, SlideRight, SlideUp, SlideDown, WipeLeft, WipeRight, Zoom, CircleWipe, Glitch];
        for t in types {
            let _ = t;
        }
    }
}