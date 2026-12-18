/**
 * yogatik-video-core — Yogatik video core library.
 *
 * Provides:
 *   • VideoFrame: typed frame buffers (RGBA, YUV420, RGB24)
 *   • FrameBufferPool: zero-copy frame buffer reuse for high-throughput pipelines
 *   • Parallel frame blending & composition via Rayon (no GIL, true multi-core)
 *   • MP4 muxing via mp4 crate
 *   • Ken Burns effect, transitions, and scene composition primitives
 *   • Encoding presets and settings for fast/better/best quality tiers
 *
 * All pixel processing is done on contiguous Vec<u8> buffers with cache-friendly
 * loops. Rayon provides lock-free data parallelism across all CPU cores.
 */

use log::debug;
use rayon::prelude::*;
use serde::{Deserialize, Serialize};
use std::borrow::Cow;
use std::cmp;
use std::io::Write;
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::Mutex;
use thiserror::Error;

// ============================================================================
// Errors
// ============================================================================

#[derive(Error, Debug)]
pub enum CoreError {
    #[error("invalid frame dimensions: {0}x{1}")]
    InvalidDimensions(u32, u32),
    #[error("frame size {actual_width}x{actual_height} does not match encoder size {expected_width}x{expected_height}")]
    FrameSizeMismatch {
        expected_width: u32,
        expected_height: u32,
        actual_width: u32,
        actual_height: u32,
    },
    #[error("unsupported pixel format: {0:?}")]
    UnsupportedFormat(PixelFormat),
    #[error("buffer pool exhausted")]
    PoolExhausted,
    #[error("io error: {0}")]
    IoError(#[from] std::io::Error),
    #[error("video encoder failed: {0}")]
    EncoderFailed(String),
}

// ============================================================================
// Pixel formats
// ============================================================================

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum PixelFormat {
    RGBA8,   // 32-bit, 4 channels per pixel
    RGB24,   // 24-bit, 3 channels per pixel
    YUV420,  // planar YUV 4:2:0
}

impl PixelFormat {
    pub fn bytes_per_pixel(self) -> usize {
        match self {
            PixelFormat::RGBA8 => 4,
            PixelFormat::RGB24 => 3,
            PixelFormat::YUV420 => 1, // handled specially by plane size
        }
    }

    pub fn plane_sizes(self, width: u32, height: u32) -> Vec<usize> {
        match self {
            PixelFormat::RGBA8 => vec![(width * height * 4) as usize],
            PixelFormat::RGB24 => vec![(width * height * 3) as usize],
            PixelFormat::YUV420 => {
                let y = (width * height) as usize;
                let uv = ((width / 2) * (height / 2)) as usize;
                vec![y, uv, uv]
            }
        }
    }

    pub fn total_bytes(self, width: u32, height: u32) -> usize {
        self.plane_sizes(width, height).iter().sum()
    }
}

// ============================================================================
// VideoFrame — typed frame buffer
// ============================================================================

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct VideoFrame {
    pub width: u32,
    pub height: u32,
    pub format: PixelFormat,
    pub planes: Vec<Vec<u8>>,
    pub pts: i64, // presentation timestamp in microseconds
    pub duration: i64, // duration in microseconds
}

impl VideoFrame {
    pub fn new(width: u32, height: u32, format: PixelFormat, pts: i64) -> Result<Self, CoreError> {
        if width == 0 || height == 0 {
            return Err(CoreError::InvalidDimensions(width, height));
        }

        let planes = format
            .plane_sizes(width, height)
            .iter()
            .map(|&sz| vec![0u8; sz])
            .collect();

        Ok(VideoFrame {
            width,
            height,
            format,
            planes,
            pts,
            duration: 33_333, // default ~30fps
        })
    }

    pub fn new_rgba(width: u32, height: u32, pts: i64) -> Result<Self, CoreError> {
        Self::new(width, height, PixelFormat::RGBA8, pts)
    }

