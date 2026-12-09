/**
 * yogatik-image-proc — Image preprocessing for OCR/segmentation pipeline
 * Port of frontend/src/vision/preprocess.ts, maskOps.ts, imageStats.ts
 */

use image::{DynamicImage, GrayImage, ImageBuffer, Luma};
use imageproc::contrast::adaptive_threshold;
use imageproc::morphology::{dilate, erode};
use rayon::prelude::*;
use rle::{merge_iterator, Encoder, Rle};
use serde::{Deserialize, Serialize};
use std::collections::VecDeque;
use thiserror::Error;

#[derive(Error, Debug)]
pub enum ImageProcError {
    #[error("Invalid image dimensions: {0}")]
    InvalidDimensions(String),
    #[error("Processing failed: {0}")]
    ProcessingFailed(String),
    #[error("RLE encoding failed: {0}")]
    RleError(String),
}

pub type Result<T> = std::result::Result<T, ImageProcError>;

/// Configuration for Sauvola local thresholding
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SauvolaConfig {
    pub window_size: usize,      // Must be odd, e.g., 15, 25, 51
    pub k: f32,                  // Sensitivity factor, typically 0.2-0.5
    pub r: f32,                  // Dynamic range, typically 128 for 8-bit
}

impl Default for SauvolaConfig {
    fn default() -> Self {
        Self {
            window_size: 25,
            k: 0.35,
            r: 128.0,
        }
    }
}

/// Configuration for image statistics
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ImageStatsConfig {
    pub downsample_max: u32,     // Max dimension for stats computation
    pub color_quantization: usize, // Number of color bins
}

impl Default for ImageStatsConfig {
    fn default() -> Self {
        Self {
            downsample_max: 256,
            color_quantization: 64,
        }
    }
}

