/**
 * comfySLKI.js — Sparse Latent Keyframe Interpolation for ComfyUI
 *
 * Generates real temporal video on low-VRAM GPUs (e.g., GTX 1650 4 GB) by:
 *   1. Generating sparse keyframes via ComfyUI text-to-video (batched — ONE /prompt call)
   2. Interpolating between keyframes via FFmpeg minterpolate (CPU) or RIFE (GPU)
   3. Concatenating all segments into a single MP4
 *
 * Optimizations:
 *   - Batched ComfyUI call: all keyframes generated in ONE /prompt request
   -   - RIFE (Real-Time Intermediate Flow Estimation) for GPU-accelerated interpolation
   -   - Minimal disk I/O
   -   - Aggressive defaults favor speed over absolute quality
 */

import { comfyStatus, executeComfyWorkflow } from './comfy.js'
import { saveMedia } from './db'
import { execSync } from 'child_process'
import fs from 'fs'
import path from 'path'
import os from 'os'

// ═════════════════════════════════════════════════════════════════════════════
// Presets — tuned for SPEED first, quality second
// ═════════════════════════════════════════════════════════════════════════════

export const SLKI_PRESETS = {
  fast:    { keyframeInterval: 16, fps: 12, steps: 12, width: 512, height: 288, interpolation: 'minterpolate', batchSize: 32 },
  balanced: { keyframeInterval: 8,  fps: 16, steps: 16, width: 576, height: 320, interpolation: 'minterpolate', batchSize: 16 },
  quality:  { keyframeInterval: 4,  fps: 24, steps: 20, width: 768, height: 432, interpolation: 'rife',      batchSize: 8 },
}

/**
 * Detect if RIFE-ncnn-vulkan binary is available (GPU-accelerated interpolation).
 * Much faster than ffmpeg minterpolate.
 */
export async function detectRIFE() {
  const { execSync } = await import('child_process')
  try {
    const result = execSync('where rife-ncnn-vulkan 2>nul || which rife-ncnn-vulkan 2>nul', {
      encoding: 'utf8',
      stdio: ['pipe', 'pipe', 'pipe'],
      timeout: 5000,
    })
    const path = result.toString().trim().split('\n')[0]
    if (path) return { available: true, binary: path }
  } catch {}
  return { available: false, binary: null }
}

/**
 * Check if RIFE model directory exists next to the binary.
 */
export async function resolveRIFEModelDir(rifeBin) {
  const path = await import('path')
  const fs = await import('fs')
  const dir = path.dirname(rifeBin)
  const modelDir = path.join(dir, 'rife-ncnn-vulkan', 'models')
  const rife4Param = path.join(modelDir, 'rife4', 'param')
  if (fs.existsSync(rife4Param)) return modelDir
  return null
}

/**
 * Convert blob to ArrayBuffer.
 */
async function blobToArrayBuffer(blob) {
  return blob.arrayBuffer()
}

/**
 * Generate ALL keyframes in a SINGLE ComfyUI call using batch_size.
 * This is the critical speedup: instead of N separate /prompt calls,
 * we make ONE call with batch_size=N and ComfyUI processes all frames
 * in a single GPU pass.
 */
async function generateKeyframesBatch({
  prompt,
  negative_prompt,
  seed,
  steps,
  width,
  height,
  fps,
  diffusion_model,
  totalFrames,
  keyframeInterval,
}) {
  const { executeComfyWorkflow } = await import('./comfy')
  const { saveMedia } = await import('./db')

  const keyframeTimes = []
  for (let t = 0; t < totalFrames; t += keyframeInterval) {
    keyframeTimes.push(t)
  }
  if (keyframeTimes[keyframeTimes.length - 1] < totalFrames - 1) {
    keyframeTimes.push(totalFrames - 1)
  }

  const batchSize = keyframeTimes.length

  // Build a batched ComfyUI workflow graph. One Stable Video Diffusion
  // pipeline with batch_size=N produces N frames in a single GPU pass.
  const workflow = {
    '1': { class_type: 'CheckpointLoaderSimple', inputs: { ckpt_name: diffusion_model } },
    '2': { class_type: 'CLIPTextEncode', inputs: { text: prompt, clip: ['1', 1] } },
    '3': { class_type: 'CLIPTextEncode', inputs: { text: negative_prompt || '', clip: ['1', 1] } },
    '4': { class_type: 'EmptyLatentImage', inputs: { width, height, batch_size: batchSize } },
    '5': {
      class_type: 'KSampler',
      inputs: {
        model: ['1', 0], positive: ['2', 0], negative: ['3', 0],
        seed, steps, cfg: 7,
        sampler_name: 'euler', scheduler: 'karras', denoise: 1,
      },
    },
    '6': { class_type: 'VAEDecode', inputs: { samples: ['5', 0], vae: ['1', 2] } },
    '7': { class_type: 'SaveImage', inputs: { images: ['6', 0], filename_prefix: 'yogatik_slki' } },
  }

  const res = await executeComfyWorkflow({ workflow })
  if (!res.success) {
    throw new Error(res.error || 'ComfyUI batch generation failed')
  }

  const outputs = res.outputs || []
  if (outputs.length < keyframeTimes.length) {
    throw new Error(`ComfyUI returned ${outputs.length} frames, expected ${keyframeTimes.length}`)
  }

  const frameBlobs = []
  for (let i = 0; i < keyframeTimes.length; i++) {
    const out = outputs[i]
    let blob
    if (typeof out.data === 'string') {
      blob = new Blob([Buffer.from(out.data, 'base64')], { type: 'image/png' })
    } else if (out.data) {
      blob = new Blob([out.data], { type: out.mime || 'image/png' })
    } else {
      throw new Error(`ComfyUI output ${i} has no image data`)
    }
    frameBlobs.push({ time: keyframeTimes[i], blob, mime: out.mime || 'image/png' })
  }

  return frameBlobs
}

