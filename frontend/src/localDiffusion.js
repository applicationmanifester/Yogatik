/**
 * localDiffusion.js — Renderer API for Yogatik's built-in PyTorch/Diffusers engine,
 * Visual Node Workflow definitions, and universal Web/Desktop DAG runner.
 */

import { saveMedia } from './db'

export const SAMPLERS = ['dpmpp_2m', 'euler', 'euler_ancestral', 'ddim', 'uni_pc', 'lcm']
export const SCHEDULERS = ['karras', 'normal', 'simple', 'sgm_uniform']

export const PORT_COLORS = {
  MODEL: '#38bdf8',
  CLIP: '#facc15',
  VAE: '#f472b6',
  CONDITIONING: '#fb923c',
  LATENT: '#c084fc',
  IMAGE: '#4ade80',
  VIDEO: '#2dd4bf',
  MASK: '#f87171',
}

export const LOCAL_DIFFUSION_PRESETS = [
  {
    id: 'sd-1.5-dreamshaper',
    name: 'DreamShaper 8 (SD 1.5)',
    repo: 'Lykon/dreamshaper-8',
    kind: 'image',
    family: 'sd15',
    vramMinGb: 2,
    defaultSteps: 25,
    defaultCfg: 7,
    defaultWidth: 512,
    defaultHeight: 768,
    sizeHint: '~2.1 GB',
    description: 'Fast general-purpose photorealistic & illustration model ideal for 4 GB+ GPUs.',
  },
  {
    id: 'sdxl-turbo',
    name: 'SDXL Turbo (Fast 4-step)',
    repo: 'stabilityai/sdxl-turbo',
    kind: 'image',
    family: 'sdxl-turbo',
    vramMinGb: 4,
    defaultSteps: 4,
    defaultCfg: 1.0,
    defaultWidth: 768,
    defaultHeight: 768,
    sizeHint: '~6.9 GB',
    description: 'Single-to-4 step high-detail SDXL generation with CPU offload support on 4 GB GPUs.',
  },
  {
    id: 'animagine-xl-3.1',
    name: 'Animagine XL 3.1 (Anime)',
    repo: 'cagliostrolab/animagine-xl-3.1',
    kind: 'image',
    family: 'sdxl',
    vramMinGb: 4,
    defaultSteps: 28,
    defaultCfg: 7,
    defaultWidth: 832,
    defaultHeight: 1216,
    sizeHint: '~6.5 GB',
    description: 'Dedicated high-resolution anime & manga character model with clean lineart.',
  },
  {
    id: 'flux-1-schnell',
    name: 'FLUX.1-schnell (4-step)',
    repo: 'black-forest-labs/FLUX.1-schnell',
    kind: 'image',
    family: 'flux',
    vramMinGb: 8,
    defaultSteps: 4,
    defaultCfg: 0.0,
    defaultWidth: 1024,
    defaultHeight: 1024,
    sizeHint: '~12+ GB',
    description: 'Flagship Flux fast generator for 8 GB+ GPUs or high-RAM CPU offload.',
  },
  {
    id: 'animatediff-lightning',
    name: 'AnimateDiff-Lightning (4-step Fast Video)',
    repo: 'ByteDance/AnimateDiff-Lightning',
    kind: 'text2vid',
    family: 'animatediff',
    vramMinGb: 4,
    defaultSteps: 4,
    defaultCfg: 1.5,
    defaultWidth: 512,
    defaultHeight: 512,
    defaultFrames: 16,
    defaultFps: 8,
    sizeHint: '~1.8 GB adapter',
    description: '4-step distilled AnimateDiff motion module; 3x faster and sharper on 4 GB GPUs.',
  },
  {
    id: 'animatediff-sd15',
    name: 'AnimateDiff v1.5 (Text → Video)',
    repo: 'guoyww/animatediff-motion-adapter-v1-5-3',
    kind: 'text2vid',
    family: 'animatediff',
    vramMinGb: 4,
    defaultSteps: 8,
    defaultCfg: 7.5,
    defaultWidth: 512,
    defaultHeight: 512,
    defaultFrames: 16,
    defaultFps: 8,
    sizeHint: '~1.8 GB adapter',
    description: 'Low-VRAM native text-to-video motion module built on SD 1.5; fits 4 GB VRAM.',
  },
  {
    id: 'svd-xt-img2vid',
    name: 'Stable Video Diffusion XT (Image → Video)',
    repo: 'stabilityai/stable-video-diffusion-img2vid-xt',
    kind: 'img2vid',
    family: 'svd',
    vramMinGb: 6,
    defaultSteps: 20,
    defaultCfg: 2.5,
    defaultWidth: 576,
    defaultHeight: 320,
    defaultFrames: 14,
    defaultFps: 7,
    sizeHint: '~9.5 GB',
    description: 'Animates an input still frame into smooth temporal motion.',
  },
  {
    id: 'wan2.1-t2v-1.3b',
    name: 'Wan 2.1 T2V 1.3B (Text → Video)',
    repo: 'Wan-AI/Wan2.1-T2V-1.3B-Diffusers',
    kind: 'text2vid',
    family: 'wan',
    vramMinGb: 8,
    defaultSteps: 25,
    defaultCfg: 5.0,
    defaultWidth: 480,
    defaultHeight: 832,
    defaultFrames: 33,
    defaultFps: 16,
    sizeHint: '~6.5 GB',
    description: 'Native temporal transformer text-to-video model producing coherent MP4 clips.',
  },
  {
    id: 'ltx-video',
    name: 'LTX-Video 2B (Fast DiT Video)',
    repo: 'Lightricks/LTX-Video',
    kind: 'text2vid',
    family: 'ltx',
    vramMinGb: 6,
    defaultSteps: 8,
    defaultCfg: 3.0,
    defaultWidth: 768,
    defaultHeight: 512,
    defaultFrames: 25,
    defaultFps: 24,
    sizeHint: '~4.8 GB',
    description: 'Real-time DiT video generator producing smooth 24 fps clips.',
  },
  {
    id: 'ltx-2',
    name: 'LTX-2 (Experimental Text → Video)',
    repo: 'Lightricks/LTX-2',
    kind: 'text2vid',
    family: 'ltx2',
    vramMinGb: 8,
    defaultSteps: 8,
    defaultCfg: 3.0,
    defaultWidth: 768,
    defaultHeight: 512,
    defaultFrames: 121,
    defaultFps: 24,
    sizeHint: 'Full model; substantial disk, RAM, and GPU resources required',
    description: 'Experimental Diffusers LTX-2 video generation. Yogatik currently exports generated video frames; native LTX-2 audio is not included.',
  },
  {
    id: 'wan2.2-moe',
    name: 'Wan 2.2 MoE (Two-Expert Video)',
    repo: 'Wan-AI/Wan2.2-T2V-A14B-Diffusers',
    kind: 'text2vid',
    family: 'wan2.2',
    vramMinGb: 8,
    defaultSteps: 16,
    defaultCfg: 4.5,
    defaultWidth: 832,
    defaultHeight: 480,
    defaultFrames: 49,
    defaultFps: 24,
    sizeHint: '~10 GB (MoE)',
    description: 'Mixture-of-Experts video diffusion splitting high-noise motion and low-noise detail.',
  },
  {
    id: 'framepack-i2v',
    name: 'FramePack (Low-VRAM Long Video)',
    repo: 'lllyasviel/FramePackI2V_HY',
    kind: 'img2vid',
    family: 'framepack',
    vramMinGb: 4,
    defaultSteps: 12,
    defaultCfg: 3.0,
    defaultWidth: 512,
    defaultHeight: 512,
    defaultFrames: 60,
    defaultFps: 24,
    sizeHint: '~6 GB (4 GB+ with offload)',
    description: 'Fixed-context temporal packing for 15-60s continuous video on low-VRAM GPUs.',
  },
  {
    id: 'skyreels-v2-df',
    name: 'SkyReels-V2 DF 1.3B (Infinite-Length Film)',
    repo: 'Skywork/SkyReels-V2-DF-1.3B-540P',
    kind: 'text2vid',
    family: 'skyreels',
    vramMinGb: 6,
    defaultSteps: 12,
    defaultCfg: 4.0,
    defaultWidth: 960,
    defaultHeight: 540,
    defaultFrames: 97,
    defaultFps: 24,
    sizeHint: '~5.5 GB',
    description: 'Diffusion Forcing model for coherent, minute-scale multi-shot cinema without 2s looping.',
  },
  {
    id: 'pyramid-flow',
    name: 'Pyramid Flow (Coarse-to-Fine 24 FPS)',
    repo: 'rain1011/pyramid-flow-sd3',
    kind: 'text2vid',
    family: 'pyramid_flow',
    vramMinGb: 6,
    defaultSteps: 10,
    defaultCfg: 5.0,
    defaultWidth: 1280,
    defaultHeight: 768,
    defaultFrames: 121,
    defaultFps: 24,
    sizeHint: '~7 GB',
    description: 'Pyramidal flow matching that runs full resolution only on the final denoising stage.',
  },
  {
    id: 'world-model-interactive',
    name: 'Interactive World Model (Action-Conditioned)',
    repo: 'Skywork/Matrix-Game',
    kind: 'text2vid',
    family: 'world_model',
    vramMinGb: 8,
    defaultSteps: 4,
    defaultCfg: 1.5,
    defaultWidth: 640,
    defaultHeight: 360,
    defaultFrames: 64,
    defaultFps: 16,
    sizeHint: '~6 GB',
    description: 'Real-time action-conditioned world simulation generating interactive frames on the fly.',
  },
  {
    id: 'latent-video-editor',
    name: 'Latent Video Editor (Direct MP4 Latent Edit)',
    repo: 'TencentARC/MotionCtrl',
    kind: 'img2vid',
    family: 'latent_edit',
    vramMinGb: 6,
    defaultSteps: 8,
    defaultCfg: 3.0,
    defaultWidth: 768,
    defaultHeight: 512,
    defaultFrames: 32,
    defaultFps: 24,
    sizeHint: '~4.5 GB',
    description: 'Direct latent-space video editing without full frame-by-frame pixel re-decoding.',
  },
]

