/**
 * comfyClient.js — Renderer-side client for the local ComfyUI daemon.
 *
 * Wraps the existing comfy.js module and adds frame-generation helpers used
 * by the live orchestrator.
 */

import { generateComfyImage } from './comfy'

/**
 * Generate a sequence of image frames from a prompt via ComfyUI.
 *
 * @param {string} prompt - Generation prompt
 * @param {number} count - Number of frames to generate
 * @returns {Promise<string[]>} Array of base64 data URIs (data:image/png;base64,...)
 */
export async function comfyGenerateFrames(prompt, count) {
  const frames = []
  for (let i = 0; i < count; i++) {
    const framePrompt = prompt + ' (frame ' + (i + 1) + ' of ' + count + ')'
    const result = await generateComfyImage({
      prompt: framePrompt,
      seed: Date.now() + i,
      width: 512,
      height: 512,
    })
    if (result && result.success && result.bytes) {
      frames.push('data:image/png;base64,' + result.bytes)
    }
  }
  return frames
}
