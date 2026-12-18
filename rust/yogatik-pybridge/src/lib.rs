/**
 * yogatik-pybridge — PyO3 bridge for calling Rust video pipeline from Python.
 *
 * Exposes:
 *   • detect_ffmpeg() -> bool
 *   • detect_hardware_accel() -> JSON string of available encoders
 *   • render_pipeline_job(job_json) -> JSON result string
 *   • transcode_video(input, output, preset, crf, hw_accel) -> bool
 *   • trim_video(input, output, start_sec, end_sec) -> bool
 *   • batch_process(input_dir, output_dir, preset) -> JSON results
 *   • probe_video(path) -> JSON info
 *   • benchmark_encode(input, preset) -> JSON stats
 *   • blend_frames(src_json, dst_json, alpha) -> base64 RGBA frame
 *   • compose_frames(canvas_w, canvas_h, layers_json) -> base64 RGBA frame
 *   • ken_burns(frame_json, params_json, t) -> base64 RGBA frame
 */

use pyo3::prelude::*;
use pyo3::types::PyBytes;
use serde_json::{json, Value};
use std::fs;
use std::path::PathBuf;
use yogatik_video_codec::{CodecPreset, HardwareAccelDetector, HwAccelConfig, VideoCodec};
use yogatik_video_core::{
    blend_frames, compose_frames_offset, crossfade, ken_burns_apply, resize_nearest,
    wipe, EncodeSettings, KenBurnsParams, PixelFormat, Preset, VideoFrame,
};
use yogatik_video_pipeline::{PipelineEngine, PipelineJob, PipelineStage};

#[pyfunction]
fn detect_ffmpeg() -> bool {
    std::process::Command::new("ffmpeg")
        .arg("-version")
        .output()
        .map(|o| o.status.success())
        .unwrap_or(false)
}

#[pyfunction]
fn detect_ffprobe() -> bool {
    std::process::Command::new("ffprobe")
        .arg("-version")
        .output()
        .map(|o| o.status.success())
        .unwrap_or(false)
}

#[pyfunction]
fn detect_hardware_accel() -> String {
    let detector = HardwareAccelDetector::new().detect();
    let encoders: Vec<Value> = detector
        .all_encoders()
        .iter()
        .map(|e| {
            json!({
                "encoder_type": e.encoder_type.name(),
                "codec": e.codec.name(),
                "encoder_name": e.encoder_name,
                "priority": e.encoder_type.priority(),
                "supports_lossless": e.supports_lossless,
                "supports_cbr": e.supports_cbr,
                "supports_vbr": e.supports_vbr,
                "max_width": e.max_width,
                "max_height": e.max_height,
            })
        })
        .collect();

    json!({
        "has_hardware_accel": detector.has_hardware_accel(),
        "encoders": encoders,
    })
    .to_string()
}

