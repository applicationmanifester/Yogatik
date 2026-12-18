/**
 * yogatik-video-compositor — Multi-layer alpha compositing with blend modes.
 *
 * Provides:
 *   • Multi-layer frame composition with per-layer opacity and blend modes
 *   • Supported blend modes: Normal, Add, Multiply, Screen, Overlay, Difference, Exclusion
 *   • Parallel row processing via Rayon
 *   • Zero-copy output buffer reuse
 */

use rayon::prelude::*;
use serde::{Deserialize, Serialize};
use thiserror::Error;
use yogatik_video_core::{PixelFormat, VideoFrame};

#[derive(Error, Debug)]
pub enum CompositorError {
    #[error("frame error: {0}")]
    FrameError(#[from] yogatik_video_core::CoreError),
    #[error("dimension mismatch")]
    DimensionMismatch,
}

// ============================================================================
// Blend modes
// ============================================================================

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum CompositeBlendMode {
    Normal,
    Add,
    Multiply,
    Screen,
    Overlay,
    Difference,
    Exclusion,
}

impl Default for CompositeBlendMode {
    fn default() -> Self {
        CompositeBlendMode::Normal
    }
}

// ============================================================================
// Layer definition
// ============================================================================

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CompositeLayer {
    pub frame: VideoFrame,
    pub x_offset: i32,
    pub y_offset: i32,
    pub opacity: f32,     // 0.0–1.0
    pub blend_mode: CompositeBlendMode,
}

impl CompositeLayer {
    pub fn new(frame: VideoFrame) -> Self {
        CompositeLayer {
            x_offset: 0,
            y_offset: 0,
            opacity: 1.0,
            blend_mode: CompositeBlendMode::Normal,
            frame,
        }
    }

    pub fn with_offset(mut self, x: i32, y: i32) -> Self {
        self.x_offset = x;
        self.y_offset = y;
        self
    }

    pub fn with_opacity(mut self, opacity: f32) -> Self {
        self.opacity = opacity.clamp(0.0, 1.0);
        self
    }

    pub fn with_blend_mode(mut self, mode: CompositeBlendMode) -> Self {
        self.blend_mode = mode;
        self
    }
}

// ============================================================================
// Compositor engine
// ============================================================================

pub struct Compositor {
    canvas_width: u32,
    canvas_height: u32,
}

impl Compositor {
    pub fn new(width: u32, height: u32) -> Self {
        Compositor {
            canvas_width: width,
            canvas_height: height,
        }
    }

    /// Compose multiple layers onto a transparent canvas.
    /// Layers are composited in order (first layer at bottom).
    pub fn compose(
        &self,
        layers: &[CompositeLayer],
    ) -> Result<VideoFrame, CompositorError> {
        let mut canvas =
            VideoFrame::new(self.canvas_width, self.canvas_height, PixelFormat::RGBA8, 0)?;
        canvas.fill_rgba(0, 0, 0, 0);

        let row_bytes = (self.canvas_width as usize) * 4;
        let canvas_plane = canvas.rgba_plane_mut();

        // Process each layer sequentially (order matters), but rows within each layer in parallel
        for layer in layers.iter() {
            self.blend_layer(canvas_plane, layer, row_bytes);
        }

        Ok(canvas)
    }

    /// Compose onto an existing background frame.
    pub fn compose_on(
        &self,
        background: &mut VideoFrame,
        layers: &[CompositeLayer],
    ) -> Result<(), CompositorError> {
        if background.width != self.canvas_width || background.height != self.canvas_height {
            return Err(CompositorError::DimensionMismatch);
        }

        let row_bytes = (self.canvas_width as usize) * 4;
        let canvas_plane = background.rgba_plane_mut();

        for layer in layers.iter() {
            self.blend_layer(canvas_plane, layer, row_bytes);
        }

        Ok(())
    }