/**
 * Keep Electron runtime presets while exposing any newer renderer presets.
 * Renderer definitions win for duplicate IDs so stale packaged catalogs do not
 * overwrite current metadata.
 */
export function mergeLocalDiffusionPresets(runtimePresets, rendererPresets = LOCAL_DIFFUSION_PRESETS) {
  const mergedPresets = []
  const indexById = new Map()
  const indexByRepo = new Map()
  const candidates = [
    ...(Array.isArray(runtimePresets) ? runtimePresets : []),
    ...(Array.isArray(rendererPresets) ? rendererPresets : []),
  ]

  for (const preset of candidates) {
    if (!preset || typeof preset.id !== 'string' || !preset.id.trim()) continue
    const repo = typeof preset.repo === 'string'
      ? preset.repo.trim().split('\\').join('/').replace(/\.git$/i, '').replace(/\/+$/, '').toLowerCase()
      : ''
    const index = indexById.get(preset.id) ?? (repo ? indexByRepo.get(repo) : undefined)
    const targetIndex = index ?? mergedPresets.length
    mergedPresets[targetIndex] = { ...(mergedPresets[targetIndex] || {}), ...preset }
    indexById.set(preset.id, targetIndex)
    if (repo) indexByRepo.set(repo, targetIndex)
  }

  return mergedPresets
}

