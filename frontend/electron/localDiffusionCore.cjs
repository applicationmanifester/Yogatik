// localDiffusionCore.cjs — PURE (no electron/fs/network) core definitions,
// model catalog, VRAM planner, and bidirectional node-graph compiler for
// Yogatik's built-in Python PyTorch + Diffusers engine AND Visual Node Studio.

const SAMPLERS = [
  'dpmpp_2m',
  'euler',
  'euler_ancestral',
  'ddim',
  'uni_pc',
  'lcm',
]

const SCHEDULERS = [
  'karras',
  'normal',
  'simple',
  'sgm_uniform',
]

/**
 * Curated open-weights HuggingFace presets that Yogatik can download and run
 * directly inside its managed PyTorch/Diffusers runtime.
 */
const LOCAL_DIFFUSION_PRESETS = [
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
    description: 'Fast, crisp general-purpose photorealistic & illustration model ideal for 4 GB+ GPUs.',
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
    style: 'anime',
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
    baseRepo: 'Lykon/dreamshaper-8',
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
    baseRepo: 'Lykon/dreamshaper-8',
    kind: 'text2vid',
    family: 'animatediff',
    vramMinGb: 4,
    defaultSteps: 16,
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
    id: 'yogatik-ltx2-moe',
    name: 'Yogatik LTX-2 (Experimental Video Profile)',
    repo: 'Lightricks/LTX-2',
    kind: 'text2vid',
    family: 'ltx2_moe',
    vramMinGb: 6,
    defaultSteps: 8,
    defaultCfg: 3.0,
    defaultWidth: 896,
    defaultHeight: 512,
    defaultFrames: 97,
    defaultFps: 24,
    sizeHint: 'Full model; substantial disk, RAM, and GPU resources required',
    description: 'Experimental Diffusers LTX-2 video profile. The current exporter writes video frames to MP4; native LTX-2 audio is not included.',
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
]

const PORT_COLORS = {
  MODEL: '#38bdf8',
  CLIP: '#facc15',
  VAE: '#f472b6',
  CONDITIONING: '#fb923c',
  LATENT: '#c084fc',
  IMAGE: '#4ade80',
  VIDEO: '#2dd4bf',
  MASK: '#f87171',
}

/**
 * Node definitions for Yogatik's Visual Node Workflow Studio & DAG Executor.
 * Provides a visual node graph for Yogatik's built-in PyTorch/Diffusers
 * backend and online AI fallback.
 */
const NODE_CATALOG = {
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
    inputs: [
      { name: 'clip', type: 'CLIP' },
    ],
    outputs: [
      { name: 'CONDITIONING', type: 'CONDITIONING' },
    ],
    fields: [
      { key: 'text', label: 'Prompt', type: 'textarea', default: 'cinematic mountain sunrise, ultra detailed, dramatic lighting' },
    ],
  },
  EmptyLatentImage: {
    type: 'EmptyLatentImage',
    title: 'Empty Latent / Canvas Size',
    category: 'latent',
    inputs: [],
    outputs: [
      { name: 'LATENT', type: 'LATENT' },
    ],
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
    outputs: [
      { name: 'IMAGE', type: 'IMAGE' },
    ],
    fields: [
      { key: 'image', label: 'Source Image URL / Data', type: 'image', default: '' },
    ],
  },
  InpaintMask: {
    type: 'InpaintMask',
    title: 'Inpaint Mask Painter',
    category: 'image',
    inputs: [
      { name: 'image', type: 'IMAGE' },
    ],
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
    outputs: [
      { name: 'LATENT', type: 'LATENT' },
    ],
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
    outputs: [
      { name: 'LATENT', type: 'LATENT' },
    ],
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
    outputs: [
      { name: 'IMAGE', type: 'IMAGE' },
    ],
    fields: [],
  },
  ImageScale: {
    type: 'ImageScale',
    title: 'Upscale / Resize Image',
    category: 'image',
    inputs: [
      { name: 'image', type: 'IMAGE' },
    ],
    outputs: [
      { name: 'IMAGE', type: 'IMAGE' },
    ],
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
    inputs: [
      { name: 'init_image', type: 'IMAGE' },
    ],
    outputs: [
      { name: 'VIDEO', type: 'VIDEO' },
    ],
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
    outputs: [
      { name: 'VIDEO', type: 'VIDEO' },
    ],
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
    inputs: [
      { name: 'images', type: 'IMAGE' },
    ],
    outputs: [],
    fields: [
      { key: 'filename_prefix', label: 'Filename Prefix', type: 'text', default: 'yogatik_img' },
    ],
  },
  SaveVideo: {
    type: 'SaveVideo',
    title: 'Preview & Export Video (MP4)',
    category: 'output',
    inputs: [
      { name: 'video', type: 'VIDEO' },
    ],
    outputs: [],
    fields: [
      { key: 'filename_prefix', label: 'Filename Prefix', type: 'text', default: 'yogatik_vid' },
      { key: 'fps', label: 'Export FPS', type: 'number', min: 1, max: 60, step: 1, default: 30 },
    ],
  },
}

