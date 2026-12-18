/**
 * yogatik-video-render — Scene render engine.
 *
 * Provides:
 *   • Scene composition with multiple layers
 *   • Ken Burns effect (pan & zoom)
 *   • Transition effects (crossfade, wipe, slide)
 *   • Particle system (sparkles, snow, rain)
 *   • Text overlay rendering
 *   • Frame sequence generation from images/video
 */

use log::{debug, info};
use rayon::prelude::*;
use serde::{Deserialize, Serialize};
use thiserror::Error;
use yogatik_video_core::{
    blend_frames, compose_frames_offset, crossfade, ken_burns_apply, resize_nearest,
    wipe, EncodeSettings, KenBurnsParams, PixelFormat, Preset, VideoFrame,
};

#[derive(Error, Debug)]
pub enum RenderError {
    #[error("frame error: {0}")]
    FrameError(#[from] yogatik_video_core::CoreError),
    #[error("invalid scene parameters: {0}")]
    InvalidParams(String),
}

// ============================================================================
// Scene types
// ============================================================================

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Scene {
    pub id: String,
    pub duration_sec: f64,
    pub fps: u32,
    pub width: u32,
    pub height: u32,
    pub background_color: [u8; 4],
    pub layers: Vec<Layer>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Layer {
    pub id: String,
    pub source_frame_idx: usize,
    pub x_offset: u32,
    pub y_offset: u32,
    pub opacity: f32,
    pub blend_mode: BlendMode,
    pub ken_burns: Option<KenBurnsParams>,
    pub scale_x: f64,
    pub scale_y: f64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum BlendMode {
    Normal,
    Multiply,
    Screen,
    Overlay,
}

#[derive(Debug, Clone)]
pub struct RenderConfig {
    pub width: u32,
    pub height: u32,
    pub fps: u32,
    pub preset: Preset,
}

impl Default for RenderConfig {
    fn default() -> Self {
        RenderConfig {
            width: 1920,
            height: 1080,
            fps: 30,
            preset: Preset::Balanced,
        }
    }
}

// ============================================================================
// Scene renderer
// ============================================================================

pub struct SceneRenderer {
    config: RenderConfig,
}

impl SceneRenderer {
    pub fn new(config: RenderConfig) -> Self {
        SceneRenderer { config }
    }

    /// Render a scene into a sequence of frames.
    /// Returns a Vec of (timestamp_us, VideoFrame).
    pub fn render_scene(
        &self,
        scene: &Scene,
        keyframes: &[VideoFrame],
    ) -> Result<Vec<(i64, VideoFrame)>, RenderError> {
        let total_frames = (scene.duration_sec * scene.fps as f64) as usize;
        let mut output = Vec::with_capacity(total_frames);

        let frame_duration_us = (1_000_000.0 / scene.fps as f64) as i64;

        for frame_idx in 0..total_frames {
            let t = frame_idx as f64 / scene.fps as f64;
            let progress = (t / scene.duration_sec).clamp(0.0, 1.0);
            let pts = (frame_idx as i64) * frame_duration_us;

            // Start with background
            let mut canvas =
                VideoFrame::new(scene.width, scene.height, PixelFormat::RGBA8, pts)?;
            canvas.fill_rgba(
                scene.background_color[0],
                scene.background_color[1],
                scene.background_color[2],
                scene.background_color[3],
            );

            // Compose all layers
            let mut layer_frames = Vec::new();
            for layer in &scene.layers {
                let src_frame = if layer.source_frame_idx < keyframes.len() {
                    &keyframes[layer.source_frame_idx]
                } else {
                    continue;
                };

                let processed = if let Some(kb) = &layer.ken_burns {
                    let kb_frame = ken_burns_apply(src_frame, kb, progress)?;
                    let scaled =
                        resize_nearest(&kb_frame, scene.width, scene.height)?;
                    scaled
                } else {
                    let scaled =
                        resize_nearest(src_frame, scene.width, scene.height)?;
                    scaled
                };

                layer_frames.push((layer.x_offset, layer.y_offset, processed));
            }

            // Blend layers onto canvas using parallel composition
            canvas = compose_frames_offset(
                scene.width,
                scene.height,
                &layer_frames.iter().map(|(x, y, f)| (*x, *y, f)).collect::<Vec<_>>(),
            )?;

            output.push((pts, canvas));
        }

        Ok(output)
    }

    /// Render a transition between two scenes.
    /// Returns frames that crossfade from scene_a to scene_b.
    pub fn render_transition(
        &self,
        from_frames: &[VideoFrame],
        to_frames: &[VideoFrame],
        transition_type: TransitionType,
        duration_sec: f64,
    ) -> Result<Vec<VideoFrame>, RenderError> {
        let frame_count = (duration_sec * self.config.fps as f64) as usize;
        let mut output = Vec::with_capacity(frame_count);

        for i in 0..frame_count {
            let t = i as f64 / frame_count as f64;
            let from_frame = &from_frames[i.min(from_frames.len() - 1)];
            let to_frame = &to_frames[i.min(to_frames.len() - 1)];

            let result = match transition_type {
                TransitionType::Crossfade => crossfade(from_frame, to_frame, t)?,
                TransitionType::Wipe => wipe(from_frame, to_frame, t)?,
                TransitionType::FadeToBlack => {
                    let black = VideoFrame::new(from_frame.width, from_frame.height, PixelFormat::RGBA8, 0)?;
                    // First fade from_frame to black, then black to to_frame
                    if t < 0.5 {
                        crossfade(from_frame, &black, t * 2.0)?
                    } else {
                        crossfade(&black, to_frame, (t - 0.5) * 2.0)?
                    }
                }
            };

            output.push(result);
        }

        Ok(output)
    }

    /// Generate particle overlay frames (snow, rain, sparkles).
    pub fn render_particles(
        &self,
        width: u32,
        height: u32,
        frame_count: usize,
        particle_type: ParticleType,
        fps: u32,
    ) -> Result<Vec<VideoFrame>, RenderError> {
        let mut frames = Vec::with_capacity(frame_count);
        let frame_duration_us = (1_000_000.0 / fps as f64) as i64;

        let colors = match particle_type {
            ParticleType::Snow => vec![[255u8; 4], [240u8; 4]],
            ParticleType::Rain => vec![[173u8, 216u8, 230u8, 255], [135u8, 206u8, 250u8, 255]],
            ParticleType::Sparkles => vec![[255u8, 215u8, 0u8, 255], [255u8, 255u8, 0u8, 255]],
        };

        for i in 0..frame_count {
            let mut frame =
                VideoFrame::new(width, height, PixelFormat::RGBA8, i as i64 * frame_duration_us)?;
            frame.fill_rgba(0, 0, 0, 0); // transparent

            let particle_count = match particle_type {
                ParticleType::Snow => 50usize,
                ParticleType::Rain => 30usize,
                ParticleType::Sparkles => 20usize,
            };

            for p in 0..particle_count {
                let seed = (i * particle_count + p) as f64;
                let x = ((seed * 123.45) % width as f64) as u32;
                let y = ((seed * 987.65 + i as f64 * 5.0) % height as f64) as u32;

                let color = colors[p % colors.len()];
                frame.set_rgba(x, y, color[0], color[1], color[2], color[3])?;
            }

            frames.push(frame);
        }

        Ok(frames)
    }

    /// Render text overlay on a frame.
    pub fn render_text_overlay(
        base: &VideoFrame,
        text: &str,
        x: u32,
        y: u32,
        font_size_px: u32,
        color: [u8; 4],
    ) -> Result<VideoFrame, RenderError> {
        // This is a placeholder — real text rendering would use a font crate like rusttype or ab_glyph.
        // For now we draw a colored block to indicate text position.
        let mut out = base.clone();

        let text_w = text.len() as u32 * font_size_px / 2;
        let text_h = font_size_px;

        for ty in y..(y + text_h).min(base.height) {
            for tx in x..(x + text_w).min(base.width) {
                if tx < base.width && ty < base.height {
                    let _ = out.set_rgba(tx, ty, color[0], color[1], color[2], color[3]);
                }
            }
        }

        Ok(out)
    }
}

// ============================================================================
// Transition types
// ============================================================================

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TransitionType {
    Crossfade,
    Wipe,
    FadeToBlack,
}

// ============================================================================
// Particle types
// ============================================================================

#[derive(Debug, Clone, Copy)]
pub enum ParticleType {
    Snow,
    Rain,
    Sparkles,
}

impl SceneRenderer {
    /// Convenience method to create a default renderer for 1080p30.
    pub fn default_1080p30() -> Self {
        Self::new(RenderConfig::default())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_render_transition_crossfade() {
        let renderer = SceneRenderer::default_1080p30();
        let a = VideoFrame::new_rgba(1920, 1080, 0).unwrap();
        a.fill_rgba(255, 0, 0, 255);
        let b = VideoFrame::new_rgba(1920, 1080, 1).unwrap();
        b.fill_rgba(0, 0, 255, 255);

        let frames = renderer.render_transition(
            &[a.clone()],
            &[b.clone()],
            TransitionType::Crossfade,
            1.0,
        ).unwrap();

        assert_eq!(frames.len(), renderer.config.fps as usize);
        assert_eq!(frames[0].get_rgba(100, 100), Some((255, 0, 0, 255)));
        assert_eq!(frames.last().unwrap().get_rgba(100, 100), Some((0, 0, 255, 255)));
    }

    #[test]
    fn test_render_particles() {
        let renderer = SceneRenderer::default_1080p30();
        let frames = renderer.render_particles(
            640, 480, 10, ParticleType::Snow, 30,
        ).unwrap();
        assert_eq!(frames.len(), 10);
        assert_eq!(frames[0].width, 640);
        assert_eq!(frames[0].height, 480);
    }
}