export const NODE_CATALOG = {
  CheckpointLoaderSimple: {
    type: 'CheckpointLoaderSimple',
    title: 'Load Model / Checkpoint',
    category: 'loaders',
    outputs: [
      { name: 'MODEL', type: 'MODEL' },
      { name: 'CLIP', type: 'CLIP' },
      { name: 'VAE', type: 'VAE' },
    ],
    inputs: [],
    fields: [
      { key: 'ckpt_name', label: 'Model / Checkpoint', type: 'model', default: 'Lykon/dreamshaper-8' },
    ],
  },
  LoraLoader: {
    type: 'LoraLoader',
    title: 'Load LoRA Adapter',
    category: 'loaders',
    inputs: [
      { name: 'model', type: 'MODEL' },
      { name: 'clip', type: 'CLIP' },
    ],
    outputs: [
      { name: 'MODEL', type: 'MODEL' },
      { name: 'CLIP', type: 'CLIP' },
    ],
    fields: [
      { key: 'lora_name', label: 'LoRA File / Repo', type: 'lora', default: '' },
      { key: 'strength_model', label: 'Model Strength', type: 'number', min: -2, max: 2, step: 0.05, default: 0.8 },
    ],
  },
  CLIPTextEncode: {
    type: 'CLIPTextEncode',
    title: 'Prompt Encode (CLIP)',
    category: 'conditioning',
    inputs: [{ name: 'clip', type: 'CLIP' }],
    outputs: [{ name: 'CONDITIONING', type: 'CONDITIONING' }],
    fields: [
      { key: 'text', label: 'Prompt', type: 'textarea', default: 'cinematic mountain sunrise, ultra detailed, dramatic lighting' },
    ],
  },
  EmptyLatentImage: {
    type: 'EmptyLatentImage',
    title: 'Empty Latent / Canvas Size',
    category: 'latent',
    inputs: [],
    outputs: [{ name: 'LATENT', type: 'LATENT' }],
    fields: [
      { key: 'width', label: 'Width', type: 'number', min: 256, max: 2048, step: 64, default: 768 },
      { key: 'height', label: 'Height', type: 'number', min: 256, max: 2048, step: 64, default: 768 },
      { key: 'batch_size', label: 'Batch Size', type: 'number', min: 1, max: 4, step: 1, default: 1 },
    ],
  },
  LoadImage: {
    type: 'LoadImage',
    title: 'Load Reference / Init Image',
    category: 'image',
    inputs: [],
    outputs: [{ name: 'IMAGE', type: 'IMAGE' }],
    fields: [
      { key: 'image', label: 'Source Image URL / Upload', type: 'image', default: '' },
    ],
  },
  InpaintMask: {
    type: 'InpaintMask',
    title: 'Inpaint Mask Painter',
    category: 'image',
    inputs: [{ name: 'image', type: 'IMAGE' }],
    outputs: [
      { name: 'IMAGE', type: 'IMAGE' },
      { name: 'MASK', type: 'MASK' },
    ],
    fields: [
      { key: 'mask', label: 'Inpaint Region (White = Edit)', type: 'mask_paint', default: '' },
    ],
  },
  VAEEncode: {
    type: 'VAEEncode',
    title: 'VAE Encode (Img2Img / Inpaint)',
    category: 'latent',
    inputs: [
      { name: 'pixels', type: 'IMAGE' },
      { name: 'vae', type: 'VAE' },
      { name: 'mask', type: 'MASK' },
    ],
    outputs: [{ name: 'LATENT', type: 'LATENT' }],
    fields: [],
  },
  KSampler: {
    type: 'KSampler',
    title: 'KSampler (Denoise)',
    category: 'sampling',
    inputs: [
      { name: 'model', type: 'MODEL' },
      { name: 'positive', type: 'CONDITIONING' },
      { name: 'negative', type: 'CONDITIONING' },
      { name: 'latent_image', type: 'LATENT' },
    ],
    outputs: [{ name: 'LATENT', type: 'LATENT' }],
    fields: [
      { key: 'seed', label: 'Seed', type: 'number', min: 0, max: 4294967295, step: 1, default: 42 },
      { key: 'control_after_generate', label: 'After Run', type: 'select', options: ['randomize', 'increment', 'fixed'], default: 'randomize' },
      { key: 'steps', label: 'Steps', type: 'number', min: 1, max: 100, step: 1, default: 24 },
      { key: 'cfg', label: 'CFG Scale', type: 'number', min: 0, max: 25, step: 0.5, default: 7 },
      { key: 'sampler_name', label: 'Sampler', type: 'select', options: SAMPLERS, default: 'dpmpp_2m' },
      { key: 'scheduler', label: 'Scheduler', type: 'select', options: SCHEDULERS, default: 'karras' },
      { key: 'denoise', label: 'Denoise', type: 'number', min: 0.05, max: 1, step: 0.05, default: 1 },
    ],
  },
  VAEDecode: {
    type: 'VAEDecode',
    title: 'VAE Decode → Image',
    category: 'latent',
    inputs: [
      { name: 'samples', type: 'LATENT' },
      { name: 'vae', type: 'VAE' },
    ],
    outputs: [{ name: 'IMAGE', type: 'IMAGE' }],
    fields: [],
  },
  ImageScale: {
    type: 'ImageScale',
    title: 'Upscale / Resize Image',
    category: 'image',
    inputs: [{ name: 'image', type: 'IMAGE' }],
    outputs: [{ name: 'IMAGE', type: 'IMAGE' }],
    fields: [
      { key: 'width', label: 'Target Width', type: 'number', min: 256, max: 4096, step: 64, default: 1280 },
      { key: 'height', label: 'Target Height', type: 'number', min: 256, max: 4096, step: 64, default: 720 },
      { key: 'upscale_method', label: 'Filter', type: 'select', options: ['lanczos', 'bicubic', 'bilinear'], default: 'lanczos' },
      { key: 'hires_denoise', label: 'HiRes Refine (0=off)', type: 'number', min: 0, max: 0.65, step: 0.05, default: 0 },
    ],
  },
  SVD_img2vid_Conditioning: {
    type: 'SVD_img2vid_Conditioning',
    title: 'Image → Video Animator',
    category: 'video',
    inputs: [{ name: 'init_image', type: 'IMAGE' }],
    outputs: [{ name: 'VIDEO', type: 'VIDEO' }],
    fields: [
      { key: 'width', label: 'Width', type: 'number', min: 256, max: 1280, step: 64, default: 576 },
      { key: 'height', label: 'Height', type: 'number', min: 256, max: 1280, step: 64, default: 320 },
      { key: 'video_frames', label: 'Frames', type: 'number', min: 6, max: 120, step: 1, default: 16 },
      { key: 'fps', label: 'FPS', type: 'number', min: 1, max: 30, step: 1, default: 8 },
      { key: 'motion_bucket_id', label: 'Motion Amount', type: 'number', min: 1, max: 255, step: 1, default: 127 },
      { key: 'seed', label: 'Seed', type: 'number', min: 0, max: 4294967295, step: 1, default: 42 },
    ],
  },
  WanVideoGenerator: {
    type: 'WanVideoGenerator',
    title: 'Text → Video Generator',
    category: 'video',
    inputs: [
      { name: 'positive', type: 'CONDITIONING' },
      { name: 'negative', type: 'CONDITIONING' },
    ],
    outputs: [{ name: 'VIDEO', type: 'VIDEO' }],
    fields: [
      { key: 'video_model', label: 'Video Model', type: 'video_model', default: 'guoyww/animatediff-motion-adapter-v1-5-3' },
      { key: 'width', label: 'Width', type: 'number', min: 256, max: 1280, step: 16, default: 512 },
      { key: 'height', label: 'Height', type: 'number', min: 256, max: 1280, step: 16, default: 512 },
      { key: 'video_frames', label: 'Frames', type: 'number', min: 8, max: 129, step: 4, default: 16 },
      { key: 'fps', label: 'FPS', type: 'number', min: 1, max: 30, step: 1, default: 8 },
      { key: 'steps', label: 'Steps', type: 'number', min: 4, max: 50, step: 1, default: 20 },
      { key: 'cfg', label: 'CFG', type: 'number', min: 1, max: 15, step: 0.5, default: 7 },
      { key: 'seed', label: 'Seed', type: 'number', min: 0, max: 4294967295, step: 1, default: 42 },
    ],
  },
  SaveImage: {
    type: 'SaveImage',
    title: 'Preview & Save Image',
    category: 'output',
    inputs: [{ name: 'images', type: 'IMAGE' }],
    outputs: [],
    fields: [{ key: 'filename_prefix', label: 'Filename Prefix', type: 'text', default: 'yogatik_img' }],
  },
  SaveVideo: {
    type: 'SaveVideo',
    title: 'Preview & Export Video (MP4)',
    category: 'output',
    inputs: [{ name: 'video', type: 'VIDEO' }],
    outputs: [],
    fields: [
      { key: 'filename_prefix', label: 'Filename Prefix', type: 'text', default: 'yogatik_vid' },
      { key: 'fps', label: 'Export FPS', type: 'number', min: 1, max: 60, step: 1, default: 30 },
    ],
  },
}