#[pyfunction]
fn render_pipeline_job(job_json: &str) -> PyResult<String> {
    let job_value: Value = serde_json::from_str(job_json)
        .map_err(|e| pyo3::exceptions::PyValueError::new_err(format!("invalid JSON: {}", e)))?;

    let id = job_value["id"].as_str().unwrap_or("rust_job").to_string();
    let input_path = PathBuf::from(
        job_value["input_path"].as_str().unwrap_or("input.mp4"),
    );
    let output_path = PathBuf::from(
        job_value["output_path"].as_str().unwrap_or("output.mp4"),
    );

    // Parse settings
    let preset_name = job_value["settings"]["preset"].as_str().unwrap_or("balanced");
    let preset = match preset_name {
        "ultrafast" => Preset::UltraFast,
        "fast" => Preset::Fast,
        "balanced" => Preset::Balanced,
        "high" => Preset::High,
        "cinematic" => Preset::Cinematic,
        _ => Preset::Balanced,
    };

    let crf = job_value["settings"]["crf"].as_i64().map(|v| v as i32);
    let bitrate_kbps = job_value["settings"]["bitrate_kbps"].as_i64().map(|v| v as i32);
    let gop_size = job_value["settings"]["gop_size"].as_i64().unwrap_or(250) as i32;
    let keyint_min = job_value["settings"]["keyint_min"].as_i64().unwrap_or(25) as i32;
    let threads = job_value["settings"]["threads"].as_i64().unwrap_or(num_cpus::get()) as usize;
    let hardware_accel = job_value["settings"]["hardware_accel"].as_bool().unwrap_or(false);

    let settings = EncodeSettings {
        preset,
        crf,
        bitrate_kbps,
        gop_size,
        keyint_min,
        threads,
        hardware_accel,
    };

    // Parse stages
    let mut stages = Vec::new();
    if let Some(stages_arr) = job_value["stages"].as_array() {
        for stage_val in stages_arr {
            let stage_type = stage_val["type"].as_str().unwrap_or("");
            match stage_type {
                "decode" => stages.push(PipelineStage::Decode),
                "scale" => {
                    let w = stage_val["width"].as_u64().unwrap_or(1920) as u32;
                    let h = stage_val["height"].as_u64().unwrap_or(1080) as u32;
                    stages.push(PipelineStage::Scale { width: w, height: h });
                }
                _ => {}
            }
        }
    }

    if stages.is_empty() {
        stages.push(PipelineStage::Decode);
        stages.push(PipelineStage::Encode);
    }

    let job = PipelineJob {
        id,
        input_path,
        output_path,
        stages,
        settings,
        hw_accel: None,
    };

    let engine = PipelineEngine::new();
    match engine.execute_job(&job) {
        Ok(result) => Ok(serde_json::to_string(&result).unwrap_or_default()),
        Err(e) => Err(pyo3::exceptions::PyRuntimeError::new_err(format!(
            "pipeline error: {}",
            e
        ))),
    }
}

#[pyfunction]
fn transcode_video(
    input: &str,
    output: &str,
    preset: &str,
    crf: Option<i32>,
    hw_accel: &str,
) -> PyResult<bool> {
    let preset_enum = match preset {
        "ultrafast" => Preset::UltraFast,
        "fast" => Preset::Fast,
        "balanced" => Preset::Balanced,
        "high" => Preset::High,
        "cinematic" => Preset::Cinematic,
        _ => Preset::Balanced,
    };

    let mut settings = EncodeSettings {
        preset: preset_enum,
        crf,
        ..Default::default()
    };

    // Build FFmpeg command
    let mut cmd = std::process::Command::new("ffmpeg");
    cmd.arg("-i").arg(input);

    if hw_accel != "none" && hw_accel != "cpu" {
        cmd.arg("-hwaccel").arg(hw_accel);
    }

    cmd.args(settings.ffmpeg_args());
    cmd.arg("-y").arg(output);

    let status = cmd.status().map_err(|e| {
        pyo3::exceptions::PyRuntimeError::new_err(format!("ffmpeg failed: {}", e))
    })?;

    Ok(status.success())
}

#[pyfunction]
fn trim_video(input: &str, output: &str, start_sec: f64, end_sec: f64) -> PyResult<bool> {
    let duration = end_sec - start_sec;
    let status = std::process::Command::new("ffmpeg")
        .arg("-ss")
        .arg(start_sec.to_string())
        .arg("-i")
        .arg(input)
        .arg("-t")
        .arg(duration.to_string())
        .arg("-c")
        .arg("copy")
        .arg("-y")
        .arg(output)
        .status()
        .map_err(|e| {
            pyo3::exceptions::PyRuntimeError::new_err(format!("ffmpeg failed: {}", e))
        })?;

    Ok(status.success())
}

