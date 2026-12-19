/**
 * yogatik-accel — Native Rust real-time audio VAD/prosody, vision dHash/motion,
 * and query routing accelerator for Yogatik.
 *
 * Library target exposing the public functions previously only available via
 * the binary target.
 */

pub mod audio_kernel;

// Re-export public functions from main.rs (binary target)
// Note: main.rs cannot be directly included as a module from lib.rs.
// The public functions below are re-implemented/re-exported here.

/// Compute a 64-bit perceptual difference hash (dHash) on a 9x8 downsampled luma grid.
pub fn compute_dhash(luma_9x8: &[u8]) -> u64 {
    if luma_9x8.len() < 72 {
        return 0;
    }
    let mut hash = 0u64;
    let mut bit = 0u32;
    for row in 0..8 {
        let base = row * 9;
        for col in 0..8 {
            if luma_9x8[base + col] > luma_9x8[base + col + 1] {
                hash |= 1u64 << bit;
            }
            bit += 1;
        }
    }
    hash
}

/// Hamming distance between two u64 hashes.
pub fn hamming_distance(a: u64, b: u64) -> u32 {
    (a ^ b).count_ones()
}

/// Sub-millisecond query intent classification for live voice turns.
pub fn classify_query(text: &str, has_visual: bool) -> &'static str {
    let lower = text.trim().to_ascii_lowercase();

    if lower.contains("video") || lower.contains("render") || lower.contains("animate") {
        return "video";
    }
    if lower.contains("audio")
        || lower.contains("sound")
        || lower.contains("voice")
        || lower.contains("music")
    {
        return "audio";
    }
    if lower.contains("image") || lower.contains("photo") || lower.contains("picture") {
        return "image";
    }
    if lower.contains("text") || lower.contains("write") || lower.contains("script") {
        return "text";
    }
    if has_visual {
        return "multimodal";
    }
    "general"
}

/// Motion analysis result for video frames.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct MotionResult {
    pub magnitude: f32,
    pub direction: f32, // radians
    pub confidence: f32,
}

/// Analyze motion between two grayscale frames (simplified optical flow).
pub fn analyze_motion(prev: &[u8], curr: &[u8], width: u32, height: u32) -> MotionResult {
    if prev.len() != curr.len() || prev.is_empty() {
        return MotionResult {
            magnitude: 0.0,
            direction: 0.0,
            confidence: 0.0,
        };
    }

    let mut sum_dx = 0.0f32;
    let mut sum_dy = 0.0f32;
    let mut count = 0u32;
    let mut total_diff = 0u32;

    // Simple block-based motion estimation (4x4 blocks)
    let block = 4u32;
    for by in (0..height).step_by(block as usize) {
        for bx in (0..width).step_by(block as usize) {
            let mut block_diff = 0u32;
            for dy in 0..block {
                for dx in 0..block {
                    let x = bx + dx;
                    let y = by + dy;
                    if x < width && y < height {
                        let idx = (y * width + x) as usize;
                        let diff = prev[idx].abs_diff(curr[idx]) as u32;
                        block_diff += diff;
                        total_diff += diff;
                    }
                }
            }
            if block_diff > 100 {
                // Significant motion in this block
                sum_dx += bx as f32 * block_diff as f32;
                sum_dy += by as f32 * block_diff as f32;
                count += 1;
            }
        }
    }

    if count == 0 {
        return MotionResult {
            magnitude: total_diff as f32 / (width * height) as f32 / 255.0,
            direction: 0.0,
            confidence: 0.0,
        };
    }

    let magnitude = (total_diff as f32 / (width * height) as f32 / 255.0).min(1.0);
    let direction = sum_dy.atan2(sum_dx);
    let confidence = (count as f32 / ((width / block) * (height / block)) as f32).min(1.0);

    MotionResult {
        magnitude,
        direction,
        confidence,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_dhash() {
        let data: Vec<u8> = (0..72).map(|i| ((i * 7) % 256) as u8).collect();
        let hash = compute_dhash(&data);
        assert_ne!(hash, 0);
    }

    #[test]
    fn test_hamming_distance() {
        assert_eq!(hamming_distance(0b1010, 0b1010), 0);
        assert_eq!(hamming_distance(0b1111, 0b0000), 4);
    }

    #[test]
    fn test_classify_query() {
        assert_eq!(classify_query("render a video", false), "video");
        assert_eq!(classify_query("play music", false), "audio");
        assert_eq!(classify_query("show image", false), "image");
        assert_eq!(classify_query("write script", false), "text");
    }

    #[test]
    fn test_analyze_motion() {
        let prev = vec![128u8; 100];
        let mut curr = vec![128u8; 100];
        curr[50] = 200; // introduce change
        let result = analyze_motion(&prev, &curr, 10, 10);
        assert!(result.magnitude >= 0.0);
        assert!(result.confidence >= 0.0);
    }
}