export const WORKFLOW_PRESETS = {
  txt2img: {
    id: 'txt2img',
    name: 'Text → Image',
    description: 'Standard local PyTorch or online diffusion pipeline with positive/negative prompts & KSampler.',
    nodes: [
      { id: '1', type: 'CheckpointLoaderSimple', x: 30, y: 60, values: { ckpt_name: 'Lykon/dreamshaper-8' } },
      { id: '2', type: 'CLIPTextEncode', x: 290, y: 30, values: { text: 'cinematic portrait of an astronaut exploring a glowing bioluminescent forest, dramatic volumetric rays, 8k' } },
      { id: '3', type: 'CLIPTextEncode', x: 290, y: 215, values: { text: 'blurry, low quality, deformed, watermark, text' } },
      { id: '4', type: 'EmptyLatentImage', x: 290, y: 400, values: { width: 768, height: 768, batch_size: 1 } },
      { id: '5', type: 'KSampler', x: 580, y: 120, values: { seed: 42, steps: 24, cfg: 7, sampler_name: 'dpmpp_2m', scheduler: 'karras', denoise: 1 } },
      { id: '6', type: 'VAEDecode', x: 860, y: 140, values: {} },
      { id: '7', type: 'SaveImage', x: 1090, y: 140, values: { filename_prefix: 'yogatik_txt2img' } },
    ],
    links: [
      { id: 'l1', fromNode: '1', fromSlot: 0, toNode: '5', toSlot: 0 },
      { id: 'l2', fromNode: '1', fromSlot: 1, toNode: '2', toSlot: 0 },
      { id: 'l3', fromNode: '1', fromSlot: 1, toNode: '3', toSlot: 0 },
      { id: 'l4', fromNode: '2', fromSlot: 0, toNode: '5', toSlot: 1 },
      { id: 'l5', fromNode: '3', fromSlot: 0, toNode: '5', toSlot: 2 },
      { id: 'l6', fromNode: '4', fromSlot: 0, toNode: '5', toSlot: 3 },
      { id: 'l7', fromNode: '5', fromSlot: 0, toNode: '6', toSlot: 0 },
      { id: 'l8', fromNode: '1', fromSlot: 2, toNode: '6', toSlot: 1 },
      { id: 'l9', fromNode: '6', fromSlot: 0, toNode: '7', toSlot: 0 },
    ],
  },
  img2img: {
    id: 'img2img',
    name: 'Image → Image (Remix)',
    description: 'Transform an uploaded reference image using denoise strength and prompt guidance.',
    nodes: [
      { id: '1', type: 'CheckpointLoaderSimple', x: 30, y: 50, values: { ckpt_name: 'Lykon/dreamshaper-8' } },
      { id: '8', type: 'LoadImage', x: 30, y: 310, values: { image: '' } },
      { id: '9', type: 'VAEEncode', x: 290, y: 340, values: {} },
      { id: '2', type: 'CLIPTextEncode', x: 290, y: 30, values: { text: 'cyberpunk neon night, rain reflections, crisp cinematic lighting' } },
      { id: '3', type: 'CLIPTextEncode', x: 290, y: 190, values: { text: 'blurry, artifacts, distorted' } },
      { id: '5', type: 'KSampler', x: 580, y: 120, values: { seed: 108, steps: 22, cfg: 7, sampler_name: 'dpmpp_2m', scheduler: 'karras', denoise: 0.65 } },
      { id: '6', type: 'VAEDecode', x: 860, y: 140, values: {} },
      { id: '7', type: 'SaveImage', x: 1090, y: 140, values: { filename_prefix: 'yogatik_img2img' } },
    ],
    links: [
      { id: 'l1', fromNode: '1', fromSlot: 0, toNode: '5', toSlot: 0 },
      { id: 'l2', fromNode: '1', fromSlot: 1, toNode: '2', toSlot: 0 },
      { id: 'l3', fromNode: '1', fromSlot: 1, toNode: '3', toSlot: 0 },
      { id: 'l4', fromNode: '8', fromSlot: 0, toNode: '9', toSlot: 0 },
      { id: 'l5', fromNode: '1', fromSlot: 2, toNode: '9', toSlot: 1 },
      { id: 'l6', fromNode: '2', fromSlot: 0, toNode: '5', toSlot: 1 },
      { id: 'l7', fromNode: '3', fromSlot: 0, toNode: '5', toSlot: 2 },
      { id: 'l8', fromNode: '9', fromSlot: 0, toNode: '5', toSlot: 3 },
      { id: 'l9', fromNode: '5', fromSlot: 0, toNode: '6', toSlot: 0 },
      { id: 'l10', fromNode: '1', fromSlot: 2, toNode: '6', toSlot: 1 },
      { id: 'l11', fromNode: '6', fromSlot: 0, toNode: '7', toSlot: 0 },
    ],
  },
  txt2vid: {
    id: 'txt2vid',
    name: 'Text → Video',
    description: 'Generate temporal video directly from prompts via AnimateDiff/Wan on Desktop or WebCodecs on Web.',
    nodes: [
      { id: '1', type: 'CheckpointLoaderSimple', x: 30, y: 60, values: { ckpt_name: 'Lykon/dreamshaper-8' } },
      { id: '2', type: 'CLIPTextEncode', x: 290, y: 40, values: { text: 'a serene fox walking across mossy stones in a misty bamboo forest, soft morning sunbeams, camera dolly forward' } },
      { id: '3', type: 'CLIPTextEncode', x: 290, y: 220, values: { text: 'static, flicker, blurry, deformed, watermark' } },
      { id: '10', type: 'WanVideoGenerator', x: 580, y: 80, values: { video_model: 'guoyww/animatediff-motion-adapter-v1-5-3', width: 512, height: 512, video_frames: 16, fps: 8, steps: 16, cfg: 7.5, seed: 42 } },
      { id: '11', type: 'SaveVideo', x: 890, y: 110, values: { filename_prefix: 'yogatik_txt2vid', fps: 30 } },
    ],
    links: [
      { id: 'l1', fromNode: '1', fromSlot: 1, toNode: '2', toSlot: 0 },
      { id: 'l2', fromNode: '1', fromSlot: 1, toNode: '3', toSlot: 0 },
      { id: 'l3', fromNode: '2', fromSlot: 0, toNode: '10', toSlot: 0 },
      { id: 'l4', fromNode: '3', fromSlot: 0, toNode: '10', toSlot: 1 },
      { id: 'l5', fromNode: '10', fromSlot: 0, toNode: '11', toSlot: 0 },
    ],
  },
  yogatik_ltx2_moe: {
    id: 'yogatik_ltx2_moe',
    name: 'Yogatik-LTX2-MoE (24 FPS Native Audio-Video)',
    description: 'Dormant-first Mixture-of-Experts LTX-2 video pipeline across CPU and GPU0..GPUn.',
    nodes: [
      { id: '1', type: 'CheckpointLoaderSimple', x: 30, y: 60, values: { ckpt_name: 'Lightricks/LTX-2' } },
      { id: '2', type: 'CLIPTextEncode', x: 290, y: 40, values: { text: 'cinematic wide drone shot gliding through bioluminescent mountain mist at dawn, volumetric sunbeams, natural ambient wind' } },
      { id: '3', type: 'CLIPTextEncode', x: 290, y: 220, values: { text: 'static, flicker, blurry, deformed, watermark' } },
      { id: '10', type: 'WanVideoGenerator', x: 580, y: 80, values: { video_model: 'Lightricks/LTX-2', width: 896, height: 512, video_frames: 97, fps: 24, steps: 6, cfg: 3.0, seed: 42 } },
      { id: '11', type: 'SaveVideo', x: 890, y: 110, values: { filename_prefix: 'yogatik_ltx2_moe', fps: 24 } },
    ],
    links: [
      { id: 'l1', fromNode: '1', fromSlot: 1, toNode: '2', toSlot: 0 },
      { id: 'l2', fromNode: '1', fromSlot: 1, toNode: '3', toSlot: 0 },
      { id: 'l3', fromNode: '2', fromSlot: 0, toNode: '10', toSlot: 0 },
      { id: 'l4', fromNode: '3', fromSlot: 0, toNode: '10', toSlot: 1 },
      { id: 'l5', fromNode: '10', fromSlot: 0, toNode: '11', toSlot: 0 },
    ],
  },
  img2vid: {
    id: 'img2vid',
    name: 'Image → Video Animator',
    description: 'Two-stage local diffusion pipeline: render a detailed keyframe still, then animate it into video.',
    nodes: [
      { id: '1', type: 'CheckpointLoaderSimple', x: 30, y: 50, values: { ckpt_name: 'Lykon/dreamshaper-8' } },
      { id: '2', type: 'CLIPTextEncode', x: 280, y: 20, values: { text: 'ocean lighthouse perched on dramatic cliffs, crashing waves under golden sunset clouds, wide cinematic shot' } },
      { id: '3', type: 'CLIPTextEncode', x: 280, y: 190, values: { text: 'blurry, lowres, watermark' } },
      { id: '4', type: 'EmptyLatentImage', x: 280, y: 360, values: { width: 576, height: 320, batch_size: 1 } },
      { id: '5', type: 'KSampler', x: 540, y: 80, values: { seed: 77, steps: 22, cfg: 7, sampler_name: 'dpmpp_2m', scheduler: 'karras', denoise: 1 } },
      { id: '6', type: 'VAEDecode', x: 780, y: 100, values: {} },
      { id: '10', type: 'SVD_img2vid_Conditioning', x: 980, y: 80, values: { width: 576, height: 320, video_frames: 16, fps: 8, motion_bucket_id: 127, seed: 77 } },
      { id: '11', type: 'SaveVideo', x: 1240, y: 100, values: { filename_prefix: 'yogatik_img2vid', fps: 30 } },
    ],
    links: [
      { id: 'l1', fromNode: '1', fromSlot: 0, toNode: '5', toSlot: 0 },
      { id: 'l2', fromNode: '1', fromSlot: 1, toNode: '2', toSlot: 0 },
      { id: 'l3', fromNode: '1', fromSlot: 1, toNode: '3', toSlot: 0 },
      { id: 'l4', fromNode: '2', fromSlot: 0, toNode: '5', toSlot: 1 },
      { id: 'l5', fromNode: '3', fromSlot: 0, toNode: '5', toSlot: 2 },
      { id: 'l6', fromNode: '4', fromSlot: 0, toNode: '5', toSlot: 3 },
      { id: 'l7', fromNode: '5', fromSlot: 0, toNode: '6', toSlot: 0 },
      { id: 'l8', fromNode: '1', fromSlot: 2, toNode: '6', toSlot: 1 },
      { id: 'l9', fromNode: '6', fromSlot: 0, toNode: '10', toSlot: 0 },
      { id: 'l10', fromNode: '10', fromSlot: 0, toNode: '11', toSlot: 0 },
    ],
  },
  txt2img_hires: {
    id: 'txt2img_hires',
    name: 'Text → Image + HiRes Upscale',
    description: 'Two-pass pipeline: render base latent then upscale with HiRes img2img detail refinement.',
    nodes: [
      { id: '1', type: 'CheckpointLoaderSimple', x: 30, y: 60, values: { ckpt_name: 'Lykon/dreamshaper-8' } },
      { id: '2', type: 'CLIPTextEncode', x: 290, y: 30, values: { text: 'dramatic cyberpunk temple floating above clouds, glowing lanterns, ultra crisp detail' } },
      { id: '3', type: 'CLIPTextEncode', x: 290, y: 215, values: { text: 'blurry, lowres, watermark, deformed' } },
      { id: '4', type: 'EmptyLatentImage', x: 290, y: 400, values: { width: 768, height: 512, batch_size: 1 } },
      { id: '5', type: 'KSampler', x: 580, y: 120, values: { seed: 42, steps: 22, cfg: 7, sampler_name: 'dpmpp_2m', scheduler: 'karras', denoise: 1 } },
      { id: '6', type: 'VAEDecode', x: 850, y: 140, values: {} },
      { id: '12', type: 'ImageScale', x: 1060, y: 140, values: { width: 1280, height: 720, upscale_method: 'lanczos', hires_denoise: 0.35 } },
      { id: '7', type: 'SaveImage', x: 1310, y: 140, values: { filename_prefix: 'yogatik_hires' } },
    ],
    links: [
      { id: 'l1', fromNode: '1', fromSlot: 0, toNode: '5', toSlot: 0 },
      { id: 'l2', fromNode: '1', fromSlot: 1, toNode: '2', toSlot: 0 },
      { id: 'l3', fromNode: '1', fromSlot: 1, toNode: '3', toSlot: 0 },
      { id: 'l4', fromNode: '2', fromSlot: 0, toNode: '5', toSlot: 1 },
      { id: 'l5', fromNode: '3', fromSlot: 0, toNode: '5', toSlot: 2 },
      { id: 'l6', fromNode: '4', fromSlot: 0, toNode: '5', toSlot: 3 },
      { id: 'l7', fromNode: '5', fromSlot: 0, toNode: '6', toSlot: 0 },
      { id: 'l8', fromNode: '1', fromSlot: 2, toNode: '6', toSlot: 1 },
      { id: 'l9', fromNode: '6', fromSlot: 0, toNode: '12', toSlot: 0 },
      { id: 'l10', fromNode: '12', fromSlot: 0, toNode: '7', toSlot: 0 },
    ],
  },
  inpaint: {
    id: 'inpaint',
    name: 'Inpaint / Selective Edit (Mask)',
    description: 'Paint a white mask over part of an image and regenerate only the masked region.',
    nodes: [
      { id: '1', type: 'CheckpointLoaderSimple', x: 30, y: 40, values: { ckpt_name: 'Lykon/dreamshaper-8' } },
      { id: '8', type: 'LoadImage', x: 30, y: 270, values: { image: '' } },
      { id: '13', type: 'InpaintMask', x: 290, y: 290, values: { mask: '' } },
      { id: '9', type: 'VAEEncode', x: 560, y: 310, values: {} },
      { id: '2', type: 'CLIPTextEncode', x: 290, y: 20, values: { text: 'golden glowing visor helmet, intricate sci-fi reflections, crisp detail' } },
      { id: '3', type: 'CLIPTextEncode', x: 290, y: 155, values: { text: 'blurry, seam, distorted, watermark' } },
      { id: '5', type: 'KSampler', x: 830, y: 120, values: { seed: 42, control_after_generate: 'randomize', steps: 24, cfg: 7, sampler_name: 'dpmpp_2m', scheduler: 'karras', denoise: 0.85 } },
      { id: '6', type: 'VAEDecode', x: 1100, y: 140, values: {} },
      { id: '7', type: 'SaveImage', x: 1330, y: 140, values: { filename_prefix: 'yogatik_inpaint' } },
    ],
    links: [
      { id: 'l1', fromNode: '1', fromSlot: 0, toNode: '5', toSlot: 0 },
      { id: 'l2', fromNode: '1', fromSlot: 1, toNode: '2', toSlot: 0 },
      { id: 'l3', fromNode: '1', fromSlot: 1, toNode: '3', toSlot: 0 },
      { id: 'l4', fromNode: '8', fromSlot: 0, toNode: '13', toSlot: 0 },
      { id: 'l5', fromNode: '13', fromSlot: 0, toNode: '9', toSlot: 0 },
      { id: 'l6', fromNode: '1', fromSlot: 2, toNode: '9', toSlot: 1 },
      { id: 'l7', fromNode: '13', fromSlot: 1, toNode: '9', toSlot: 2 },
      { id: 'l8', fromNode: '2', fromSlot: 0, toNode: '5', toSlot: 1 },
      { id: 'l9', fromNode: '3', fromSlot: 0, toNode: '5', toSlot: 2 },
      { id: 'l10', fromNode: '9', fromSlot: 0, toNode: '5', toSlot: 3 },
      { id: 'l11', fromNode: '5', fromSlot: 0, toNode: '6', toSlot: 0 },
      { id: 'l12', fromNode: '1', fromSlot: 2, toNode: '6', toSlot: 1 },
      { id: 'l13', fromNode: '6', fromSlot: 0, toNode: '7', toSlot: 0 },
    ],
  },
}