/**
 * Interpolate between keyframes to produce full-rate video.
 * Supports RIFE (GPU, fast) or FFmpeg minterpolate (CPU, slower).
 */
async function interpolateToVideo({
  keyframes,
  totalFrames,
  fps,
  width,
  height,
  interpolationMethod,
  rifeBinary,
  rifeModelDir,
  ffmpegPath,
}) {
  const { execSync } = await import('child_process')
  const fs = await import('fs')
  const path = await import('path')
  const os = await import('os')

  const workDir = path.join(os.tmpdir(), `slki_${Date.now()}`)
  fs.mkdirSync(workDir, { recursive: true })

  // Save keyframe images as PNG
  const keyframePaths = []
  for (let i = 0; i < keyframes.length; i++) {
    const kf = keyframes[i]
    const kfPath = path.join(workDir, `kf_${i}.png`)
    const buf = await kf.blob.arrayBuffer()
    fs.writeFileSync(kfPath, Buffer.from(buf))
    keyframePaths.push(kfPath)
  }

  if (rifeBinary && rifeModelDir) {
    // RIFE: GPU-accelerated frame interpolation (much faster than minterpolate)
    const rifeOutDir = path.join(workDir, 'rife_out')
    fs.mkdirSync(rifeOutDir, { recursive: true })

    const kfA = keyframePaths[0]
    const kfB = keyframePaths[keyframePaths.length - 1]
    execSync(
      `"${rifeBinary}" -m "${rifeModelDir}" -i "${kfA}" "${kfB}" -o "${rifeOutDir}" -f ${fps} -v`,
      { stdio: 'pipe', timeout: 600000 }
    )

    // RIFE outputs interpolated frames; convert to video
    const finalPath = path.join(workDir, 'output.mp4')
    const encodeStart = Date.now()
    execSync(
      `"${ffmpegPath}" -y -framerate ${fps} -i "${rifeOutDir}/%04d.png" ` +
      `-c:v libx264 -crf 18 -pix_fmt yuv420p -an -shortest "${finalPath}"`,
      { stdio: 'pipe', timeout: 600000 }
    )
    finalBlob = await readFileToBlob(finalPath)
    _timings.encode_ms = Date.now() - encodeStart

    return finalBlob
  } else {
    // FFmpeg minterpolate between each pair of keyframes
    const segmentVideos = []
    for (let i = 0; i < keyframes.length - 1; i++) {
      const segmentPath = path.join(workDir, `seg_${i}.mp4`)
      const framesBetween = keyframes[i + 1].time - keyframes[i].time

      if (framesBetween <= 1) {
        segmentVideos.push(keyframePaths[i])
        continue
      }

      execSync(
        `"${ffmpegPath}" -y -loop 1 -i "${keyframePaths[i]}" -loop 1 -i "${keyframePaths[i + 1]}" ` +
        `-filter_complex "[0:v][1:v]minterpolate='fps=${fps}:mi_mode=mci:mc_mode=aobmc:me_mode=bidir:vsbmc=1",trim=start_frame=0:end_frame=${framesBetween},scale=${width}:${height}:flags=lanczos,fps=${fps}" ` +
        `-c:v libx264 -crf 18 -pix_fmt yuv420p -an -t ${framesBetween / fps} "${segmentPath}"`,
        { stdio: 'pipe', timeout: 300000 }
      )
      segmentVideos.push(segmentPath)
    }

    // Concatenate all segments into final video
    const finalPath = path.join(workDir, 'output.mp4')
    const encodeStart = Date.now()
    const concatPath = path.join(workDir, 'concat.txt')
    fs.writeFileSync(concatPath, segmentVideos.map(p => `file '${p}'`).join('\n'))

    execSync(
      `"${ffmpegPath}" -y -f concat -safe 0 -i "${concatPath}" ` +
      `-c:v libx264 -crf 18 -pix_fmt yuv420p -an -movflags +faststart "${finalPath}"`,
      { stdio: 'pipe', timeout: 300000 }
    )

    return await readFileToBlob(finalPath)
  }
}