    pub fn rgba_plane(&self) -> &[u8] {
        match self.planes.first() {
            Some(p) => p.as_slice(),
            None => &[],
        }
    }

    pub fn rgba_plane_mut(&mut self) -> &mut [u8] {
        match self.planes.first_mut() {
            Some(p) => p.as_mut_slice(),
            None => &mut [],
        }
    }

    pub fn pixel_index(x: u32, y: u32, width: u32) -> usize {
        ((y * width + x) * 4) as usize
    }

    /// Set an RGBA pixel at (x, y).
    pub fn set_rgba(&mut self, x: u32, y: u32, r: u8, g: u8, b: u8, a: u8) -> Result<(), CoreError> {
        if x >= self.width || y >= self.height {
            return Err(CoreError::InvalidDimensions(x, y));
        }
        let idx = Self::pixel_index(x, y, self.width);
        let plane = self.rgba_plane_mut();
        if idx + 3 >= plane.len() {
            return Err(CoreError::InvalidDimensions(x, y));
        }
        plane[idx] = r;
        plane[idx + 1] = g;
        plane[idx + 2] = b;
        plane[idx + 3] = a;
        Ok(())
    }

    /// Get an RGBA pixel at (x, y).
    pub fn get_rgba(&self, x: u32, y: u32) -> Option<(u8, u8, u8, u8)> {
        if x >= self.width || y >= self.height {
            return None;
        }
        let idx = Self::pixel_index(x, y, self.width);
        let plane = self.rgba_plane();
        if idx + 3 >= plane.len() {
            return None;
        }
        Some((plane[idx], plane[idx + 1], plane[idx + 2], plane[idx + 3]))
    }

    /// Fill the entire RGBA plane with a solid color.
    pub fn fill_rgba(&mut self, r: u8, g: u8, b: u8, a: u8) {
        let plane = self.rgba_plane_mut();
        for chunk in plane.chunks_mut(4) {
            chunk[0] = r;
            chunk[1] = g;
            chunk[2] = b;
            chunk[3] = a;
        }
    }

    /// Convert to RGBA8 (clone). If already RGBA8, just clone.
    pub fn to_rgba8(&self) -> Result<VideoFrame, CoreError> {
        match self.format {
            PixelFormat::RGBA8 => Ok(self.clone()),
            PixelFormat::RGB24 => {
                let mut out = VideoFrame::new_rgba(self.width, self.height, self.pts)?;
                let src = self.rgba_plane();
                let dst = out.rgba_plane_mut();
                for i in (0..dst.len()).step_by(4) {
                    let si = (i / 4) * 3;
                    dst[i] = src[si];
                    dst[i + 1] = src[si + 1];
                    dst[i + 2] = src[si + 2];
                    dst[i + 3] = 255;
                }
                Ok(out)
            }
            PixelFormat::YUV420 => {
                let mut out = VideoFrame::new_rgba(self.width, self.height, self.pts)?;
                let y_plane = &self.planes[0];
                let u_plane = &self.planes[1];
                let v_plane = &self.planes[2];
                let dst = out.rgba_plane_mut();
                let w = self.width as usize;
                let h = self.height as usize;
                for y in 0..h {
                    for x in 0..w {
                        let idx = Self::pixel_index(x as u32, y as u32, self.width);
                        let yy = y_plane[y * w + x] as i32;
                        let uu = u_plane[(y / 2) * (w / 2) + (x / 2)] as i32 - 128;
                        let vv = v_plane[(y / 2) * (w / 2) + (x / 2)] as i32 - 128;
                        let r = ((yy * 1164 + vv * 1596 + 128) >> 10).clamp(0, 255) as u8;
                        let g = ((yy * 1164 - uu * 391 - vv * 813 + 128) >> 10).clamp(0, 255) as u8;
                        let b = ((yy * 1164 + uu * 2066 + 128) >> 10).clamp(0, 255) as u8;
                        dst[idx] = r;
                        dst[idx + 1] = g;
                        dst[idx + 2] = b;
                        dst[idx + 3] = 255;
                    }
                }
                Ok(out)
            }
        }
    }
}

// ============================================================================
// FrameBufferPool — zero-copy buffer reuse
// ============================================================================

#[derive(Debug)]
pub struct FrameBufferPool {
    buffers: Mutex<Vec<Vec<u8>>>,
    size: usize,
}

impl FrameBufferPool {
    pub fn new(buffer_size: usize, initial_count: usize) -> Self {
        let mut buffers = Vec::with_capacity(initial_count);
        for _ in 0..initial_count {
            buffers.push(vec![0u8; buffer_size]);
        }
        FrameBufferPool { buffers: Mutex::new(buffers), size: buffer_size }
    }