const bridge = () => (typeof window !== 'undefined' ? window.__YOGATIK_DIFFUSION__ : null)

export function isDesktopWithLocalDiffusion() {
  return !!bridge()
}

export async function localDiffusionStatus() {
  const b = bridge()
  const empty = {
    builtIn: false,
    running: false,
    runtimeReady: false,
    venvReady: false,
    checkpoints: [],
    diffusersModels: [],
    loras: [],
    videoModels: [],
    presets: LOCAL_DIFFUSION_PRESETS,
    samplers: SAMPLERS,
    schedulers: SCHEDULERS,
  }
  if (!b) return empty
  try { return await b.status() } catch { return empty }
}

export async function installLocalDiffusionRuntime() {
  const b = bridge()
  if (!b) return { ok: false, error: 'Built-in PyTorch/Diffusers runtime requires the Yogatik desktop app.' }
  return b.installRuntime()
}

export async function startLocalDiffusion() {
  const b = bridge()
  if (!b) return { ok: false, error: 'Built-in PyTorch/Diffusers runtime requires the Yogatik desktop app.' }
  return b.start()
}

export async function cancelLocalDiffusion() {
  const b = bridge()
  if (!b) return { ok: false }
  return b.cancel()
}

export async function addLocalModelsDir(dir) {
  const b = bridge()
  if (!b) return { ok: false, error: 'Desktop app required.' }
  return b.addModelsDir(dir)
}