/// Output of image classification
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ImageClassification {
    pub image_type: ImageType,
    pub is_dark_mode: bool,
    pub dominant_colors: Vec<[u8; 3]>,
    pub edge_density: f32,
    pub color_count: usize,
    pub luma_profile: LumaProfile,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ImageType {
    Photo,
    Ui,
    Document,
    Diagram,
    Unknown,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LumaProfile {
    pub mean: f32,
    pub std_dev: f32,
    pub histogram: Vec<u32>, // 256 bins
    pub text_bands: Vec<(u32, u32)>, // (y_start, height) of text-like bands
}

/// Connected component for mask operations
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ConnectedComponent {
    pub id: u32,
    pub area: u32,
    pub bbox: BoundingBox,
    pub centroid: (f32, f32),
    pub stability_score: f32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BoundingBox {
    pub x: u32,
    pub y: u32,
    pub width: u32,
    pub height: u32,
}

impl BoundingBox {
    pub fn area(&self) -> u32 {
        self.width * self.height
    }

    pub fn intersects(&self, other: &BoundingBox) -> bool {
        self.x < other.x + other.width &&
        self.x + self.width > other.x &&
        self.y < other.y + other.height &&
        self.y + self.height > other.y
    }
}

/// RLE-encoded mask (column-major for COCO compatibility)
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RleMask {
    pub width: u32,
    pub height: u32,
    pub counts: Vec<u32>, // Alternating: zeros, ones, zeros, ones...
    pub column_major: bool,
}

/// Main entry point for image preprocessing pipeline
pub struct ImageProcessor;

impl ImageProcessor {
    /// Full preprocessing pipeline for OCR: grayscale -> contrast stretch -> Sauvola threshold
    pub fn preprocess_for_ocr(
        img: &DynamicImage,
        config: Option<SauvolaConfig>,
    ) -> Result<GrayImage> {
        let gray = img.to_luma8();
        let stretched = Self::contrast_stretch(&gray);
        let thresholded = Self::sauvola_threshold(&stretched, config.unwrap_or_default())?;
        Ok(thresholded)
    }

    /// Contrast stretch for dark-mode images (invert + stretch)
    pub fn contrast_stretch(img: &GrayImage) -> GrayImage {
        let (min_val, max_val) = Self::compute_percentiles(img, 1.0, 99.0);
        if max_val <= min_val {
            return img.clone();
        }
        let scale = 255.0 / (max_val - min_val) as f32;
        img.par_pixels_mut().for_each(|p| {
            let val = p.0[0] as f32;
            let stretched = ((val - min_val as f32) * scale).clamp(0.0, 255.0) as u8;
            p.0[0] = stretched;
        });
        img.clone()
    }

    /// Sauvola local adaptive thresholding (better than global for UI screenshots)
    pub fn sauvola_threshold(img: &GrayImage, config: SauvolaConfig) -> Result<GrayImage> {
        let (width, height) = img.dimensions();
        let half_window = config.window_size / 2;

        // Convert to f32 for computation
        let integral = Self::compute_integral_image(img);
        let integral_sq = Self::compute_integral_image_squared(img);

        let mut output = GrayImage::new(width, height);

        output.par_pixels_mut().for_each(|p| {
            let x = p.x() as i32;
            let y = p.y() as i32;

            let x1 = (x - half_window as i32).max(0) as usize;
            let y1 = (y - half_window as i32).max(0) as usize;
            let x2 = (x + half_window as i32).min(width as i32 - 1) as usize;
            let y2 = (y + half_window as i32).min(height as i32 - 1) as usize;

            let area = ((x2 - x1 + 1) * (y2 - y1 + 1)) as f32;
            if area == 0.0 {
                p.0[0] = 0;
                return;
            }

            let sum = Self::integral_sum(&integral, x1, y1, x2, y2);
            let sum_sq = Self::integral_sum(&integral_sq, x1, y1, x2, y2);

            let mean = sum / area;
            let variance = (sum_sq / area) - (mean * mean);
            let std_dev = variance.max(0.0).sqrt();

            let threshold = mean * (1.0 + config.k * ((std_dev / config.r) - 1.0));
            let pixel_val = img.get_pixel(x as u32, y as u32).0[0] as f32;

            p.0[0] = if pixel_val > threshold { 255 } else { 0 };
        });

        Ok(output)
    }

    /// Invert image (for dark mode)
    pub fn invert(img: &GrayImage) -> GrayImage {
        let mut out = img.clone();
        out.par_pixels_mut().for_each(|p| p.0[0] = 255 - p.0[0]);
        out
    }

    /// Upscale small images for better OCR
    pub fn upscale_for_ocr(img: &DynamicImage, target_min_dim: u32) -> DynamicImage {
        let (w, h) = img.dimensions();
        let min_dim = w.min(h);
        if min_dim >= target_min_dim {
            return img.clone();
        }
        let scale = target_min_dim as f32 / min_dim as f32;
        let new_w = (w as f32 * scale).round() as u32;
        let new_h = (h as f32 * scale).round() as u32;
        img.resize(new_w, new_h, image::imageops::FilterType::Lanczos3)
    }

    // Helper: Compute integral image for fast box sums
    fn compute_integral_image(img: &GrayImage) -> Vec<f32> {
        let (width, height) = img.dimensions();
        let mut integral = vec![0.0f32; ((width + 1) * (height + 1)) as usize];

        for y in 0..height {
            let mut row_sum = 0.0f32;
            for x in 0..width {
                row_sum += img.get_pixel(x, y).0[0] as f32;
                integral[((y + 1) * (width + 1) + x + 1) as usize] =
                    integral[(y * (width + 1) + x + 1) as usize] + row_sum;
            }
        }
        integral
    }

    fn compute_integral_image_squared(img: &GrayImage) -> Vec<f32> {
        let (width, height) = img.dimensions();
        let mut integral = vec![0.0f32; ((width + 1) * (height + 1)) as usize];

        for y in 0..height {
            let mut row_sum = 0.0f32;
            for x in 0..width {
                let val = img.get_pixel(x, y).0[0] as f32;
                row_sum += val * val;
                integral[((y + 1) * (width + 1) + x + 1) as usize] =
                    integral[(y * (width + 1) + x + 1) as usize] + row_sum;
            }
        }
        integral
    }

    fn integral_sum(integral: &[f32], x1: usize, y1: usize, x2: usize, y2: usize, width: u32) -> f32 {
        let w = (width + 1) as usize;
        let a = integral[y1 * w + x1];
        let b = integral[y1 * w + x2 + 1];
        let c = integral[(y2 + 1) * w + x1];
        let d = integral[(y2 + 1) * w + x2 + 1];
        d - b - c + a
    }

    fn compute_percentiles(img: &GrayImage, low_pct: f32, high_pct: f32) -> (u8, u8) {
        let mut hist = [0u64; 256];
        for p in img.pixels() {
            hist[p.0[0] as usize] += 1;
        }
        let total: u64 = hist.iter().sum();
        let low_target = (total as f32 * low_pct / 100.0) as u64;
        let high_target = (total as f32 * high_pct / 100.0) as u64;

        let mut cumsum = 0u64;
        let mut low_val = 0u8;
        let mut high_val = 255u8;
        let mut low_found = false;

        for (i, &count) in hist.iter().enumerate() {
            cumsum += count;
            if !low_found && cumsum >= low_target {
                low_val = i as u8;
                low_found = true;
            }
            if cumsum >= high_target {
                high_val = i as u8;
                break;
            }
        }
        (low_val, high_val)
    }
}

/// Mask operations: connected components, RLE, filtering
pub struct MaskOps;

impl MaskOps {
    /// Find connected components in a binary mask (4-connected)
    pub fn connected_components(mask: &GrayImage) -> Result<Vec<ConnectedComponent>> {
        let (width, height) = mask.dimensions();
        let mut visited = vec![false; (width * height) as usize];
        let mut components = Vec::new();
        let mut next_id = 1u32;

        for y in 0..height {
            for x in 0..width {
                let idx = (y * width + x) as usize;
                if visited[idx] || mask.get_pixel(x, y).0[0] == 0 {
                    continue;
                }

                // BFS flood fill
                let mut queue = VecDeque::new();
                queue.push_back((x, y));
                visited[idx] = true;

                let mut pixels = Vec::new();
                let mut min_x = x;
                let mut max_x = x;
                let mut min_y = y;
                let mut max_y = y;

                while let Some((cx, cy)) = queue.pop_front() {
                    pixels.push((cx, cy));
                    min_x = min_x.min(cx);
                    max_x = max_x.max(cx);
                    min_y = min_y.min(cy);
                    max_y = max_y.max(cy);

                    for (nx, ny) in [(cx+1, cy), (cx-1, cy), (cx, cy+1), (cx, cy-1)] {
                        if nx >= width || ny >= height { continue; }
                        let nidx = (ny * width + nx) as usize;
                        if !visited[nidx] && mask.get_pixel(nx, ny).0[0] > 0 {
                            visited[nidx] = true;
                            queue.push_back((nx, ny));
                        }
                    }
                }

                let area = pixels.len() as u32;
                if area == 0 { continue; }

                let centroid_x = pixels.iter().map(|(x, _)| *x as f32).sum::<f32>() / area as f32;
                let centroid_y = pixels.iter().map(|(_, y)| *y as f32).sum::<f32>() / area as f32;

                components.push(ConnectedComponent {
                    id: next_id,
                    area,
                    bbox: BoundingBox {
                        x: min_x,
                        y: min_y,
                        width: max_x - min_x + 1,
                        height: max_y - min_y + 1,
                    },
                    centroid: (centroid_x, centroid_y),
                    stability_score: 0.0, // Computed separately
                });
                next_id += 1;
            }
        }

        Ok(components)
    }

    /// Remove small components (noise)
    pub fn remove_small_components(mask: &mut GrayImage, min_area: u32) -> Result<()> {
        let components = Self::connected_components(mask)?;
        let remove_ids: std::collections::HashSet<u32> = components
            .iter()
            .filter(|c| c.area < min_area)
            .map(|c| c.id)
            .collect();

        if remove_ids.is_empty() { return Ok(()); }

        // Re-label and remove
        let (width, height) = mask.dimensions();
        let mut label_map = vec![0u32; (width * height) as usize];

        // Re-run to get label map
        let mut visited = vec![false; (width * height) as usize];
        let mut next_id = 1u32;

        for y in 0..height {
            for x in 0..width {
                let idx = (y * width + x) as usize;
                if visited[idx] || mask.get_pixel(x, y).0[0] == 0 {
                    continue;
                }
                let mut queue = VecDeque::new();
                queue.push_back((x, y));
                visited[idx] = true;

                while let Some((cx, cy)) = queue.pop_front() {
                    label_map[(cy * width + cx) as usize] = next_id;
                    for (nx, ny) in [(cx+1, cy), (cx-1, cy), (cx, cy+1), (cx, cy-1)] {
                        if nx >= width || ny >= height { continue; }
                        let nidx = (ny * width + nx) as usize;
                        if !visited[nidx] && mask.get_pixel(nx, ny).0[0] > 0 {
                            visited[nidx] = true;
                            queue.push_back((nx, ny));
                        }
                    }
                }
                next_id += 1;
            }
        }

        // Clear small components
        for y in 0..height {
            for x in 0..width {
                let idx = (y * width + x) as usize;
                if remove_ids.contains(&label_map[idx]) {
                    mask.get_pixel_mut(x, y).0[0] = 0;
                }
            }
        }
        Ok(())
    }

    /// Keep only the largest component
    pub fn keep_largest_component(mask: &mut GrayImage) -> Result<()> {
        let components = Self::connected_components(mask)?;
        if components.len() <= 1 { return Ok(()); }

        let largest = components.iter().max_by_key(|c| c.area).unwrap();
        let keep_id = largest.id;

        let (width, height) = mask.dimensions();
        let mut label_map = vec![0u32; (width * height) as usize];
        let mut visited = vec![false; (width * height) as usize];
        let mut next_id = 1u32;

        for y in 0..height {
            for x in 0..width {
                let idx = (y * width + x) as usize;
                if visited[idx] || mask.get_pixel(x, y).0[0] == 0 {
                    continue;
                }
                let mut queue = VecDeque::new();
                queue.push_back((x, y));
                visited[idx] = true;

                while let Some((cx, cy)) = queue.pop_front() {
                    label_map[(cy * width + cx) as usize] = next_id;
                    for (nx, ny) in [(cx+1, cy), (cx-1, cy), (cx, cy+1), (cx, cy-1)] {
                        if nx >= width || ny >= height { continue; }
                        let nidx = (ny * width + nx) as usize;
                        if !visited[nidx] && mask.get_pixel(nx, ny).0[0] > 0 {
                            visited[nidx] = true;
                            queue.push_back((nx, ny));
                        }
                    }
                }
                next_id += 1;
            }
        }

        for y in 0..height {
            for x in 0..width {
                let idx = (y * width + x) as usize;
                if label_map[idx] != keep_id {
                    mask.get_pixel_mut(x, y).0[0] = 0;
                }
            }
        }
        Ok(())
    }

    /// Compute stability score for a component (consistency across thresholds)
    pub fn stability_score(mask: &GrayImage, component: &ConnectedComponent) -> f32 {
        // Simplified: ratio of component area to bounding box area
        let bbox_area = component.bbox.area() as f32;
        if bbox_area == 0.0 { return 0.0; }
        (component.area as f32 / bbox_area).min(1.0)
    }

    /// Pick best mask from multiple candidates (e.g., multi-threshold SAM output)
    pub fn pick_best_mask(
        masks: &[GrayImage],
        min_coverage: f32,
        max_coverage: f32,
    ) -> Result<Option<GrayImage>> {
        let (width, height) = masks[0].dimensions();
        let total_pixels = (width * height) as f32;

        let mut best: Option<(GrayImage, f32)> = None; // (mask, score)

        for mask in masks {
            let components = Self::connected_components(mask)?;
            if components.is_empty() { continue; }

            // Find largest component
            let largest = components.iter().max_by_key(|c| c.area).unwrap();
            let coverage = largest.area as f32 / total_pixels;

            if coverage < min_coverage || coverage > max_coverage {
                continue;
            }

            let stability = Self::stability_score(mask, largest);
            let score = stability * (1.0 - (coverage - 0.5).abs() * 2.0).max(0.0);

            if best.is_none() || score > best.as_ref().unwrap().1 {
                best = Some((mask.clone(), score));
            }
        }

        Ok(best.map(|(m, _)| m))
    }

    /// Encode mask to COCO RLE (column-major)
    pub fn encode_rle(mask: &GrayImage, column_major: bool) -> Result<RleMask> {
        let (width, height) = mask.dimensions();
        let mut counts = Vec::new();
        let mut current_count = 0u32;
        let mut current_value = 0u8;

        if column_major {
            for x in 0..width {
                for y in 0..height {
                    let val = if mask.get_pixel(x, y).0[0] > 0 { 1 } else { 0 };
                    if val == current_value {
                        current_count += 1;
                    } else {
                        counts.push(current_count);
                        current_count = 1;
                        current_value = val;
                    }
                }
            }
        } else {
            for y in 0..height {
                for x in 0..width {
                    let val = if mask.get_pixel(x, y).0[0] > 0 { 1 } else { 0 };
                    if val == current_value {
                        current_count += 1;
                    } else {
                        counts.push(current_count);
                        current_count = 1;
                        current_value = val;
                    }
                }
            }
        }
        counts.push(current_count);

        // Ensure starts with zeros (background)
        if current_value == 1 {
            counts.insert(0, 0);
        }

        Ok(RleMask {
            width,
            height,
            counts,
            column_major,
        })
    }

    /// Decode COCO RLE to mask
    pub fn decode_rle(rle: &RleMask) -> Result<GrayImage> {
        let mut mask = GrayImage::new(rle.width, rle.height);
        let mut x = 0u32;
        let mut y = 0u32;
        let mut is_zero = true;

        if rle.column_major {
            for &count in &rle.counts {
                for _ in 0..count {
                    if x >= rle.width { x = 0; y += 1; }
                    if y >= rle.height { break; }
                    mask.get_pixel_mut(x, y).0[0] = if is_zero { 0 } else { 255 };
                    x += 1;
                }
                is_zero = !is_zero;
            }
        } else {
            for &count in &rle.counts {
                for _ in 0..count {
                    if x >= rle.width { x = 0; y += 1; }
                    if y >= rle.height { break; }
                    mask.get_pixel_mut(x, y).0[0] = if is_zero { 0 } else { 255 };
                    x += 1;
                }
                is_zero = !is_zero;
            }
        }
        Ok(mask)
    }
}

/// Image classification and statistics
pub struct ImageAnalyzer;

impl ImageAnalyzer {
    /// Classify image type and compute statistics
    pub fn analyze(img: &DynamicImage, config: Option<ImageStatsConfig>) -> Result<ImageClassification> {
        let cfg = config.unwrap_or_default();
        let small = if img.width().max(img.height()) > cfg.downsample_max {
            img.resize(cfg.downsample_max, cfg.downsample_max, image::imageops::FilterType::Triangle)
        } else {
            img.clone()
        };

        let gray = small.to_luma8();
        let rgb = small.to_rgb8();

        let (color_count, dominant_colors) = Self::count_colors(&rgb, cfg.color_quantization);
        let edge_density = Self::edge_density(&gray);
        let (luma_profile, is_dark) = Self::luma_profile(&gray);
        let image_type = Self::classify_type(color_count, edge_density, is_dark);

        Ok(ImageClassification {
            image_type,
            is_dark_mode: is_dark,
            dominant_colors,
            edge_density,
            color_count,
            luma_profile,
        })
    }

    fn count_colors(img: &ImageBuffer<image::Rgb, Vec<u8>>, bins: usize) -> (usize, Vec<[u8; 3]>) {
        let mut hist = std::collections::HashMap::new();
        let step = 256 / bins;
        for p in img.pixels() {
            let key = (p.0[0] / step as u8, p.0[1] / step as u8, p.0[2] / step as u8);
            *hist.entry(key).or_insert(0) += 1;
        }
        let mut colors: Vec<_> = hist.into_iter().collect();
        colors.sort_by(|a, b| b.1.cmp(&a.1));
        let dominant: Vec<[u8; 3]> = colors.iter().take(5).map(|((r, g, b), _)| {
            [(r * step + step/2) as u8, (g * step + step/2) as u8, (b * step + step/2) as u8]
        }).collect();
        (colors.len(), dominant)
    }

    fn edge_density(img: &GrayImage) -> f32 {
        let (w, h) = img.dimensions();
        if w < 3 || h < 3 { return 0.0; }
        let mut edges = 0u32;
        for y in 1..h-1 {
            for x in 1..w-1 {
                let c = img.get_pixel(x, y).0[0] as i16;
                let gx = img.get_pixel(x+1, y).0[0] as i16 - img.get_pixel(x-1, y).0[0] as i16;
                let gy = img.get_pixel(x, y+1).0[0] as i16 - img.get_pixel(x, y-1).0[0] as i16;
                let mag = ((gx*gx + gy*gy) as f32).sqrt();
                if mag > 30.0 { edges += 1; }
            }
        }
        edges as f32 / ((w * h) as f32)
    }

    fn luma_profile(img: &GrayImage) -> (LumaProfile, bool) {
        let (w, h) = img.dimensions();
        let mut histogram = vec![0u32; 256];
        let mut sum = 0u64;
        let mut sum_sq = 0u64;

        for p in img.pixels() {
            let v = p.0[0] as u64;
            histogram[v as usize] += 1;
            sum += v;
            sum_sq += v * v;
        }

        let n = (w * h) as u64;
        let mean = sum as f32 / n as f32;
        let variance = (sum_sq as f32 / n as f32) - (mean * mean);
        let std_dev = variance.max(0.0).sqrt();

        // Find horizontal text bands (high horizontal gradient)
        let mut text_bands = Vec::new();
        let mut in_band = false;
        let mut band_start = 0u32;

        for y in 0..h {
            let mut row_edges = 0u32;
            for x in 1..w-1 {
                let gx = img.get_pixel(x+1, y).0[0] as i16 - img.get_pixel(x-1, y).0[0] as i16;
                if gx.abs() > 20 { row_edges += 1; }
            }
            let edge_density = row_edges as f32 / w as f32;
            if edge_density > 0.15 && !in_band {
                in_band = true;
                band_start = y;
            } else if edge_density <= 0.15 && in_band {
                in_band = false;
                if y - band_start > 8 { // At least 8px tall
                    text_bands.push((band_start, y - band_start));
                }
            }
        }
        if in_band && h - band_start > 8 {
            text_bands.push((band_start, h - band_start));
        }

        let is_dark = mean < 100.0;
        let profile = LumaProfile {
            mean,
            std_dev,
            histogram,
            text_bands,
        };
        (profile, is_dark)
    }

    fn classify_type(color_count: usize, edge_density: f32, is_dark: bool) -> ImageType {
        if color_count < 500 && edge_density < 0.02 {
            ImageType::Diagram
        } else if color_count < 1000 && is_dark {
            ImageType::Ui
        } else if color_count > 5000 && edge_density > 0.05 {
            ImageType::Photo
        } else if edge_density > 0.03 && color_count < 3000 {
            ImageType::Document
        } else {
            ImageType::Unknown
        }
    }
}

/// WASM bindings
#[cfg(all(target_arch = "wasm32", not(target_os = "wasi")))]
mod wasm {
    use super::*;
    use wasm_bindgen::prelude::*;
    use js_sys::Uint8Array;
    use web_sys::ImageData;

    #[wasm_bindgen]
    pub struct WasmImageProcessor;

    #[wasm_bindgen]
    impl WasmImageProcessor {
        #[wasm_bindgen(constructor)]
        pub fn new() -> Self {
            console_error_panic_hook::set_once();
            Self
        }

        #[wasm_bindgen]
        pub fn preprocess_for_ocr(&self, image_data: &ImageData, window_size: usize, k: f32) -> Result<ImageData, JsValue> {
            let img = DynamicImage::ImageRgba8(
                ImageBuffer::from_raw(image_data.width(), image_data.height(), image_data.data().to_vec())
                    .ok_or("Invalid ImageData")?
            );
            let config = SauvolaConfig { window_size, k, r: 128.0 };
            let result = ImageProcessor::preprocess_for_ocr(&img, Some(config))
                .map_err(|e| JsValue::from_str(&e.to_string()))?;

            let mut out_data = vec![0u8; result.len() * 4];
            for (i, p) in result.pixels().enumerate() {
                let v = p.0[0];
                out_data[i*4] = v;
                out_data[i*4+1] = v;
                out_data[i*4+2] = v;
                out_data[i*4+3] = 255;
            }
            Ok(ImageData::new_with_u8_clamped_array_and_sh(Clamped(&mut out_data), result.width(), result.height())?)
        }

        #[wasm_bindgen]
        pub fn connected_components(&self, image_data: &ImageData, min_area: u32) -> Result<JsValue, JsValue> {
            let img = DynamicImage::ImageLuma8(
                ImageBuffer::from_raw(image_data.width(), image_data.height(),
                    image_data.data().chunks(4).map(|c| c[0]).collect())
                    .ok_or("Invalid ImageData")?
            );
            let components = MaskOps::connected_components(&img.to_luma8())
                .map_err(|e| JsValue::from_str(&e.to_string()))?;
            let filtered: Vec<_> = components.into_iter().filter(|c| c.area >= min_area).collect();
            Ok(serde_wasm_bindgen::to_value(&filtered)?)
        }

        #[wasm_bindgen]
        pub fn encode_rle(&self, image_data: &ImageData, column_major: bool) -> Result<JsValue, JsValue> {
            let img = DynamicImage::ImageLuma8(
                ImageBuffer::from_raw(image_data.width(), image_data.height(),
                    image_data.data().chunks(4).map(|c| c[0]).collect())
                    .ok_or("Invalid ImageData")?
            );
            let rle = MaskOps::encode_rle(&img.to_luma8(), column_major)
                .map_err(|e| JsValue::from_str(&e.to_string()))?;
            Ok(serde_wasm_bindgen::to_value(&rle)?)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_sauvola_threshold() {
        let img = GrayImage::from_fn(100, 100, |x, y| {
            Luma([if (x + y) % 20 < 10 { 50 } else { 200 }])
        });
        let config = SauvolaConfig { window_size: 15, k: 0.35, r: 128.0 };
        let result = ImageProcessor::sauvola_threshold(&img, config).unwrap();
        assert_eq!(result.dimensions(), (100, 100));
    }

    #[test]
    fn test_connected_components() {
        let mut img = GrayImage::new(50, 50);
        // Draw two separate squares
        for y in 10..20 { for x in 10..20 { img.get_pixel_mut(x, y).0[0] = 255; } }
        for y in 30..40 { for x in 30..40 { img.get_pixel_mut(x, y).0[0] = 255; } }

        let components = MaskOps::connected_components(&img).unwrap();
        assert_eq!(components.len(), 2);
    }

    #[test]
    fn test_rle_roundtrip() {
        let mut img = GrayImage::new(10, 10);
        for y in 2..8 { for x in 2..8 { img.get_pixel_mut(x, y).0[0] = 255; } }

        let rle = MaskOps::encode_rle(&img, false).unwrap();
        let decoded = MaskOps::decode_rle(&rle).unwrap();

        for y in 0..10 { for x in 0..10 {
            assert_eq!(img.get_pixel(x, y).0[0], decoded.get_pixel(x, y).0[0]);
        }}
    }

    #[test]
    fn test_image_classification() {
        // Photo-like: many colors, high edges
        let photo = DynamicImage::ImageRgb8(ImageBuffer::from_fn(100, 100, |x, y| {
            image::Rgb([(x*2) as u8, (y*2) as u8, 128])
        }));
        let result = ImageAnalyzer::analyze(&photo, None).unwrap();
        assert_eq!(result.image_type, ImageType::Photo);

        // UI-like: few colors, dark
        let ui = DynamicImage::ImageRgb8(ImageBuffer::from_fn(100, 100, |x, y| {
            image::Rgb([if x%20<10 { 50 } else { 30 }, 30, 30])
        }));
        let result = ImageAnalyzer::analyze(&ui, None).unwrap();
        assert_eq!(result.image_type, ImageType::Ui);
    }
}