    pub fn acquire(&self) -> Vec<u8> {
        let mut bufs = self.buffers.lock().unwrap();
        if let Some(buf) = bufs.pop() {
            buf
        } else {
            vec![0u8; self.size]
        }
    }

    pub fn release(&self, buf: Vec<u8>) {
        if buf.len() == self.size {
            let mut bufs = self.buffers.lock().unwrap();
            bufs.push(buf);
        }
    }

    pub fn size(&self) -> usize {
        self.size
    }
}

// ============================================================================
// Encoding presets and settings
// ============================================================================

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum Preset {
    UltraFast,
    Fast,
    Balanced,
    High,
    Cinematic,
}

impl Preset {
    pub fn x264_preset(self) -> &'static str {
        match self {
            Preset::UltraFast => "ultrafast",
            Preset::Fast => "fast",
            Preset::Balanced => "medium",
            Preset::High => "slow",
            Preset::Cinematic => "placebo",
        }
    }

    pub fn crf(self) -> i32 {
        match self {
            Preset::UltraFast => 30,
            Preset::Fast => 25,
            Preset::Balanced => 20,
            Preset::High => 17,
            Preset::Cinematic => 15,
        }
    }

    pub fn estimated_encode_time_per_min(self) -> f64 {
        match self {
            Preset::UltraFast => 30.0,
            Preset::Fast => 45.0,
            Preset::Balanced => 60.0,
            Preset::High => 90.0,
            Preset::Cinematic => 150.0,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct EncodeSettings {
    pub preset: Preset,
    pub crf: Option<i32>,
    pub bitrate_kbps: Option<i32>,
    pub gop_size: i32,
    pub keyint_min: i32,
    pub threads: usize,
    pub hardware_accel: bool,
}

impl Default for EncodeSettings {
    fn default() -> Self {
        EncodeSettings {
            preset: Preset::Balanced,
            crf: None,
            bitrate_kbps: None,
            gop_size: 250,
            keyint_min: 25,
            threads: num_cpus::get(),
            hardware_accel: false,
        }
    }
}

impl EncodeSettings {
    pub fn ffmpeg_args(&self) -> Vec<String> {
        let mut args = vec![];

        args.push("-preset".into());
        args.push(self.preset.x264_preset().into());

        if let Some(crf) = self.crf {
            args.push("-crf".into());
            args.push(crf.to_string());
        }

        if let Some(br) = self.bitrate_kbps {
            args.push("-b:v".into());
            args.push(format!("{}k", br));
        }

        args.push("-g".into());
        args.push(self.gop_size.to_string());

        args.push("-keyint_min".into());
        args.push(self.keyint_min.to_string());

        args.push("-threads".into());
        args.push(self.threads.to_string());

        args.push("-pix_fmt".into());
        args.push("yuv420p".into());

        args
    }
}

// ============================================================================
// Parallel frame blending — Rayon-powered
// ============================================================================

/// Blend two RGBA frames with a given alpha (0.0–1.0).
/// Returns a new frame. Runs in parallel across rows using Rayon.
pub fn blend_frames(src: &VideoFrame, dst: &VideoFrame, alpha: f32) -> Result<VideoFrame, CoreError> {
    if src.width != dst.width || src.height != dst.height {
        return Err(CoreError::InvalidDimensions(src.width, src.height));
    }

    let mut out = VideoFrame::new(src.width, src.height, PixelFormat::RGBA8, src.pts)?;

    let src_plane = src.rgba_plane();
    let dst_plane = dst.rgba_plane();
    let out_plane = out.rgba_plane_mut();

    let row_bytes = (src.width as usize) * 4;
    out_plane
        .par_chunks_mut(row_bytes)
        .enumerate()
        .for_each(|(row_idx, out_row)| {
            let src_offset = row_idx * row_bytes;
            let dst_offset = row_idx * row_bytes;
            let a = (alpha.clamp(0.0, 1.0) * 255.0) as u32;
            let inv_a = 255 - a;

            for i in (0..out_row.len()).step_by(4) {
                let si = src_offset + i;
                let di = dst_offset + i;

                let sr = src_plane[si] as u32;
                let sg = src_plane[si + 1] as u32;
                let sb = src_plane[si + 2] as u32;

                let dr = dst_plane[di] as u32;
                let dg = dst_plane[di + 1] as u32;
                let db = dst_plane[di + 2] as u32;

                out_row[i] = ((sr * a + dr * inv_a) / 255) as u8;
                out_row[i + 1] = ((sg * a + dg * inv_a) / 255) as u8;
                out_row[i + 2] = ((sb * a + db * inv_a) / 255) as u8;
                out_row[i + 3] = cmp::max(src_plane[si + 3], dst_plane[di + 3]);
            }
        });

    Ok(out)
}

/// Blend a list of frames with per-frame weights using Rayon parallelism.
pub fn blend_frames_weighted(
    frames: &[&VideoFrame],
    weights: &[f32],
) -> Result<VideoFrame, CoreError> {
    if frames.is_empty() {
        return Err(CoreError::InvalidDimensions(0, 0));
    }

    let first = frames[0];
    for f in frames.iter() {
        if f.width != first.width || f.height != first.height {
            return Err(CoreError::InvalidDimensions(first.width, first.height));
        }
    }

    let mut out =
        VideoFrame::new(first.width, first.height, PixelFormat::RGBA8, first.pts)?;
    let row_bytes = (first.width as usize) * 4;
    let out_plane = out.rgba_plane_mut();

    // Zero accumulate buffer
    for pixel in out_plane.chunks_mut(4) {
        pixel[0] = 0;
        pixel[1] = 0;
        pixel[2] = 0;
        pixel[3] = 0;
    }

    // Accumulate weighted contributions per frame (Rayon-parallel across rows within each frame)
    for (frame_idx, frame) in frames.iter().enumerate() {
        let weight = weights.get(frame_idx).copied().unwrap_or(1.0);
        if weight <= 0.0 {
            continue;
        }

        let w_u32 = (weight.clamp(0.0, 1.0) * 255.0) as u32;
        let frame_plane = frame.rgba_plane();

        out_plane
            .par_chunks_mut(row_bytes)
            .enumerate()
            .for_each(|(row_idx, out_row)| {
                let src_offset = row_idx * row_bytes;

                for i in (0..out_row.len()).step_by(4) {
                    let si = src_offset + i;
                    if si + 3 >= frame_plane.len() {
                        break;
                    }

                    let r_prev = out_row[i] as u32;
                    let g_prev = out_row[i + 1] as u32;
                    let b_prev = out_row[i + 2] as u32;

                    let r_add = (frame_plane[si] as u32 * w_u32) / 255;
                    let g_add = (frame_plane[si + 1] as u32 * w_u32) / 255;
                    let b_add = (frame_plane[si + 2] as u32 * w_u32) / 255;

                    out_row[i] =
                        cmp::min(r_prev.saturating_add(r_add), 255) as u8;
                    out_row[i + 1] =
                        cmp::min(g_prev.saturating_add(g_add), 255) as u8;
                    out_row[i + 2] =
                        cmp::min(b_prev.saturating_add(b_add), 255) as u8;
                }
            });
    }

    Ok(out)
}

/// Parallel compose multiple frames into a single canvas with per-frame offset.
pub fn compose_frames_offset(
    canvas_width: u32,
    canvas_height: u32,
    frames: &[(u32, u32, &VideoFrame)], // (x_offset, y_offset, frame)
) -> Result<VideoFrame, CoreError> {
    if frames.is_empty() {
        return Err(CoreError::InvalidDimensions(canvas_width, canvas_height));
    }

    let mut canvas =
        VideoFrame::new(canvas_width, canvas_height, PixelFormat::RGBA8, frames[0].2.pts)?;

    canvas.fill_rgba(0, 0, 0, 0); // transparent background

    let row_bytes = (canvas_width as usize) * 4;
    // Convert non-RGBA inputs once, then parallelize by destination row. Each
    // row has one writer and layers are still composed in input order, so
    // overlapping layers cannot race or change z-order between runs.
    let rgba_frames: Vec<(u32, u32, Cow<'_, VideoFrame>)> = frames
        .iter()
        .map(|(x, y, frame)| {
            let rgba = if frame.format == PixelFormat::RGBA8 {
                Cow::Borrowed(*frame)
            } else {
                Cow::Owned(frame.to_rgba8()?)
            };
            Ok((*x, *y, rgba))
        })
        .collect::<Result<_, CoreError>>()?;

    canvas
        .rgba_plane_mut()
        .par_chunks_mut(row_bytes)
        .enumerate()
        .for_each(|(dst_y, dst_row)| {
            for (ox, oy, frame) in &rgba_frames {
                if dst_y < *oy as usize || dst_y >= *oy as usize + frame.height as usize {
                    continue;
                }
                let src_y = dst_y - *oy as usize;
                let src_row_start = src_y * frame.width as usize * 4;
                let src_row = &frame.rgba_plane()[src_row_start..src_row_start + frame.width as usize * 4];
                let dst_x_start = *ox as usize;
                if dst_x_start >= canvas_width as usize {
                    continue;
                }
                let copy_pixels = (frame.width as usize).min(canvas_width as usize - dst_x_start);
                for x in 0..copy_pixels {
                    let si = x * 4;
                    let di = (dst_x_start + x) * 4;
                    let sa = src_row[si + 3] as u32;
                    if sa == 0 {
                        continue;
                    }
                    let da = dst_row[di + 3] as u32;
                    let inv_sa = 255 - sa;
                    let out_a = sa + (da * inv_sa + 127) / 255;
                    if out_a == 0 {
                        continue;
                    }
                    for channel in 0..3 {
                        let src_premul = src_row[si + channel] as u32 * sa;
                        let dst_premul = (dst_row[di + channel] as u32 * da * inv_sa + 127) / 255;
                        dst_row[di + channel] = ((src_premul + dst_premul + out_a / 2) / out_a).min(255) as u8;
                    }
                    dst_row[di + 3] = out_a.min(255) as u8;
                }
            }
        });

    Ok(canvas)
}

// ============================================================================
// Ken Burns effect (pan & zoom)
// ============================================================================

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct KenBurnsParams {
    pub start_scale: f64,
    pub end_scale: f64,
    pub start_x: f64,
    pub end_x: f64,
    pub start_y: f64,
    pub end_y: f64,
}

impl Default for KenBurnsParams {
    fn default() -> Self {
        KenBurnsParams {
            start_scale: 1.0,
            end_scale: 1.1,
            start_x: 0.5,
            end_x: 0.5,
            start_y: 0.5,
            end_y: 0.5,
        }
    }
}

/// Apply Ken Burns effect to a frame at progress t (0.0–1.0).
/// Crops and scales according to interpolated parameters.
pub fn ken_burns_apply(
    src: &VideoFrame,
    params: &KenBurnsParams,
    t: f64,
) -> Result<VideoFrame, CoreError> {
    let t = t.clamp(0.0, 1.0);

    let scale =
        params.start_scale + (params.end_scale - params.start_scale) * t;
    let cx =
        params.start_x + (params.end_x - params.start_x) * t;
    let cy =
        params.start_y + (params.end_y - params.start_y) * t;

    // Compute crop rectangle in source coordinates
    let crop_w_f = src.width as f64 / scale;
    let crop_h_f = src.height as f64 / scale;
    let crop_w = (crop_w_f.round() as u32).max(1);
    let crop_h = (crop_h_f.round() as u32).max(1);

    // Center point clamped to valid crop region within source
    let min_cx = crop_w_f / 2.0 / src.width as f64;
    let max_cx = 1.0 - min_cx;
    let min_cy = crop_h_f / 2.0 / src.height as f64;
    let max_cy = 1.0 - min_cy;

    let cx_clamped = cx.clamp(min_cx, max_cx);
    let cy_clamped = cy.clamp(min_cy, max_cy);

    // Top-left corner of crop in source pixels
    let crop_x = ((cx_clamped * src.width as f64) - crop_w_f / 2.0)
        .clamp(0.0, src.width as f64 - crop_w_f)
        .round() as i64;
    let crop_y = ((cy_clamped * src.height as f64) - crop_h_f / 2.0)
        .clamp(0.0, src.height as f64 - crop_h_f)
        .round() as i64;

    // Crop then scale back to original size
    let mut cropped =
        VideoFrame::new(crop_w, crop_h, PixelFormat::RGBA8, src.pts)?;
    let src_plane = src.rgba_plane();
    let dst_plane = cropped.rgba_plane_mut();
    let src_stride = (src.width as usize) * 4;

    for y in 0..crop_h {
        let src_y = (crop_y + y as i64).clamp(0, src.height as i64 - 1) as usize;
        let dst_row_offset = (y as usize) * (crop_w as usize) * 4;

        for x in 0..crop_w {
            let src_x =
                (crop_x.max(0) as usize + x as usize).min(src.width as usize - 1);
            let si = src_y * src_stride + src_x * 4;
            let di = dst_row_offset + (x as usize) * 4;

            dst_plane[di] = src_plane[si];
            dst_plane[di + 1] = src_plane[si + 1];
            dst_plane[di + 2] = src_plane[si + 2];
            dst_plane[di + 3] = src_plane[si + 3];
        }
    }

    // Scale cropped back to original dimensions using nearest-neighbor
    // (for high quality, you'd want bilinear; nearest is fast and adequate)
    let mut out =
        VideoFrame::new(src.width, src.height, PixelFormat::RGBA8, src.pts)?;
    let out_plane = out.rgba_plane_mut();
    let cropped_plane = cropped.rgba_plane();

    let x_scale = crop_w as f64 / src.width as f64;
    let y_scale = crop_h as f64 / src.height as f64;

    out_plane
        .par_chunks_mut((src.width as usize) * 4)
        .enumerate()
        .for_each(|(out_y, out_row)| {
            let cy_src = ((out_y as f64 * y_scale).round() as usize).min(crop_h as usize - 1);
            let cropped_row_offset = cy_src * (crop_w as usize) * 4;

            for out_x in 0..src.width {
                let cx_src = ((out_x as f64 * x_scale).round() as usize).min(crop_w as usize - 1);
                let di = (out_x as usize) * 4;
                let si = cropped_row_offset + cx_src * 4;

                if si + 3 < cropped_plane.len() {
                    out_row[di] = cropped_plane[si];
                    out_row[di + 1] = cropped_plane[si + 1];
                    out_row[di + 2] = cropped_plane[si + 2];
                    out_row[di + 3] = cropped_plane[si + 3];
                }
            }
        });

    Ok(out)
}

// ============================================================================
// Transition: cross-fade between two frames at progress t
// ============================================================================

/// Cross-fade transition between two frames at progress t (0.0–1.0).
pub fn crossfade(
    from: &VideoFrame,
    to: &VideoFrame,
    t: f64,
) -> Result<VideoFrame, CoreError> {
    if from.width != to.width || from.height != to.height {
        return Err(CoreError::InvalidDimensions(from.width, from.height));
    }

    let alpha_from = (1.0 - t).clamp(0.0, 1.0) as f32;
    blend_frames(from, to, 1.0 - alpha_from)
}

/// Wipe transition: slide `to` over `from` horizontally at progress t.
pub fn wipe(
    from: &VideoFrame,
    to: &VideoFrame,
    t: f64,
) -> Result<VideoFrame, CoreError> {
    if from.width != to.width || from.height != to.height {
        return Err(CoreError::InvalidDimensions(from.width, from.height));
    }

    let mut out = VideoFrame::new(from.width, from.height, PixelFormat::RGBA8, from.pts)?;

    let from_plane = from.rgba_plane();
    let to_plane = to.rgba_plane();
    let out_plane = out.rgba_plane_mut();

    let wipe_x = (from.width as f64 * t.clamp(0.0, 1.0)) as u32;
    let row_bytes = (from.width as usize) * 4;

    out_plane
        .par_chunks_mut(row_bytes)
        .enumerate()
        .for_each(|(row_idx, out_row)| {
            for x in 0..from.width {
                let di = (x as usize) * 4;
                if x < wipe_x {
                    // Use `to` frame on the left side of wipe
                    let si = (row_idx * row_bytes) + di as usize;
                    if si + 3 < to_plane.len() {
                        out_row[di] = to_plane[si];
                        out_row[di + 1] = to_plane[si + 1];
                        out_row[di + 2] = to_plane[si + 2];
                        out_row[di + 3] = to_plane[si + 3];
                    }
                } else {
                    // Use `from` frame on the right side
                    let si = (row_idx * row_bytes) + di as usize;
                    if si + 3 < from_plane.len() {
                        out_row[di] = from_plane[si];
                        out_row[di + 1] = from_plane[si + 1];
                        out_row[di + 2] = from_plane[si + 2];
                        out_row[di + 3] = from_plane[si + 3];
                    }
                }
            }
        });

    Ok(out)
}

// ============================================================================
// MP4 muxer
// ============================================================================

/// MP4 encoder that streams raw RGBA frames into the system FFmpeg executable.
pub struct Mp4Muxer {
    child: Option<Child>,
    stdin: Option<ChildStdin>,
    width: u32,
    height: u32,
    fps: u32,
}

impl Mp4Muxer {
    pub fn new(path: &str, width: u32, height: u32, fps: u32) -> Result<Self, CoreError> {
        if width == 0 || height == 0 || width % 2 != 0 || height % 2 != 0 {
            return Err(CoreError::InvalidDimensions(width, height));
        }
        let fps = fps.max(1);
        let mut child = Command::new("ffmpeg")
            .args([
                "-y",
                "-nostats",
                "-loglevel",
                "error",
                "-f",
                "rawvideo",
                "-pixel_format",
                "rgba",
                "-video_size",
                &format!("{width}x{height}"),
                "-framerate",
                &fps.to_string(),
                "-i",
                "pipe:0",
                "-an",
                "-c:v",
                "libx264",
                "-preset",
                "veryfast",
                "-crf",
                "20",
                "-pix_fmt",
                "yuv420p",
                "-movflags",
                "+faststart",
                "-f",
                "mp4",
                path,
            ])
            .stdin(Stdio::piped())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()?;
        let stdin = child.stdin.take().ok_or_else(|| {
            CoreError::EncoderFailed("FFmpeg did not provide a frame input stream".into())
        })?;

        Ok(Mp4Muxer {
            child: Some(child),
            stdin: Some(stdin),
            width,
            height,
            fps,
        })
    }

    pub fn write_frame(&mut self, frame: &VideoFrame) -> Result<(), CoreError> {
        if frame.width != self.width || frame.height != self.height {
            return Err(CoreError::FrameSizeMismatch {
                expected_width: self.width,
                expected_height: self.height,
                actual_width: frame.width,
                actual_height: frame.height,
            });
        }
        let rgba_frame = frame.to_rgba8()?;
        let stdin = self.stdin.as_mut().ok_or_else(|| {
            CoreError::EncoderFailed("cannot write a frame after finalizing the video".into())
        })?;
        stdin.write_all(rgba_frame.rgba_plane())?;
        debug!(
            "Wrote frame width={} height={} fps={}",
            frame.width, frame.height, self.fps
        );
        Ok(())
    }

    fn finish(&mut self) -> Result<(), CoreError> {
        self.stdin.take(); // EOF tells FFmpeg that all frames have arrived.
        if let Some(mut child) = self.child.take() {
            let status = child.wait()?;
            if !status.success() {
                return Err(CoreError::EncoderFailed(format!(
                    "FFmpeg exited with status {status}"
                )));
            }
        }
        Ok(())
    }

    pub fn finalize(mut self) -> Result<(), CoreError> {
        self.finish()
    }
}

impl Drop for Mp4Muxer {
    fn drop(&mut self) {
        if let Err(error) = self.finish() {
            log::warn!("Mp4Muxer drop finalize error: {}", error);
        }
    }
}

// ============================================================================
// Frame resizing (nearest neighbor, fast)
// ============================================================================

/// Resize an RGBA frame to new dimensions using nearest-neighbor interpolation.
pub fn resize_nearest(
    src: &VideoFrame,
    new_width: u32,
    new_height: u32,
) -> Result<VideoFrame, CoreError> {
    if new_width == 0 || new_height == 0 {
        return Err(CoreError::InvalidDimensions(new_width, new_height));
    }

    let mut out =
        VideoFrame::new(new_width, new_height, PixelFormat::RGBA8, src.pts)?;
    let src_plane = src.rgba_plane();
    let dst_plane = out.rgba_plane_mut();

    let x_scale = src.width as f64 / new_width as f64;
    let y_scale = src.height as f64 / new_height as f64;

    dst_plane
        .par_chunks_mut((new_width as usize) * 4)
        .enumerate()
        .for_each(|(out_y, out_row)| {
            let src_y =
                ((out_y as f64 * y_scale).round() as usize).min(src.height as usize - 1);
            for out_x in 0..new_width {
                let src_x =
                    ((out_x as f64 * x_scale).round() as usize).min(src.width as usize - 1);
                let si = src_y * (src.width as usize) * 4 + src_x * 4;
                let di = (out_x as usize) * 4;

                out_row[di] = src_plane[si];
                out_row[di + 1] = src_plane[si + 1];
                out_row[di + 2] = src_plane[si + 2];
                out_row[di + 3] = src_plane[si + 3];
            }
        });

    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_blend_frames() {
        let a = VideoFrame::new_rgba(4, 4, 0).unwrap();
        a.fill_rgba(255, 0, 0, 255);
        let b = VideoFrame::new_rgba(4, 4, 0).unwrap();
        b.fill_rgba(0, 255, 0, 255);

        let out = blend_frames(&a, &b, 0.5).unwrap();
        assert_eq!(out.get_rgba(0, 0), Some((127, 127, 0, 255)));
    }

    #[test]
    fn test_ken_burns() {
        let frame = VideoFrame::new_rgba(100, 100, 0).unwrap();
        frame.fill_rgba(255, 0, 0, 255);
        let params = KenBurnsParams::default();
        let out = ken_burns_apply(&frame, &params, 0.5).unwrap();
        assert_eq!(out.width, frame.width);
        assert_eq!(out.height, frame.height);
    }

    #[test]
    fn test_compose_frames_offset() {
        let a = VideoFrame::new_rgba(10, 10, 0).unwrap();
        a.fill_rgba(255, 0, 0, 255);

        let canvas =
            compose_frames_offset(50, 50, &[(20, 20, &a)]).unwrap();
        assert_eq!(canvas.get_rgba(25, 25), Some((255, 0, 0, 255)));
        assert_eq!(canvas.get_rgba(5, 5), Some((0, 0, 0, 0)));
    }
}