export async function removeLocalModelsDir(dir) {
  const b = bridge()
  if (!b) return { ok: false, error: 'Desktop app required.' }
  return typeof b.removeModelsDir === 'function' ? b.removeModelsDir(dir) : { ok: false }
}

const CUSTOM_WF_KEY = 'yogatik_custom_node_workflows_v1'

export function getSavedNodeWorkflows() {
  try {
    const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(CUSTOM_WF_KEY) : null
    const parsed = raw ? JSON.parse(raw) : {}
    return parsed && typeof parsed === 'object' ? parsed : {}
  } catch {
    return {}
  }
}

export function saveCustomNodeWorkflow(name, graph) {
  const cleanName = String(name || '').trim()
  if (!cleanName || !graph) return null
  const id = `custom_${cleanName.toLowerCase().replace(/[^a-z0-9]+/g, '_')}`
  const existing = getSavedNodeWorkflows()
  existing[id] = { id, name: cleanName, nodes: graph.nodes || [], links: graph.links || [], updatedAt: Date.now() }
  try {
    if (typeof localStorage !== 'undefined') localStorage.setItem(CUSTOM_WF_KEY, JSON.stringify(existing))
  } catch {}
  return existing[id]
}

export function deleteCustomNodeWorkflow(id) {
  const existing = getSavedNodeWorkflows()
  delete existing[id]
  try {
    if (typeof localStorage !== 'undefined') localStorage.setItem(CUSTOM_WF_KEY, JSON.stringify(existing))
  } catch {}
  return existing
}