/**
 * Ready-to-run Visual Workflow Studio graphs. Each matches the visual node
 * schema and compiles cleanly to an executable API graph.
 */
const WORKFLOW_PRESETS = {
  txt2img: {
    id: 'txt2img',
    name: 'Text → Image (txt2img)',
    description: 'Standard local or online diffusion image pipeline with positive/negative prompts & KSampler.',
    nodes: [
      { id: '1', type: 'CheckpointLoaderSimple', x: 40, y: 60, values: { ckpt_name: 'Lykon/dreamshaper-8' } },
      { id: '2', type: 'CLIPTextEncode', x: 310, y: 30, values: { text: 'cinematic portrait of an astronaut exploring a glowing bioluminescent forest, dramatic volumetric rays, 8k' } },
      { id: '3', type: 'CLIPTextEncode', x: 310, y: 210, values: { text: 'blurry, low quality, deformed, watermark, text' } },
      { id: '4', type: 'EmptyLatentImage', x: 310, y: 390, values: { width: 768, height: 768, batch_size: 1 } },
      { id: '5', type: 'KSampler', x: 610, y: 120, values: { seed: 42, steps: 24, cfg: 7, sampler_name: 'dpmpp_2m', scheduler: 'karras', denoise: 1 } },
      { id: '6', type: 'VAEDecode', x: 890, y: 140, values: {} },
      { id: '7', type: 'SaveImage', x: 1130, y: 140, values: { filename_prefix: 'yogatik_txt2img' } },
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
    name: 'Image → Image (Remix / Style Transfer)',
    description: 'Re-imagine an uploaded reference image using denoise strength and prompt guidance.',
    nodes: [
      { id: '1', type: 'CheckpointLoaderSimple', x: 40, y: 50, values: { ckpt_name: 'Lykon/dreamshaper-8' } },
      { id: '8', type: 'LoadImage', x: 40, y: 310, values: { image: '' } },
      { id: '9', type: 'VAEEncode', x: 310, y: 340, values: {} },
      { id: '2', type: 'CLIPTextEncode', x: 310, y: 30, values: { text: 'cyberpunk neon night, rain reflections, crisp cinematic lighting' } },
      { id: '3', type: 'CLIPTextEncode', x: 310, y: 190, values: { text: 'blurry, artifacts, distorted' } },
      { id: '5', type: 'KSampler', x: 610, y: 120, values: { seed: 108, steps: 22, cfg: 7, sampler_name: 'dpmpp_2m', scheduler: 'karras', denoise: 0.65 } },
      { id: '6', type: 'VAEDecode', x: 890, y: 140, values: {} },
      { id: '7', type: 'SaveImage', x: 1130, y: 140, values: { filename_prefix: 'yogatik_img2img' } },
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
    name: 'Text → Video (AnimateDiff / Wan 2.1)',
    description: 'Generate temporal video clips directly from positive & negative prompts.',
    nodes: [
      { id: '1', type: 'CheckpointLoaderSimple', x: 40, y: 60, values: { ckpt_name: 'Lykon/dreamshaper-8' } },
      { id: '2', type: 'CLIPTextEncode', x: 310, y: 40, values: { text: 'a serene fox walking across mossy stones in a misty bamboo forest, soft morning sunbeams, camera dolly forward' } },
      { id: '3', type: 'CLIPTextEncode', x: 310, y: 220, values: { text: 'static, flicker, blurry, deformed, watermark' } },
      { id: '10', type: 'WanVideoGenerator', x: 610, y: 80, values: { video_model: 'guoyww/animatediff-motion-adapter-v1-5-3', width: 512, height: 512, video_frames: 16, fps: 8, steps: 16, cfg: 7.5, seed: 42 } },
      { id: '11', type: 'SaveVideo', x: 920, y: 110, values: { filename_prefix: 'yogatik_txt2vid', fps: 30 } },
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
    name: 'Yogatik LTX-2 (Experimental Video Profile)',
    description: 'Experimental LTX-2 Diffusers video profile. The current exporter writes video frames to MP4; native LTX-2 audio is not included.',
    nodes: [
      { id: '1', type: 'CheckpointLoaderSimple', x: 40, y: 60, values: { ckpt_name: 'Lightricks/LTX-2' } },
      { id: '2', type: 'CLIPTextEncode', x: 310, y: 40, values: { text: 'cinematic wide drone shot gliding through bioluminescent mountain mist at dawn, volumetric sunbeams, natural ambient wind' } },
      { id: '3', type: 'CLIPTextEncode', x: 310, y: 220, values: { text: 'static, flicker, blurry, deformed, watermark' } },
      { id: '10', type: 'WanVideoGenerator', x: 610, y: 80, values: { video_model: 'Lightricks/LTX-2', width: 896, height: 512, video_frames: 97, fps: 24, steps: 6, cfg: 3.0, seed: 42 } },
      { id: '11', type: 'SaveVideo', x: 920, y: 110, values: { filename_prefix: 'yogatik_ltx2_moe', fps: 24 } },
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
    name: 'Generate Image → Animate Video (txt2img + SVD)',
    description: 'Two-stage local diffusion pipeline: generate a crisp still keyframe, then animate it into video.',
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
      { id: 'l10', fromNode: '6', fromSlot: 0, toNode: '10', toSlot: 0 },
      { id: 'l11', fromNode: '10', fromSlot: 0, toNode: '11', toSlot: 0 },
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
    name: 'Inpaint / Selective Edit (Brush Mask)',
    description: 'Load an image, paint a white mask over objects to replace or edit, and regenerate only the masked area.',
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

/**
 * Compute VRAM-safe runtime hints for PyTorch / Diffusers given detected VRAM.
 * Ensures 4 GB GPUs (e.g. GTX 1650) stay within memory bounds via CPU offload
 * and VAE tiling instead of crashing with CUDA OOM.
 */
function resolveVramProfile(vramBytes = 0, task = 'image') {
  const gb = Number(vramBytes) > 0 ? Number(vramBytes) / (1024 ** 3) : 0
  if (!gb) {
    return {
      profile: 'cpu',
      dtype: 'float32',
      cpuOffload: false,
      sequentialOffload: false,
      vaeTiling: true,
      attentionSlicing: true,
      maxWidth: task === 'image' ? 768 : 512,
      maxHeight: task === 'image' ? 768 : 320,
      maxFrames: 16,
    }
  }
  if (gb < 6) {
    return {
      profile: 'low-vram',
      dtype: 'float16',
      cpuOffload: true,
      sequentialOffload: task !== 'image',
      vaeTiling: true,
      attentionSlicing: true,
      maxWidth: task === 'image' ? 768 : 512,
      maxHeight: task === 'image' ? 768 : 320,
      maxFrames: 16,
    }
  }
  if (gb < 10) {
    return {
      profile: 'balanced',
      dtype: 'float16',
      cpuOffload: true,
      sequentialOffload: false,
      vaeTiling: true,
      attentionSlicing: true,
      maxWidth: task === 'image' ? 1024 : 768,
      maxHeight: task === 'image' ? 1024 : 448,
      maxFrames: 49,
    }
  }
  return {
    profile: 'high-vram',
    dtype: 'bfloat16',
    cpuOffload: false,
    sequentialOffload: false,
    vaeTiling: false,
    attentionSlicing: false,
    maxWidth: 1536,
    maxHeight: 1536,
    maxFrames: 121,
  }
}

/**
 * Compile a Visual Node Studio graph ({ nodes, links }) into the local
 * diffusion engine's executable node graph keyed by node ID.
 */
function canvasToLocalGraph(canvas = {}) {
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
        if (match) {
          inputs[slot.name] = [String(match.fromNode), Number(match.fromSlot) || 0]
        }
      })
    }

    graph[String(node.id)] = {
      class_type: node.type,
      inputs,
    }
  }

  return graph
}

module.exports = {
  SAMPLERS,
  SCHEDULERS,
  PORT_COLORS,
  LOCAL_DIFFUSION_PRESETS,
  NODE_CATALOG,
  WORKFLOW_PRESETS,
  resolveVramProfile,
  canvasToLocalGraph,
}