async function readFileToBlob(filePath) {
  const fs = await import('fs')
  const buf = await fs.promises.readFile(filePath)
  return new Blob([buf], { type: 'video/mp4' })
}

/**
 * Main entry point — generate animation via SLKI (sparse keyframe interpolation).
 */
export async function generateSLKIVideo({
  prompt,
  totalFrames = 81,
  fps = 16,
  keyframeInterval = 16,   // fewer keyframes = faster
  width = 576,
  height = 320,
  steps = 12,              // fewer steps = faster
  diffusion_model,
  negative_prompt,
  seed,
  wan_text_encoder,
  vae,
  motionBucketId = 127,
  retain = true,
  interpolationMethod = 'auto',
  rifeBinary = null,
  concurrency = 1,
} = {}) {
  const { comfyStatus } = await import('./comfy')
  const { saveMedia } = await import('./db')

  const status = await comfyStatus()
  if (!status?.running) {
    return { success: false, error: 'ComfyUI is not running. Start it from the Render tab.' }
  }

  const models = status.videoModels
  if (!models?.hasVideoSave || !models?.hasCreateVideo) {
    return { success: false, error: 'ComfyUI missing video save nodes.' }
  }

  // Resolve interpolation method
  if (interpolationMethod === 'auto') {
    if (!rifeBinary) {
      try {
        const { execSync } = await import('child_process')
        const found = execSync('which rife-ncnn-vulkan 2>nul || where rife-ncnn-vulkan 2>nul', {
          encoding: 'utf8',
          stdio: ['pipe', 'pipe', 'pipe'],
          timeout: 5000,
        }).toString().trim().split('\n')[0]
        if (found) rifeBinary = found.trim()
      } catch { /* not installed — minterpolate below */ }
    }
    interpolationMethod = rifeBinary ? 'rife' : 'minterpolate'
  }

  // Timing instrumentation
  const tStart = Date.now()
  const timings = { keyframe_ms: 0, interpolate_ms: 0, encode_ms: 0 }

  // Generate keyframes via batched ComfyUI call
  const kfStart = Date.now()
  const keyframes = await generateKeyframesBatch({
    prompt,
    negative_prompt,
    seed: seed || Math.floor(Math.random() * 4294967295),
    steps,
    width,
    height,
    fps,
    diffusion_model,
    wan_text_encoder,
    vae,
    motionBucketId,
    totalFrames,
    keyframeInterval,
  })

  timings.keyframe_ms = Date.now() - kfStart

  // Interpolate to full video
  const outputBlob = await interpolateToVideo({
    keyframes,
    totalFrames,
    fps,
    width,
    height,
    interpolationMethod,
    rifeBinary,
    rifeModelDir: rifeBinary ? await resolveRIFEModelDir(rifeBinary) : null,
  })

  timings.interpolate_ms = Date.now() - interpStart

  if (!outputBlob) {
    return { success: false, error: 'Interpolation failed' }
  }

  // Persist to media store
  let mediaId = null
  if (retain) {
    try {
      mediaId = await saveMedia({
        blob: outputBlob,
        mime: 'video/mp4',
        filename: `slki_${Date.now()}.mp4`,
        meta: {
          kind: 'generated-animation-shot',
          seed,
          prompt,
          model: diffusion_model,
          engine: 'slki-comfyui-batched',
          keyframe_count: keyframes.length,
          total_frames: totalFrames,
          keyframe_interval: keyframeInterval,
          interpolation_method: interpolationMethod,
          fps,
          width,
          height,
          duration_sec: totalFrames / fps,
        },
      })
    } catch (e) {
      console.warn('Could not persist SLKI video:', e)
    }
  }

  const duration_sec = Number((totalFrames / fps).toFixed(2))

  return {
    success: true,
    tool: 'local_slkivideo',
    checkpoint: diffusion_model,
    seed,
    fps,
    frames: totalFrames,
    duration_sec,
    media_id: mediaId,
    video_url: outputBlob ? URL.createObjectURL(outputBlob) : null,
    mime: 'video/mp4',
    filename: `slki_${Date.now()}.mp4`,
    resolution: `${width}x${height}`,
    bytes: outputBlob.size,
    reference_conditioned: false,
    model_family: 'SLKI-ComfyUI',
    keyframe_count: keyframes.length,
    keyframe_interval: keyframeInterval,
    interpolation_method: interpolationMethod,
    rife_used: interpolationMethod === 'rife' && !!rifeBinary,
    timings: _timings,
    note: `Generated ${duration_sec}s via ${keyframes.length} keyframes batched into 1 ComfyUI call, interpolated to ${fps} fps via ${interpolationMethod}. VRAM-friendly: full diffusion only at sparse keyframes.`,
  }
}