export async function downloadLocalDiffusionModel(repo) {
  const b = bridge()
  if (!b) return { success: false, error: 'Desktop app required.' }
  return b.downloadModel(repo)
}

export async function generateBuiltInDiffusionImage(args) {
  const b = bridge()
  if (!b) return { success: false, error: 'Built-in local diffusion engine requires the Yogatik desktop app.' }
  return b.generateImage(args)
}

export async function generateBuiltInDiffusionVideo(args) {
  const b = bridge()
  if (!b) return { success: false, error: 'Built-in local diffusion engine requires the Yogatik desktop app.' }
  try {
    return await b.generateVideo(args)
  } catch (error) {
    const detail = error?.message || String(error)
    return {
      success: false,
      error: `Yogatik Local Diffusion video request failed: ${detail}. Check the local engine status and try again.`,
    }
  }
}

export function onLocalDiffusionProgress(cb) {
  const b = bridge()
  if (!b) return () => {}
  return b.onProgress(cb)
}

export function canvasToLocalGraph(canvas = {}) {
  const nodes = Array.isArray(canvas.nodes) ? canvas.nodes : []
  const links = Array.isArray(canvas.links) ? canvas.links : []
  const graph = {}
  for (const node of nodes) {
    if (!node || !node.id || !node.type) continue
    const spec = NODE_CATALOG[node.type]
    const inputs = {}
    if (spec?.fields) {
      for (const f of spec.fields) {
        inputs[f.key] = node.values && f.key in node.values ? node.values[f.key] : f.default
      }
    } else if (node.values && typeof node.values === 'object') {
      Object.assign(inputs, node.values)
    }
    if (spec?.inputs) {
      spec.inputs.forEach((slot, idx) => {
        const match = links.find(l => String(l.toNode) === String(node.id) && Number(l.toSlot) === idx)
        if (match) inputs[slot.name] = [String(match.fromNode), Number(match.fromSlot) || 0]
      })
    }
    graph[String(node.id)] = { class_type: node.type, inputs }
  }
  return graph
}

function base64ToBlob(base64, mime = 'application/octet-stream') {
  const clean = base64.includes(',') && base64.startsWith('data:') ? base64.split(',', 1)[1] : base64
  const bin = atob(clean)
  const bytes = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
  return new Blob([bytes], { type: mime })
}

/**
 * Fallback DAG evaluator for Web / non-GPU devices using Yogatik's built-in
 * online image generator (`imageGenTool`) and WebCodecs video compositor (`videoRenderTool`).
 */