#[pyfunction]
fn batch_process(input_dir: &str, output_dir: &str, preset: &str) -> PyResult<String> {
    let preset_enum = match preset {
        "ultrafast" => Preset::UltraFast,
        "fast" => Preset::Fast,
        "balanced" => Preset::Balanced,
        "high" => Preset::High,
        "cinematic" => Preset::Cinematic,
        _ => Preset::Balanced,
    };

    let settings = EncodeSettings {
        preset: preset_enum,
        ..Default::default()
    };

    let engine = PipelineEngine::new();
    match engine.batch_process(
        PathBuf::from(input_dir).as_path(),
        PathBuf::from(output_dir).as_path(),
        &settings,
    ) {
        Ok(results) => {
            let json_results: Vec<Value> = results
                .iter()
                .map(|r| {
                    json!({
                        "job_id": r.job_id,
                        "success": r.success,
                        "output_path": r.output_path.as_ref().map(|p| p.to_string_lossy().to_string()),
                        "elapsed_ms": r.elapsed_ms,
                        "frames_processed": r.frames_processed,
                        "error_message": r.error_message,
                    })
                })
                .collect();
            Ok(serde_json::to_string(&json_results).unwrap_or_default())
        }
        Err(e) => Err(pyo3::exceptions::PyRuntimeError::new_err(format!(
            "batch error: {}",
            e
        ))),
    }
}

#[pyfunction]
fn probe_video(path: &str) -> PyResult<String> {
    let engine = PipelineEngine::new();
    match engine.probe(PathBuf::from(path).as_path()) {
        Ok(info) => Ok(serde_json::to_string(&info).unwrap_or_default()),
        Err(e) => Err(pyo3::exceptions::PyRuntimeError::new_err(format!(
            "probe error: {}",
            e
        ))),
    }
}

#[pyfunction]
fn benchmark_encode(input: &str, preset: &str) -> PyResult<String> {
    let start = std::time::Instant::now();
    let output = format!("{}.bench.mp4", input);

    let preset_enum = match preset {
        "ultrafast" => Preset::UltraFast,
        "fast" => Preset::Fast,
        "balanced" => Preset::Balanced,
        "high" => Preset::High,
        "cinematic" => Preset::Cinematic,
        _ => Preset::Balanced,
    };

    let settings = EncodeSettings { preset: preset_enum, ..Default::default() };

    let mut cmd = std::process::Command::new("ffmpeg");
    cmd.arg("-i").arg(input);
    cmd.args(settings.ffmpeg_args());
    cmd.arg("-y").arg(&output);

    let status = cmd.status().map_err(|e| {
        pyo3::exceptions::PyRuntimeError::new_err(format!("ffmpeg failed: {}", e))
    })?;

    let elapsed_ms = start.elapsed().as_millis() as u64;

    // Get output file size
    let file_size = fs::metadata(&output)
        .map(|m| m.len())
        .unwrap_or(0);

    // Clean up
    let _ = fs::remove_file(&output);

    Ok(json!({
        "success": status.success(),
        "preset": preset,
        "elapsed_ms": elapsed_ms,
        "output_size_bytes": file_size,
        "encode_speed_realtime": if elapsed_ms > 0 { 1000.0 / elapsed_ms as f64 } else { 0.0 },
    })
    .to_string())
}

#[pyfunction]
fn blend_frames_py(
    src_json: &str,
    dst_json: &str,
    alpha: f32,
) -> PyResult<String> {
    // Parse frames from JSON (expects {width, height, data: [R,G,B,A,...]})
    let src_val: Value = serde_json::from_str(src_json)
        .map_err(|e| pyo3::exceptions::PyValueError::new_err(format!("invalid src JSON: {}", e)))?;
    let dst_val: Value = serde_json::from_str(dst_json)
        .map_err(|e| pyo3::exceptions::PyValueError::new_err(format!("invalid dst JSON: {}", e)))?;

    let src_w = src_val["width"].as_u64().unwrap_or(0) as u32;
    let src_h = src_val["height"].as_u64().unwrap_or(0) as u32;
    let src_data = src_val["data"]
        .as_array()
        .ok_or_else(|| pyo3::exceptions::PyValueError::new_err("missing src data"))?;

    let mut src_frame = VideoFrame::new(src_w, src_h, PixelFormat::RGBA8, 0)?;
    let src_plane = src_frame.rgba_plane_mut();
    for (i, v) in src_data.iter().enumerate() {
        if i < src_plane.len() {
            src_plane[i] = v.as_u64().unwrap_or(0) as u8;
        }
    }

    let dst_w = dst_val["width"].as_u64().unwrap_or(0) as u32;
    let dst_h = dst_val["height"].as_u64().unwrap_or(0) as u32;
    let dst_data = dst_val["data"]
        .as_array()
        .ok_or_else(|| pyo3::exceptions::PyValueError::new_err("missing dst data"))?;

    let mut dst_frame = VideoFrame::new(dst_w, dst_h, PixelFormat::RGBA8, 0)?;
    let dst_plane = dst_frame.rgba_plane_mut();
    for (i, v) in dst_data.iter().enumerate() {
        if i < dst_plane.len() {
            dst_plane[i] = v.as_u64().unwrap_or(0) as u8;
        }
    }

    let result = blend_frames(&src_frame, &dst_frame, alpha)?;
    let plane = result.rgba_plane();

    // Return base64-encoded RGBA
    let mut bytes = Vec::new();
    bytes.extend_from_slice(&result.width.to_le_bytes());
    bytes.extend_from_slice(&result.height.to_le_bytes());
    bytes.extend_from_slice(plane);

    Ok(base64_encode(&bytes))
}