    fn blend_layer(
        &self,
        canvas_plane: &mut [u8],
        layer: &CompositeLayer,
        row_bytes: usize,
    ) {
        let layer_plane = layer.frame.rgba_plane();
        let layer_width = layer.frame.width as usize;
        let layer_height = layer.frame.height as usize;
        let layer_row_bytes = layer_width * 4;
        let opacity = (layer.opacity * 255.0) as u32;

        // Compute overlap region
        let start_x = if layer.x_offset >= 0 { layer.x_offset as usize } else { 0 };
        let start_y = if layer.y_offset >= 0 { layer.y_offset as usize } else { 0 };
        let end_x = ((layer.x_offset + layer.frame.width as i32).min(self.canvas_width as i32) as usize)
            .min(self.canvas_width as usize);
        let end_y = ((layer.y_offset + layer.frame.height as i32).min(self.canvas_height as i32) as usize)
            .min(self.canvas_height as usize);

        let src_start_x = if layer.x_offset < 0 { (-layer.x_offset) as usize } else { 0 };
        let src_start_y = if layer.y_offset < 0 { (-layer.y_offset) as usize } else { 0 };

        for y in start_y..end_y {
            let src_y = src_start_y + (y - start_y);
            if src_y >= layer_height {
                continue;
            }

            let dst_row_offset = y * row_bytes + start_x * 4;
            let src_row_offset = src_y * layer_row_bytes + src_start_x * 4;

            // Process this row in parallel across chunks
            let width_to_process = (end_x - start_x) * 4;
            canvas_plane[dst_row_offset..dst_row_offset + width_to_process]
                .par_chunks_mut(4)
                .enumerate()
                .for_each(|(px_idx, dst_pixel)| {
                    let sx = src_row_offset + px_idx * 4;
                    if sx + 3 >= layer_plane.len() {
                        return;
                    }

                    let sa = layer_plane[sx + 3] as u32 * opacity / 255;
                    if sa == 0 {
                        return;
                    }

                    let ca_r = dst_pixel[0] as u32;
                    let ca_g = dst_pixel[1] as u32;
                    let ca_b = dst_pixel[2] as u32;
                    let da = dst_pixel[3] as u32;

                    let sr = layer_plane[sx] as u32;
                    let sg = layer_plane[sx + 1] as u32;
                    let sb = layer_plane[sx + 2] as u32;

                    let (nr, ng, nb) = match layer.blend_mode {
                        CompositeBlendMode::Normal => (sr, sg, sb),
                        CompositeBlendMode::Add => {
                            ((sr + ca_r).min(255), (sg + ca_g).min(255), (sb + ca_b).min(255))
                        }
                        CompositeBlendMode::Multiply => {
                            ((sr * ca_r / 255), (sg * ca_g / 255), (sb * ca_b / 255))
                        }
                        CompositeBlendMode::Screen => {
                            (255 - ((255 - sr) * (255 - ca_r) / 255),
                             255 - ((255 - sg) * (255 - ca_g) / 255),
                             255 - ((255 - sb) * (255 - ca_b) / 255))
                        }
                        CompositeBlendMode::Overlay => {
                            let ov_r = if ca_r < 128 {
                                (2 * sr * ca_r / 255)
                            } else {
                                255 - (2 * (255 - sr) * (255 - ca_r) / 255)
                            };
                            let ov_g = if ca_g < 128 {
                                (2 * sg * ca_g / 255)
                            } else {
                                255 - (2 * (255 - sg) * (255 - ca_g) / 255)
                            };
                            let ov_b = if ca_b < 128 {
                                (2 * sb * ca_b / 255)
                            } else {
                                255 - (2 * (255 - sb) * (255 - ca_b) / 255)
                            };
                            (ov_r.min(255), ov_g.min(255), ov_b.min(255))
                        }
                        CompositeBlendMode::Difference => {
                            ((sr as i32 - ca_r as i32).abs() as u32,
                             (sg as i32 - ca_g as i32).abs() as u32,
                             (sb as i32 - ca_b as i32).abs() as u32)
                        }
                        CompositeBlendMode::Exclusion => {
                            ((sr + ca_r - 2 * sr * ca_r / 255).min(255),
                             (sg + ca_g - 2 * sg * ca_g / 255).min(255),
                             (sb + ca_b - 2 * sb * ca_b / 255).min(255))
                        }
                    };

                    // Apply alpha blending of blended result onto canvas
                    let inv_sa = 255 - sa;
                    let out_a = sa + (da * inv_sa + 127) / 255;
                    if out_a == 0 {
                        return;
                    }
                    for (channel, blended) in [(0, nr), (1, ng), (2, nb)] {
                        let src_premul = blended * sa;
                        let dst_premul = (dst_pixel[channel] as u32 * da * inv_sa + 127) / 255;
                        dst_pixel[channel] = ((src_premul + dst_premul + out_a / 2) / out_a).min(255) as u8;
                    }
                    dst_pixel[3] = out_a.min(255) as u8;
                });
        }
    }

    pub fn width(&self) -> u32 { self.canvas_width }
    pub fn height(&self) -> u32 { self.canvas_height }
}

#[cfg(test)]
mod tests {
    use super::*;
    use yogatik_video_core::VideoFrame;

    #[test]
    fn test_compose_normal() {
        let mut bg = VideoFrame::new_rgba(100, 100, 0).unwrap();
        bg.fill_rgba(0, 0, 0, 255);

        let mut fg = VideoFrame::new_rgba(100, 100, 1).unwrap();
        fg.fill_rgba(255, 0, 0, 128); // semi-transparent red

        let comp = Compositor::new(100, 100);
        let result = comp.compose(&[CompositeLayer::new(fg)]).unwrap();

        // Semi-transparent red over black should give ~128 red
        assert_eq!(result.get_rgba(50, 50), Some((128, 0, 0, 128)));
    }

    #[test]
    fn test_compose_add_mode() {
        let mut bg = VideoFrame::new_rgba(100, 100, 0).unwrap();
        bg.fill_rgba(100, 100, 100, 255);

        let mut fg = VideoFrame::new_rgba(100, 100, 1).unwrap();
        fg.fill_rgba(100, 100, 100, 255);

        let comp = Compositor::new(100, 100);
        let result = comp.compose(&[
            CompositeLayer::new(bg.clone()),
            CompositeLayer::new(fg).with_blend_mode(CompositeBlendMode::Add),
        ]).unwrap();

        // Add mode: min(100+100, 255) = 200
        assert_eq!(result.get_rgba(50, 50), Some((200, 200, 200, 255)));
    }

    #[test]
    fn test_layer_with_offset() {
        let mut fg = VideoFrame::new_rgba(10, 10, 1).unwrap();
        fg.fill_rgba(255, 0, 0, 255);

        let comp = Compositor::new(100, 100);
        let result = comp.compose(&[
            CompositeLayer::new(fg).with_offset(40, 40),
        ]).unwrap();

        assert_eq!(result.get_rgba(45, 45), Some((255, 0, 0, 255)));
        assert_eq!(result.get_rgba(10, 10), Some((0, 0, 0, 0)));
    }
}