async function executeWorkflowOnline(api, onProgress) {
  const [{ imageGenTool }, { videoRenderTool }] = await Promise.all([
    import('./tools/imageGen'),
    import('./tools/videoRender'),
  ])

  const resolved = {}
  const outputs = []

  const evalNode = async (nid) => {
    nid = String(nid)
    if (nid in resolved) return resolved[nid]
    const node = api[nid]
    if (!node) throw new Error(`Missing node ${nid}`)
    const ctype = node.class_type
    const raw = node.inputs || {}
    onProgress?.({ active_node: nid, phase: 'running', message: `Running ${ctype}…` })

    const val = async (k, def) => {
      const v = k in raw ? raw[k] : def
      if (Array.isArray(v) && v.length >= 2 && api[String(v[0])]) {
        const upstream = await evalNode(String(v[0]))
        const slot = Number(v[1]) || 0
        return Array.isArray(upstream) ? upstream[slot] : upstream
      }
      return v
    }

    let out
    if (ctype === 'CheckpointLoaderSimple' || ctype === 'LoraLoader') {
      const upstreamModel = ctype === 'LoraLoader' ? await val('model', {}) : null
      const ckpt = String(await val('ckpt_name', upstreamModel?.ckpt || 'flux'))
      const loraName = ctype === 'LoraLoader' ? String(await val('lora_name', '')).trim() : ''
      const style = /anime|animagine/i.test(`${ckpt} ${loraName}`) ? 'anime' : (upstreamModel?.style || 'photorealistic')
      out = [{ style, ckpt, lora: loraName || upstreamModel?.lora || '' }, { style }, { style }]
    } else if (ctype === 'CLIPTextEncode') {
      out = String(await val('text', ''))
    } else if (ctype === 'EmptyLatentImage') {
      out = { width: Number(await val('width', 1024)), height: Number(await val('height', 768)) }
    } else if (ctype === 'LoadImage') {
      const img = await val('image', '')
      out = { init_image: typeof img === 'string' ? img : '' }
    } else if (ctype === 'InpaintMask') {
      const img = await val('image', {})
      const mask = String(await val('mask', '') || '')
      out = [img, mask]
    } else if (ctype === 'VAEEncode') {
      const pix = await val('pixels', {})
      const mask = await val('mask', '')
      out = {
        init_image: pix?.init_image || pix?.url || pix?.image_url || '',
        mask: typeof mask === 'string' && mask ? mask : (pix?.mask || ''),
      }
    } else if (ctype === 'KSampler') {
      const model = await val('model', {})
      const posRaw = String(await val('positive', 'cinematic scene'))
      const pos = model?.lora ? `${posRaw}, ${model.lora}` : posRaw
      const neg = String(await val('negative', ''))
      const lat = await val('latent_image', { width: 1024, height: 768 })
      const seed = Number(await val('seed', 42))
      const denoise = Number(await val('denoise', 1))
      const res = await imageGenTool.execute({
        prompt: pos,
        negative: neg || undefined,
        width: lat?.width || 1024,
        height: lat?.height || 768,
        seed,
        style: model?.style || 'photorealistic',
        init_image: lat?.init_image || undefined,
        mask: lat?.mask || undefined,
        strength: lat?.init_image ? denoise : undefined,
      })
      if (!res.success) throw new Error(res.error || 'Online image generation failed')
      out = { type: 'image', url: res.display_url, image_url: res.image_url, prompt: pos, negative: neg, style: model?.style || 'photorealistic', width: lat?.width || 1024, height: lat?.height || 768, seed }
    } else if (ctype === 'VAEDecode') {
      out = await val('samples', {})
    } else if (ctype === 'ImageScale') {
      const src = await val('image', {})
      const tw = Number(await val('width', src?.width || 1280))
      const th = Number(await val('height', src?.height || 720))
      const hires = Number(await val('hires_denoise', 0) || 0)
      if (hires > 0 && src?.prompt) {
        const ref = await imageGenTool.execute({
          prompt: src.prompt,
          negative: src.negative || undefined,
          width: tw,
          height: th,
          seed: src.seed,
          style: src.style || 'photorealistic',
          init_image: src.image_url || src.url || undefined,
          strength: hires,
        })
        out = ref.success ? { ...src, url: ref.display_url, image_url: ref.image_url, width: tw, height: th } : { ...src, width: tw, height: th }
      } else {
        out = { ...src, width: tw, height: th }
      }
    } else if (ctype === 'SVD_img2vid_Conditioning') {
      const img = await val('init_image', {})
      const width = Number(await val('width', 1280))
      const height = Number(await val('height', 720))
      const frames = Number(await val('video_frames', 30))
      const fps = Number(await val('fps', 10))
      const duration = Math.max(2.5, Math.min(10, frames / Math.max(1, fps)))
      const res = await videoRenderTool.execute({
        width,
        height,
        fps: 30,
        motion_provider: 'builtin',
        scenes: [{ type: 'image', image_url: img?.url || img?.image_url, duration, motion: 'in' }],
      }, { onProgress: (msg) => onProgress?.({ active_node: nid, phase: 'rendering', message: msg }) })
      if (!res.success) throw new Error(res.error || 'Video render failed')
      out = { type: 'video', url: res.video_url, media_id: res.media_id, filename: res.filename, mime: res.mime, width, height, fps: res.fps }
    } else if (ctype === 'WanVideoGenerator') {
      const pos = String(await val('positive', 'cinematic scene'))
      const width = Number(await val('width', 1280))
      const height = Number(await val('height', 720))
      const frames = Number(await val('video_frames', 90))
      const fps = Number(await val('fps', 30))
      const duration = Math.max(3, Math.min(10, frames / Math.max(1, fps)))
      const res = await videoRenderTool.execute({
        width,
        height,
        fps: 30,
        motion_provider: 'builtin',
        scenes: [{ type: 'animation', motion_prompt: pos, duration, motion: 'in' }],
      }, { onProgress: (msg) => onProgress?.({ active_node: nid, phase: 'rendering', message: msg }) })
      if (!res.success) throw new Error(res.error || 'Video render failed')
      out = { type: 'video', url: res.video_url, media_id: res.media_id, filename: res.filename, mime: res.mime, width, height, fps: res.fps }
    } else if (ctype === 'SaveImage') {
      const img = await val('images', {})
      if (img?.url) outputs.push({ nodeId: nid, type: 'image', url: img.url, mime: 'image/png', filename: `${await val('filename_prefix', 'yogatik')}.png`, seed: img.seed })
      out = img
    } else if (ctype === 'SaveVideo') {
      const vid = await val('video', {})
      if (vid?.url) outputs.push({ nodeId: nid, type: 'video', url: vid.url, media_id: vid.media_id, mime: vid.mime || 'video/mp4', filename: vid.filename || 'yogatik.mp4', fps: vid.fps })
      out = vid
    } else {
      out = {}
    }

    resolved[nid] = out
    return out
  }

  const sinks = Object.entries(api).filter(([, n]) => ['SaveImage', 'SaveVideo'].includes(n.class_type)).map(([id]) => id)
  for (const sid of (sinks.length ? sinks : Object.keys(api))) {
    await evalNode(sid)
  }
  onProgress?.({ active_node: null, phase: 'idle', percent: 100, message: 'Completed via Yogatik built-in engine' })
  return { success: true, engine: 'yogatik-online', outputs }
}

/**
 * Return a copy of `canvas` with sampler/video seeds updated according to each
 * node's `control_after_generate` setting (`randomize`, `increment`, or `fixed`).
 */
export function stepWorkflowSeeds(canvas, stepOffset = 1) {
  if (!canvas || !Array.isArray(canvas.nodes)) return canvas
  return {
    ...canvas,
    nodes: canvas.nodes.map(node => {
      if (!node?.values || typeof node.values.seed !== 'number') return node
      const mode = node.values.control_after_generate || 'randomize'
      let nextSeed = node.values.seed
      if (mode === 'randomize') nextSeed = Math.floor(Math.random() * 4294967295)
      else if (mode === 'increment') nextSeed = (Number(node.values.seed) + stepOffset) % 4294967295
      return { ...node, values: { ...node.values, seed: nextSeed } }
    }),
  }
}

/**
 * Execute a Visual Node Studio canvas graph across:
 *   - 'auto': Built-in local PyTorch/Diffusers if ready -> Yogatik Online/WebCodecs
 *   - 'local': Built-in local PyTorch/Diffusers inside Yogatik Desktop
 *   - 'online': Built-in Pollinations + WebCodecs video composer (zero install, works on Web & Desktop)
 */
export async function executeNodeWorkflow({ canvas, workflow, engine = 'auto', onProgress } = {}) {
  const graph = canvas ? canvasToLocalGraph(canvas) : workflow
  if (!graph || !Object.keys(graph).length) {
    return { success: false, error: 'Workflow has no nodes to run.' }
  }

  let selected = engine
  if (selected === 'auto') {
    const local = await localDiffusionStatus()
    if (local.runtimeReady) selected = 'local'
    else selected = 'online'
  }

  if (selected === 'local') {
    const b = bridge()
    if (!b) return { success: false, error: 'Built-in PyTorch/Diffusers engine is only available in the Yogatik desktop app.' }
    const unsub = onLocalDiffusionProgress((p) => onProgress?.(p))
    try {
      const res = await b.executeWorkflow({ workflow: graph })
      if (!res?.success) return { success: false, error: res?.error || 'Local diffusion workflow failed.' }
      const hydrated = []
      for (const item of res.outputs || []) {
        const mime = item.mime || (item.type === 'video' ? 'video/mp4' : 'image/png')
        const blob = base64ToBlob(item.data, mime)
        let media_id = null
        try { media_id = await saveMedia({ blob, mime, filename: item.filename || `yogatik_${Date.now()}` }) } catch {}
        hydrated.push({
          ...item,
          media_id,
          url: URL.createObjectURL(blob),
          bytes: blob.size,
        })
      }
      return { success: true, engine: 'yogatik-local-diffusers', outputs: hydrated, prompt_id: res.prompt_id }
    } finally {
      unsub()
    }
  }

  return executeWorkflowOnline(graph, onProgress)
}