#[pyfunction]
fn compose_frames_py(
    canvas_width: u32,
    canvas_height: u32,
    layers_json: &str,
) -> PyResult<String> {
    let layers_val: Value =
        serde_json::from_str(layers_json).map_err(|e| {
            pyo3::exceptions::PyValueError::new_err(format!("invalid layers JSON: {}", e))
        })?;

    let mut layers = Vec::new();
    if let Some(arr) = layers_val.as_array() {
        for layer_val in arr {
            let w = layer_val["width"].as_u64().unwrap_or(0) as u32;
            let h = layer_val["height"].as_u64().unwrap_or(0) as u32;
            let data = layer_val["data"]
                .as_array()
                .ok_or_else(|| pyo3::exceptions::PyValueError::new_err("missing layer data"))?;

            let mut frame = VideoFrame::new(w, h, PixelFormat::RGBA8, 0)?;
            let plane = frame.rgba_plane_mut();
            for (i, v) in data.iter().enumerate() {
                if i < plane.len() {
                    plane[i] = v.as_u64().unwrap_or(0) as u8;
                }
            }

            let x = layer_val["x_offset"].as_i64().unwrap_or(0) as u32;
            let y = layer_val["y_offset"].as_i64().unwrap_or(0) as u32;

            layers.push((x, y, frame));
        }
    }

    let ref_frame = layers.first().map(|(_, _, f)| f).ok_or_else(|| {
        pyo3::exceptions::PyValueError::new_err("no layers provided")
    })?;

    let layer_refs: Vec<(&VideoFrame,)> = layers.iter().map(|(_, _, f)| (f,)).collect();
    // compose_frames_offset expects &[(u32, u32, &VideoFrame)]
    let offsets_and_frames: Vec<(u32, u32, &VideoFrame)> =
        layers.iter().map(|(x, y, f)| (*x, *y, f)).collect();

    let result =
        compose_frames_offset(canvas_width, canvas_height, &offsets_and_frames).map_err(|e| {
            pyo3::exceptions::PyRuntimeError::new_err(format!("compose error: {}", e))
        })?;

    let plane = result.rgba_plane();
    let mut bytes = Vec::new();
    bytes.extend_from_slice(&result.width.to_le_bytes());
    bytes.extend_from_slice(&result.height.to_le_bytes());
    bytes.extend_from_slice(plane);

    Ok(base64_encode(&bytes))
}

