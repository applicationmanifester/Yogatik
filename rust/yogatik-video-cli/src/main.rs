/**
 * yogatik-video-cli — High-performance Rust video processing CLI.
 *
 * Subcommands:
 *   detect-ffmpeg        Check if FFmpeg is available
 *   detect-accel         Detect hardware acceleration encoders
 *   transcode            Transcode a video file
 *   trim                 Trim a video clip (stream copy)
 *   render               Render a pipeline job from JSON
 *   batch                Batch process a directory of videos
 *   probe                Probe video file info
 *   benchmark            Benchmark encoding speed
 *   blend                Blend two frames (JSON input/output)
 *   compose              Compose frames onto canvas (JSON input/output)
 *   ken-burns            Apply Ken Burns effect (JSON input/output)
 */

use clap::{Parser, Subcommand};
use serde_json::json;
use std::fs;
use std::path::PathBuf;
use tracing::info;
use yogatik_video_codec::{HardwareAccelDetector, VideoCodec};
use yogatik_video_core::{EncodeSettings, KenBurnsParams, PixelFormat, Preset, VideoFrame};
use yogatik_video_pipeline::{PipelineEngine, PipelineJob, PipelineStage};

#[derive(Parser)]
#[command(name = "yogatik-video")]
#[command(about = "Yogatik high-performance Rust video processing CLI")]
#[command(long_about = None)]
struct Cli {
    #[command(subcommand)]
    command: Commands,
}

#[derive(Subcommand)]
enum Commands {
    /// Check if FFmpeg is installed and available
    DetectFfmpeg,
    /// Detect available hardware acceleration encoders
    DetectAccel,
    /// Transcode a video file with specified settings
    Transcode {
        /// Input video file
        #[arg(short, long)]
        input: PathBuf,
        /// Output video file
        #[arg(short, long)]
        output: PathBuf,
        /// Encoding preset (ultrafast, fast, balanced, high, cinematic)
        #[arg(short, long, default_value = "balanced")]
        preset: String,
        /// Constant Rate Factor (0-51, lower = better quality)
        #[arg(short, long)]
        crf: Option<i32>,
        /// Hardware acceleration (none, cuda, qsv, dxva2, d3d11, vaapi, amf)
        #[arg(long, default_value = "none")]
        hw_accel: String,
    },
    /// Trim a video clip using stream copy (no re-encode)
    Trim {
        /// Input video file
        #[arg(short, long)]
        input: PathBuf,
        /// Output video file
        #[arg(short, long)]
        output: PathBuf,
        /// Start time in seconds
        #[arg(long)]
        start: f64,
        /// End time in seconds
        #[arg(long)]
        end: f64,
    },
    /// Render a pipeline job from JSON definition
    Render {
        /// Pipeline job JSON file or inline JSON
        #[arg(short, long)]
        job: String,
    },
    /// Batch process all videos in a directory
    Batch {
        /// Input directory
        #[arg(short, long)]
        input: PathBuf,
        /// Output directory
        #[arg(short, long)]
        output: PathBuf,
        /// Encoding preset
        #[arg(short, long, default_value = "fast")]
        preset: String,
    },
    /// Probe video file for metadata
    Probe {
        /// Video file path
        #[arg(short, long)]
        input: PathBuf,
    },
    /// Benchmark encoding speed for a preset
    Benchmark {
        /// Input video file
        #[arg(short, long)]
        input: PathBuf,
        /// Encoding preset
        #[arg(short, long, default_value = "balanced")]
        preset: String,
    },
    /// Blend two frames from JSON files
    Blend {
        /// Source frame JSON file
        #[arg(short, long)]
        src: PathBuf,
        /// Destination frame JSON file
        #[arg(short, long)]
        dst: PathBuf,
        /// Output frame JSON file
        #[arg(short, long)]
        output: PathBuf,
        /// Blend alpha (0.0-1.0)
        #[arg(short, long, default_value = "0.5")]
        alpha: f32,
    },
    /// Compose frames onto a canvas from JSON definition
    Compose {
        /// Canvas width
        #[arg(long)]
        width: u32,
        /// Canvas height
        #[arg(long)]
        height: u32,
        /// Layers JSON file
        #[arg(short, long)]
        layers: PathBuf,
        /// Output frame JSON file
        #[arg(short, long)]
        output: PathBuf,
    },
    /// Apply Ken Burns effect to a frame
    KenBurns {
        /// Input frame JSON file
        #[arg(short, long)]
        input: PathBuf,
        /// Output frame JSON file
        #[arg(short, long)]
        output: PathBuf,
        /// Ken Burns params JSON file
        #[arg(short, long)]
        params: PathBuf,
        /// Progress t (0.0-1.0)
        #[arg(short, long)]
        t: f64,
    },
}

fn main() {
    tracing_subscriber::fmt::init();

    let cli = Cli::parse();

    match cli.command {
        Commands::DetectFfmpeg => {
            let available = std::process::Command::new("ffmpeg")
                .arg("-version")
                .output()
                .map(|o| o.status.success())
                .unwrap_or(false);
            println!("FFmpeg available: {}", available);
            if !available {
                std::process::exit(1);
            }
        }
        Commands::DetectAccel => {
            let detector = HardwareAccelDetector::new().detect();
            println!("Hardware acceleration available: {}", detector.has_hardware_accel());
            println!("\nAvailable encoders:");
            for enc in detector.all_encoders() {
                println!(
                    "  {} - {} ({}) - priority {}",
                    enc.encoder_type.name(),
                    enc.encoder_name,
                    enc.codec.name(),
                    enc.encoder_type.priority()
                );
            }
            let best = detector.best_encoder(VideoCodec::H264);
            match best {
                Some(e) => println!("\nBest H264 encoder: {} ({})", e.encoder_name, e.encoder_type.name()),
                None => println!("\nNo H264 encoder found"),
            }
        }
        Commands::Transcode { input, output, preset, crf, hw_accel } => {
            info!("Transcoding {:?} -> {:?}", input, output);

            let preset_enum = match preset.as_str() {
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

            let mut cmd = std::process::Command::new("ffmpeg");
            cmd.arg("-i").arg(&input);

            if hw_accel != "none" && hw_accel != "cpu" {
                cmd.arg("-hwaccel").arg(&hw_accel);
            }

            cmd.args(settings.ffmpeg_args());
            cmd.arg("-y").arg(&output);

            let status = match cmd.status() {
                Ok(s) => s,
                Err(e) => {
                    eprintln!("FFmpeg execution failed: {}", e);
                    std::process::exit(1);
                }
            };

            if status.success() {
                println!("Transcode complete: {:?}", output);
            } else {
                eprintln!("Transcode failed");
                std::process::exit(1);
            }
        }
        Commands::Trim { input, output, start, end } => {
            let duration = end - start;
            info!("Trimming {:?} [{:.2} - {:.2}] -> {:?}", input, start, end, output);

            let status = std::process::Command::new("ffmpeg")
                .arg("-ss")
                .arg(start.to_string())
                .arg("-i")
                .arg(&input)
                .arg("-t")
                .arg(duration.to_string())
                .arg("-c")
                .arg("copy")
                .arg("-y")
                .arg(&output)
                .status();

            match status {
                Ok(s) if s.success() => {
                    println!("Trim complete: {:?}", output);
                }
                _ => {
                    eprintln!("Trim failed");
                    std::process::exit(1);
                }
            }
        }
        Commands::Render { job } => {
            let job_json = if PathBuf::from(&job).exists() {
                fs::read_to_string(&job).expect("failed to read job file")
            } else {
                job.clone()
            };

            let job_value: serde_json::Value = serde_json::from_str(&job_json)
                .expect("invalid job JSON");

            let id = job_value["id"].as_str().unwrap_or("cli_job").to_string();
            let input_path = PathBuf::from(
                job_value["input_path"].as_str().unwrap_or("input.mp4"),
            );
            let output_path = PathBuf::from(
                job_value["output_path"].as_str().unwrap_or("output.mp4"),
            );

            let preset_name = job_value["settings"]["preset"].as_str().unwrap_or("balanced");
            let preset = match preset_name {
                "ultrafast" => Preset::UltraFast,
                "fast" => Preset::Fast,
                "balanced" => Preset::Balanced,
                "high" => Preset::High,
                "cinematic" => Preset::Cinematic,
                _ => Preset::Balanced,
            };

            let settings = EncodeSettings {
                preset,
                crf: job_value["settings"]["crf"].as_i64().map(|v| v as i32),
                bitrate_kbps: job_value["settings"]["bitrate_kbps"].as_i64().map(|v| v as i32),
                gop_size: job_value["settings"]["gop_size"].as_i64().unwrap_or(250) as i32,
                keyint_min: job_value["settings"]["keyint_min"].as_i64().unwrap_or(25) as i32,
                threads: job_value["settings"]["threads"]
                    .as_i64()
                    .filter(|threads| *threads > 0)
                    .and_then(|threads| usize::try_from(threads).ok())
                    .unwrap_or_else(num_cpus::get),
                hardware_accel: job_value["settings"]["hardware_accel"].as_bool().unwrap_or(false),
            };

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
                Ok(result) => {
                    println!("Render complete:");
                    println!("  Job ID: {}", result.job_id);
                    println!("  Success: {}", result.success);
                    println!("  Elapsed: {} ms", result.elapsed_ms);
                    println!("  Frames: {}", result.frames_processed);
                    if let Some(ref err) = result.error_message {
                        println!("  Error: {}", err);
                    }
                }
                Err(e) => {
                    eprintln!("Render failed: {}", e);
                    std::process::exit(1);
                }
            }
        }
        Commands::Batch { input, output, preset } => {
            info!("Batch processing {:?} -> {:?}", input, output);

            let preset_enum = match preset.as_str() {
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
            match engine.batch_process(&input, &output, &settings) {
                Ok(results) => {
                    println!("Batch complete: {} jobs", results.len());
                    for r in &results {
                        println!(
                            "  {} - success={} elapsed={}ms frames={}",
                            r.job_id, r.success, r.elapsed_ms, r.frames_processed
                        );
                    }
                }
                Err(e) => {
                    eprintln!("Batch failed: {}", e);
                    std::process::exit(1);
                }
            }
        }
        Commands::Probe { input } => {
            let engine = PipelineEngine::new();
            match engine.probe(&input) {
                Ok(info) => {
                    println!("Video probe for {:?}:", input.as_path());
                    println!("  Resolution: {}x{}", info.width, info.height);
                    println!("  Duration: {:.2} sec", info.duration_sec);
                    println!("  FPS: {:.1}", info.fps);
                    println!("  Codec: {}", info.codec);
                    println!("  Bitrate: {} kbps", info.bitrate_kbps);
                }
                Err(e) => {
                    eprintln!("Probe failed: {}", e);
                    std::process::exit(1);
                }
            }
        }
        Commands::Benchmark { input, preset } => {
            let start = std::time::Instant::now();
            let output = format!("{}.bench.mp4", input.display());

            let preset_enum = match preset.as_str() {
                "ultrafast" => Preset::UltraFast,
                "fast" => Preset::Fast,
                "balanced" => Preset::Balanced,
                "high" => Preset::High,
                "cinematic" => Preset::Cinematic,
                _ => Preset::Balanced,
            };

            let settings = EncodeSettings { preset: preset_enum, ..Default::default() };

            let status = std::process::Command::new("ffmpeg")
                .arg("-i")
                .arg(&input)
                .args(settings.ffmpeg_args())
                .arg("-y")
                .arg(&output)
                .status();

            let elapsed_ms = start.elapsed().as_millis() as u64;

            match status {
                Ok(s) if s.success() => {
                    let file_size = fs::metadata(&output).map(|m| m.len()).unwrap_or(0);
                    println!("Benchmark complete:");
                    println!("  Preset: {}", preset);
                    println!("  Elapsed: {} ms", elapsed_ms);
                    println!("  Output size: {} bytes", file_size);
                    if elapsed_ms > 0 {
                        println!("  Speed: {:.2}x realtime", 1000.0 / elapsed_ms as f64);
                    }
                    let _ = fs::remove_file(&output);
                }
                _ => {
                    eprintln!("Benchmark failed");
                    std::process::exit(1);
                }
            }
        }
        Commands::Blend { src, dst, output, alpha } => {
            let src_json = fs::read_to_string(&src).expect("failed to read src frame");
            let dst_json = fs::read_to_string(&dst).expect("failed to read dst frame");

            let src_val: serde_json::Value =
                serde_json::from_str(&src_json).expect("invalid src JSON");
            let dst_val: serde_json::Value =
                serde_json::from_str(&dst_json).expect("invalid dst JSON");

            let sw = src_val["width"].as_u64().unwrap_or(0) as u32;
            let sh = src_val["height"].as_u64().unwrap_or(0) as u32;
            let sdata = src_val["data"].as_array().expect("missing src data");

            let mut src_frame =
                VideoFrame::new(sw, sh, PixelFormat::RGBA8, 0).unwrap();
            let splane = src_frame.rgba_plane_mut();
            for (i, v) in sdata.iter().enumerate() {
                if i < splane.len() {
                    splane[i] = v.as_u64().unwrap_or(0) as u8;
                }
            }

            let dw = dst_val["width"].as_u64().unwrap_or(0) as u32;
            let dh = dst_val["height"].as_u64().unwrap_or(0) as u32;
            let ddata = dst_val["data"].as_array().expect("missing dst data");

            let mut dst_frame =
                VideoFrame::new(dw, dh, PixelFormat::RGBA8, 0).unwrap();
            let dplane = dst_frame.rgba_plane_mut();
            for (i, v) in ddata.iter().enumerate() {
                if i < dplane.len() {
                    dplane[i] = v.as_u64().unwrap_or(0) as u8;
                }
            }

            let result =
                yogatik_video_core::blend_frames(&src_frame, &dst_frame, alpha)
                    .expect("blend failed");

            let mut out_json = json!({
                "width": result.width,
                "height": result.height,
                "format": "rgba8",
                "data": result.rgba_plane().iter().map(|&b| b as u64).collect::<Vec<_>>(),
            });

            fs::write(&output, serde_json::to_string_pretty(&out_json).unwrap())
                .expect("failed to write output");
            println!("Blend complete: {:?}", output);
        }
        Commands::Compose { width, height, layers, output } => {
            let layers_json =
                fs::read_to_string(&layers).expect("failed to read layers JSON");
            let layers_val: serde_json::Value =
                serde_json::from_str(&layers_json).expect("invalid layers JSON");

            let mut layer_tuples = Vec::new();
            if let Some(arr) = layers_val.as_array() {
                for layer_val in arr {
                    let lw = layer_val["width"].as_u64().unwrap_or(0) as u32;
                    let lh = layer_val["height"].as_u64().unwrap_or(0) as u32;
                    let ldata = layer_val["data"].as_array().expect("missing layer data");

                    let mut frame =
                        VideoFrame::new(lw, lh, PixelFormat::RGBA8, 0).unwrap();
                    let plane = frame.rgba_plane_mut();
                    for (i, v) in ldata.iter().enumerate() {
                        if i < plane.len() {
                            plane[i] = v.as_u64().unwrap_or(0) as u8;
                        }
                    }

                    let x = layer_val["x_offset"].as_i64().unwrap_or(0) as u32;
                    let y = layer_val["y_offset"].as_i64().unwrap_or(0) as u32;
                    layer_tuples.push((x, y, frame));
                }
            }

            let ref_frame =
                layer_tuples.first().map(|(_, _, f)| f).expect("no layers");
            let offsets_and_frames: Vec<(u32, u32, &VideoFrame)> =
                layer_tuples.iter().map(|(x, y, f)| (*x, *y, f)).collect();

            let result =
                yogatik_video_core::compose_frames_offset(
                    width, height, &offsets_and_frames,
                )
                .expect("compose failed");

            let mut out_json = json!({
                "width": result.width,
                "height": result.height,
                "format": "rgba8",
                "data": result.rgba_plane().iter().map(|&b| b as u64).collect::<Vec<_>>(),
            });

            fs::write(&output, serde_json::to_string_pretty(&out_json).unwrap())
                .expect("failed to write output");
            println!("Compose complete: {:?}", output);
        }
        Commands::KenBurns { input, output, params, t } => {
            let frame_json =
                fs::read_to_string(&input).expect("failed to read input frame");
            let params_json =
                fs::read_to_string(&params).expect("failed to read params");

            let frame_val: serde_json::Value =
                serde_json::from_str(&frame_json).expect("invalid frame JSON");
            let params_val: serde_json::Value =
                serde_json::from_str(&params_json).expect("invalid params JSON");

            let w = frame_val["width"].as_u64().unwrap_or(0) as u32;
            let h = frame_val["height"].as_u64().unwrap_or(0) as u32;
            let data = frame_val["data"].as_array().expect("missing frame data");

            let mut frame =
                VideoFrame::new(w, h, PixelFormat::RGBA8, 0).unwrap();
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
                yogatik_video_core::ken_burns_apply(&frame, &kb_params, t)
                    .expect("ken burns failed");

            let mut out_json = json!({
                "width": result.width,
                "height": result.height,
                "format": "rgba8",
                "data": result.rgba_plane().iter().map(|&b| b as u64).collect::<Vec<_>>(),
            });

            fs::write(&output, serde_json::to_string_pretty(&out_json).unwrap())
                .expect("failed to write output");
            println!("Ken Burns complete: {:?}", output);
        }
    }
}