#[pyfunction]
fn ken_burns_py(frame_json: &str, params_json: &str, t: f64) -> PyResult<String> {
    let frame_val: Value =
        serde_json::from_str(frame_json).map_err(|e| {
            pyo3::exceptions::PyValueError::new_err(format!("invalid frame JSON: {}", e))
        })?;

    let params_val: Value =
        serde_json::from_str(params_json).map_err(|e| {
            pyo3::exceptions::PyValueError::new_err(format!("invalid params JSON: {}", e))
        })?;

    let w = frame_val["width"].as_u64().unwrap_or(0) as u32;
    let h = frame_val["height"].as_u64().unwrap_or(0) as u32;
    let data = frame_val["data"]
        .as_array()
        .ok_or_else(|| pyo3::exceptions::PyValueError::new_err("missing frame data"))?;

    let mut frame = VideoFrame::new(w, h, PixelFormat::RGBA8, 0)?;
    let plane = frame.rgba_plane_mut();
    for (i, v) in data.iter().enumerate() {
        if i < plane.len() {
            plane[i] = v.as_u64().unwrap_or(0) as u8;
        }
    }

    let kb_params = KenBurnsParams {
        start_scale: params_val["start_scale"].as_f64().unwrap_or(1.0),
        end_scale: params_val["end_scale"].as_f64().unwrap_or(1.1),
        start_x: params_val["start_x"].as_f64().unwrap_or(0.5),
        end_x: params_val["end_x"].as_f64().unwrap_or(0.5),
        start_y: params_val["start_y"].as_f64().unwrap_or(0.5),
        end_y: params_val["end_y"].as_f64().unwrap_or(0.5),
    };

    let result =
        ken_burns_apply(&frame, &kb_params, t).map_err(|e| {
            pyo3::exceptions::PyRuntimeError::new_err(format!("ken burns error: {}", e))
        })?;

    let out_plane = result.rgba_plane();
    let mut bytes = Vec::new();
    bytes.extend_from_slice(&result.width.to_le_bytes());
    bytes.extend_from_slice(&result.height.to_le_bytes());
    bytes.extend_from_slice(out_plane);

    Ok(base64_encode(&bytes))
}

// ============================================================================
// Module registration
// ============================================================================

#[pymodule]
fn yogatik_pybridge(_py: Python<'_>, m: &PyModule) -> PyResult<()> {
    m.add_function(pyo3::wrap_pyfunction!(detect_ffmpeg, m)?)?;
    m.add_function(pyo3::wrap_pyfunction!(detect_ffprobe, m)?)?;
    m.add_function(pyo3::wrap_pyfunction!(detect_hardware_accel, m)?)?;
    m.add_function(pyo3::wrap_pyfunction!(render_pipeline_job, m)?)?;
    m.add_function(pyo3::wrap_pyfunction!(transcode_video, m)?)?;
    m.add_function(pyo3::wrap_pyfunction!(trim_video, m)?)?;
    m.add_function(pyo3::wrap_pyfunction!(batch_process, m)?)?;
    m.add_function(pyo3::wrap_pyfunction!(probe_video, m)?)?;
    m.add_function(pyo3::wrap_pyfunction!(benchmark_encode, m)?)?;
    m.add_function(pyo3::wrap_pyfunction!(blend_frames_py, m)?)?;
    m.add_function(pyo3::wrap_pyfunction!(compose_frames_py, m)?)?;
    m.add_function(pyo3::wrap_pyfunction!(ken_burns_py, m)?)?;
    Ok(())
}

// ============================================================================
// Helpers
// ============================================================================

fn base64_encode(input: &[u8]) -> String {
    use std::fmt::Write;
    const CHARS: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut result = String::new();
    for chunk in input.chunks(3) {
        let b0 = chunk[0] as u32;
        let b1 = if chunk.len() > 1 { chunk[1] as u32 } else { 0 };
        let b2 = if chunk.len() > 2 { chunk[2] as u32 } else { 0 };
        let triple = (b0 << 16) | (b1 << 8) | b2;

        result.push(CHARS[((triple >> 18) & 63) as usize] as char);
        result.push(CHARS[((triple >> 12) & 63) as usize] as char);
        if chunk.len() > 1 {
            result.push(CHARS[((triple >> 6) & 63) as usize] as char);
        } else {
            result.push('=');
        }
        if chunk.len() > 2 {
            result.push(CHARS[(triple & 63) as usize] as char);
        } else {
            result.push('=');
        }
    }
    result
}
