// comfyWorkflows.cjs — builds ComfyUI /prompt API-format node graphs.
//
// PURE. No require('electron'), no fs, no network — same split as rootsCore.cjs
// and entitlementCore.cjs, and for the same reason: vitest cannot load a module
// that reaches for electron, so the graph-building logic (the part with actual
// branches worth pinning) lives here where a test can reach it directly.
//
// ── WHAT THESE COVER, AND WHAT THEY DO NOT ─────────────────────────────────
// Built-in graphs use nodes that ship in ComfyUI CORE (no custom nodes required):
//   txt2img  — CheckpointLoaderSimple → CLIPTextEncode(x2) → EmptyLatentImage
//              → KSampler → VAEDecode → SaveImage
//   img2vid  — ImageOnlyCheckpointLoader → SVD_img2vid_Conditioning → KSampler
//              → VAEDecode → SaveAnimatedWEBP
//   text2video — UNETLoader + dual text encoders → EmptyHunyuanLatentVideo
//                → temporal sampler → CreateVideo → SaveVideo MP4
// img2vid needs an SVD checkpoint (e.g. svd_xt.safetensors) already placed in
// ComfyUI's checkpoints folder, and animates a STILL IMAGE — it is not
// text-to-video. It also outputs an animated WEBP, not MP4: MP4 muxing in
// ComfyUI needs the VideoHelperSuite custom node, which is not assumed to be
// installed. Overstating either would be the same mistake video_render's own
// docstring warns against — say what the tool cannot do, not just what it can.

const DEFAULTS = {
  txt2img: {
    width: 1024, height: 1024, steps: 20, cfg: 7, sampler: 'euler', scheduler: 'normal',
    denoise: 1,
  },
  img2vid: {
    width: 1024, height: 576, videoFrames: 25, motionBucketId: 127, fps: 6, augLevel: 0,
    steps: 20, cfg: 2.5, sampler: 'euler', scheduler: 'karras', minCfg: 1,
  },
  textToVideo: {
    width: 848, height: 480, videoFrames: 73, fps: 24, shift: 7, guidance: 6,
    steps: 20, sampler: 'euler', scheduler: 'simple',
  },
  hunyuan15: {
    width: 1280, height: 720, videoFrames: 121, fps: 24, shift: 7, guidance: 6,
    steps: 20, sampler: 'euler', scheduler: 'simple',
  },
  animeTxt2Img: {
    width: 832, height: 1216, steps: 30, cfg: 7, sampler: 'euler_ancestral', scheduler: 'karras',
    denoise: 1,
    negativePrompt: 'lowres, bad anatomy, bad hands, text, error, missing fingers,' +
      ' extra digit, fewer digits, cropped, worst quality, low quality,' +
      ' normal quality, jpeg artifacts, signature, watermark,' +
      ' username, blurry, bad feet',
  },
}

function randomSeed() {
  // ComfyUI seeds are unsigned 64-bit in principle; Number stays exact up to
  // 2^53, which is more entropy than any sampler actually uses.
  return Math.floor(Math.random() * 4294967295)
}

/**
 * Anime style preset presets — each maps to a checkpoint hint + style tweaks.
 * The caller should pick a matching checkpoint from comfyDaemon's status
 * (animeCheckpoints list) and pass it as opts.checkpoint.
 */
const ANIME_PRESETS = {
  anime_90s: {
    checkpointHint: 'Anything-V5 / Counterfeit-V3',
    stylePromptAddition: '90s anime style, cel shaded, retro aesthetic, film grain',
    negativePromptAddition: '3d render, cgi, modern digital art, western comic',
  },
  anime_modern: {
    checkpointHint: 'Animagine XL / MeinaMix',
    stylePromptAddition: 'modern anime style, detailed anime illustration, clean lineart',
    negativePromptAddition: '3d render, cgi, photorealistic',
  },
  manga_panel: {
    checkpointHint: 'Anything-V5 / Counterfeit-V3',
    stylePromptAddition: 'manga panel style, black and white line art, screentone,' +
      ' high contrast ink',
    negativePromptAddition: 'color, grayscale shading blurry',
  },
}

/**
 * Build a txt2img API-format graph. Returns { graph, outputNodeId } — the
 * caller polls /history for outputNodeId's `images[]`.
 */
function buildTxt2ImgGraph(opts = {}) {
  const o = { ...DEFAULTS.txt2img, ...opts }
  if (!o.checkpoint) throw new Error('checkpoint is required (see comfy:status for the installed list)')
  if (!o.prompt || !String(o.prompt).trim()) throw new Error('prompt is required')

  const width = Math.max(64, Math.min(2048, Math.round(Number(o.width) || DEFAULTS.txt2img.width)))
  const height = Math.max(64, Math.min(2048, Math.round(Number(o.height) || DEFAULTS.txt2img.height)))
  const steps = Math.max(1, Math.min(150, Math.round(Number(o.steps) || DEFAULTS.txt2img.steps)))
  const cfg = Math.max(0, Math.min(30, Number(o.cfg) || DEFAULTS.txt2img.cfg))
  const seed = Number.isFinite(o.seed) ? Math.max(0, Math.round(o.seed)) : randomSeed()

  const graph = {
    '1': { class_type: 'CheckpointLoaderSimple', inputs: { ckpt_name: o.checkpoint } },
    '2': { class_type: 'CLIPTextEncode', inputs: { text: String(o.prompt), clip: ['1', 1] } },
    '3': { class_type: 'CLIPTextEncode', inputs: { text: String(o.negative || ''), clip: ['1', 1] } },
    '4': { class_type: 'EmptyLatentImage', inputs: { width, height, batch_size: 1 } },
    '5': {
      class_type: 'KSampler',
      inputs: {
        seed, steps, cfg,
        sampler_name: o.sampler || DEFAULTS.txt2img.sampler,
        scheduler: o.scheduler || DEFAULTS.txt2img.scheduler,
        denoise: o.denoise ?? DEFAULTS.txt2img.denoise,
        model: ['1', 0], positive: ['2', 0], negative: ['3', 0], latent_image: ['4', 0],
      },
    },
    '6': { class_type: 'VAEDecode', inputs: { samples: ['5', 0], vae: ['1', 2] } },
    '7': {
      class_type: 'SaveImage',
      inputs: { images: ['6', 0], filename_prefix: 'yogatik' },
    },
  }

  return { graph, outputNodeId: '7', seed, width, height }
}

/**
 * Build an img2vid (Stable Video Diffusion) API-format graph. `imageName` is a
 * filename ComfyUI already has (uploaded via POST /upload/image first — the
 * caller's job, not this pure builder's).
 */
function buildImg2VidGraph(opts = {}) {
  const o = { ...DEFAULTS.img2vid, ...opts }
  if (!o.checkpoint) throw new Error('checkpoint is required (an SVD checkpoint, e.g. svd_xt.safetensors)')
  if (!o.imageName) throw new Error('imageName is required — upload the source image to ComfyUI first')

  const width = Math.max(64, Math.min(1280, Math.round(Number(o.width) || DEFAULTS.img2vid.width)))
  const height = Math.max(64, Math.min(1280, Math.round(Number(o.height) || DEFAULTS.img2vid.height)))
  const videoFrames = Math.max(2, Math.min(120, Math.round(Number(o.videoFrames) || DEFAULTS.img2vid.videoFrames)))
  const fps = Math.max(1, Math.min(30, Math.round(Number(o.fps) || DEFAULTS.img2vid.fps)))
  const motionBucketId = Math.max(1, Math.min(255, Math.round(Number(o.motionBucketId) || DEFAULTS.img2vid.motionBucketId)))
  const seed = Number.isFinite(o.seed) ? Math.max(0, Math.round(o.seed)) : randomSeed()

  const graph = {
    '1': { class_type: 'ImageOnlyCheckpointLoader', inputs: { ckpt_name: o.checkpoint } },
    '2': { class_type: 'LoadImage', inputs: { image: o.imageName } },
    '3': {
      class_type: 'SVD_img2vid_Conditioning',
      inputs: {
        width, height, video_frames: videoFrames, motion_bucket_id: motionBucketId,
        fps, augmentation_level: o.augLevel ?? DEFAULTS.img2vid.augLevel,
        clip_vision: ['1', 1], init_image: ['2', 0], vae: ['1', 2],
      },
    },
    '4': {
      class_type: 'KSampler',
      inputs: {
        seed,
        steps: Math.max(1, Math.min(100, Math.round(Number(o.steps) || DEFAULTS.img2vid.steps))),
        cfg: Math.max(0, Math.min(15, Number(o.cfg) || DEFAULTS.img2vid.cfg)),
        sampler_name: o.sampler || DEFAULTS.img2vid.sampler,
        scheduler: o.scheduler || DEFAULTS.img2vid.scheduler,
        denoise: 1,
        model: ['1', 0], positive: ['3', 0], negative: ['3', 1], latent_image: ['3', 2],
      },
    },
    '5': { class_type: 'VAEDecode', inputs: { samples: ['4', 0], vae: ['1', 2] } },
    '6': {
      class_type: 'SaveAnimatedWEBP',
      inputs: { images: ['5', 0], filename_prefix: 'yogatik', fps, lossless: false, quality: 90, method: 'default' },
    },
  }

  return { graph, outputNodeId: '6', seed, width, height, fps, videoFrames }
}

/** Build a native HunyuanVideo text-to-video graph (not a batch of stills). */
function buildTextToVideoGraph(opts = {}) {
  const isHunyuan15 = /hunyuan.*(?:1[._]?5|15)/i.test(opts.diffusionModel || '')
  const defaults = isHunyuan15 ? DEFAULTS.hunyuan15 : DEFAULTS.textToVideo
  const o = { ...defaults, ...opts }
  if (!o.diffusionModel || !o.clipL || !o.textEncoder || !o.vae) {
    throw new Error('diffusionModel, clipL, textEncoder, and vae are required HunyuanVideo model files')
  }
  if (!o.prompt || !String(o.prompt).trim()) throw new Error('prompt is required')

  const width = Math.max(256, Math.min(1280, Math.round(Number(o.width) || defaults.width)))
  const height = Math.max(256, Math.min(1280, Math.round(Number(o.height) || defaults.height)))
  const videoFrames = Math.max(9, Math.min(129, Math.round(Number(o.videoFrames) || defaults.videoFrames)))
  const fps = Math.max(1, Math.min(60, Math.round(Number(o.fps) || defaults.fps)))
  const shift = Math.max(0, Math.min(20, Number(o.shift ?? DEFAULTS.textToVideo.shift)))
  const guidance = Math.max(0, Math.min(20, Number(o.guidance ?? DEFAULTS.textToVideo.guidance)))
  const steps = Math.max(1, Math.min(100, Math.round(Number(o.steps) || DEFAULTS.textToVideo.steps)))
  const seed = Number.isFinite(o.seed) ? Math.max(0, Math.round(o.seed)) : randomSeed()

  if (isHunyuan15) {
    const cfg = Math.max(0, Math.min(20, Number(o.guidance ?? DEFAULTS.hunyuan15.guidance)))
    const isImageToVideo = !!o.imageName
    if (isImageToVideo && !o.clipVisionModel) throw new Error('clipVisionModel is required for Hunyuan Video 1.5 image-to-video')
    const graph = {
      '1': { class_type: 'UNETLoader', inputs: { unet_name: o.diffusionModel, weight_dtype: o.weightDtype || 'default' } },
      '2': { class_type: 'DualCLIPLoader', inputs: { clip_name1: o.clipL, clip_name2: o.textEncoder, type: 'hunyuan_video_15', device: 'default' } },
      '3': { class_type: 'VAELoader', inputs: { vae_name: o.vae } },
      '4': { class_type: 'CLIPTextEncode', inputs: { text: String(o.prompt), clip: ['2', 0] } },
      '5': { class_type: 'CLIPTextEncode', inputs: { text: String(o.negativePrompt || ''), clip: ['2', 0] } },
      '6': { class_type: 'ModelSamplingSD3', inputs: { model: ['1', 0], shift } },
      '7': { class_type: 'CFGGuider', inputs: { model: ['6', 0], positive: [isImageToVideo ? '10' : '4', 0], negative: [isImageToVideo ? '10' : '5', 1], cfg } },
      '8': { class_type: 'RandomNoise', inputs: { noise_seed: seed } },
      '9': { class_type: 'KSamplerSelect', inputs: { sampler_name: o.sampler || DEFAULTS.hunyuan15.sampler } },
      '11': { class_type: 'BasicScheduler', inputs: { model: ['6', 0], scheduler: o.scheduler || DEFAULTS.hunyuan15.scheduler, steps, denoise: 1 } },
      '12': { class_type: 'SamplerCustomAdvanced', inputs: { noise: ['8', 0], guider: ['7', 0], sampler: ['9', 0], sigmas: ['11', 0], latent_image: [isImageToVideo ? '10' : '13', isImageToVideo ? 2 : 0] } },
      '14': { class_type: 'VAEDecode', inputs: { samples: ['12', 0], vae: ['3', 0] } },
      '15': { class_type: 'CreateVideo', inputs: { images: ['14', 0], fps } },
      '16': { class_type: 'SaveVideo', inputs: { video: ['15', 0], filename_prefix: 'yogatik_video', format: 'mp4', codec: 'h264' } },
    }
    if (isImageToVideo) {
      graph['10'] = { class_type: 'HunyuanVideo15ImageToVideo', inputs: {
        positive: ['4', 0], negative: ['5', 0], vae: ['3', 0], start_image: ['18', 0],
        clip_vision_output: ['19', 0], width, height, length: videoFrames, batch_size: 1,
      } }
      graph['17'] = { class_type: 'CLIPVisionLoader', inputs: { clip_name: o.clipVisionModel } }
      graph['18'] = { class_type: 'LoadImage', inputs: { image: o.imageName } }
      graph['19'] = { class_type: 'CLIPVisionEncode', inputs: { clip_vision: ['17', 0], image: ['18', 0], crop: 'center' } }
    } else {
      graph['13'] = { class_type: 'EmptyHunyuanVideo15Latent', inputs: { width, height, length: videoFrames, batch_size: 1 } }
    }
    return { graph, outputNodeId: '16', seed, width, height, fps, videoFrames, referenceConditioned: isImageToVideo }
  }

  const graph = {
    '1': { class_type: 'UNETLoader', inputs: { unet_name: o.diffusionModel, weight_dtype: o.weightDtype || 'default' } },
    '2': { class_type: 'DualCLIPLoader', inputs: { clip_name1: o.clipL, clip_name2: o.textEncoder, type: 'hunyuan_video', device: 'default' } },
    '3': { class_type: 'VAELoader', inputs: { vae_name: o.vae } },
    '4': { class_type: 'CLIPTextEncode', inputs: { text: String(o.prompt), clip: ['2', 0] } },
    '5': { class_type: 'FluxGuidance', inputs: { conditioning: ['4', 0], guidance } },
    '6': { class_type: 'ModelSamplingSD3', inputs: { model: ['1', 0], shift } },
    '7': { class_type: 'BasicGuider', inputs: { model: ['6', 0], conditioning: ['5', 0] } },
    '8': { class_type: 'RandomNoise', inputs: { noise_seed: seed } },
    '9': { class_type: 'KSamplerSelect', inputs: { sampler_name: o.sampler || DEFAULTS.textToVideo.sampler } },
    '10': { class_type: 'BasicScheduler', inputs: { model: ['6', 0], scheduler: o.scheduler || DEFAULTS.textToVideo.scheduler, steps, denoise: 1 } },
    '11': { class_type: 'EmptyHunyuanLatentVideo', inputs: { width, height, length: videoFrames, batch_size: 1 } },
    '12': { class_type: 'SamplerCustomAdvanced', inputs: { noise: ['8', 0], guider: ['7', 0], sampler: ['9', 0], sigmas: ['10', 0], latent_image: ['11', 0] } },
    '13': { class_type: 'VAEDecodeTiled', inputs: { samples: ['12', 0], vae: ['3', 0], tile_size: 256, overlap: 64, temporal_size: 64, temporal_overlap: 8 } },
    '14': { class_type: 'CreateVideo', inputs: { images: ['13', 0], fps } },
    '15': { class_type: 'SaveVideo', inputs: { video: ['14', 0], filename_prefix: 'yogatik_video', format: 'mp4', codec: 'h264' } },
  }

  return { graph, outputNodeId: '15', seed, width, height, fps, videoFrames }
}

/**
 * Build an MP4 mux graph using ComfyUI core SaveVideo (MP4 container) wrapping
 * decoded frames from an upstream VAEDecode node.
 */
function buildMp4MuxGraph(opts = {}) {
  const o = {
    width: opts.width ?? DEFAULTS.textToVideo.width,
    height: opts.height ?? DEFAULTS.textToVideo.height,
    fps: opts.fps ?? DEFAULTS.textToVideo.fps,
  }

  const graph = {
    '90': {
      class_type: 'SaveVideo',
      inputs: {
        images: ['5', 0],
        filename_prefix: 'yogatik_mp4',
        fps: o.fps,
      },
    },
  }

  return { graph, outputNodeId: '90', width: o.width, height: o.height, fps: o.fps }
}

/**
 * Build a txt2img graph tuned for anime styles. Uses animeTxt2Img defaults
 * and injects the anime negative prompt unless overridden.
 */
function buildAnimeTxt2ImgGraph(opts = {}) {
  const o = { ...DEFAULTS.txt2img, ...DEFAULTS.animeTxt2Img, ...opts }
  if (!o.checkpoint) throw new Error('checkpoint is required (see comfy:status for the installed list)')
  if (!o.prompt || !String(o.prompt).trim()) throw new Error('prompt is required')

  const width = Math.max(64, Math.min(2048, Math.round(Number(o.width) || DEFAULTS.animeTxt2Img.width)))
  const height = Math.max(64, Math.min(2048, Math.round(Number(o.height) || DEFAULTS.animeTxt2Img.height)))
  const steps = Math.max(1, Math.min(150, Math.round(Number(o.steps) || DEFAULTS.animeTxt2Img.steps)))
  const cfg = Math.max(0, Math.min(30, Number(o.cfg) || DEFAULTS.animeTxt2Img.cfg))
  const seed = Number.isFinite(o.seed) ? Math.max(0, Math.round(o.seed)) : randomSeed()

  const negativePrompt = [o.negativePrompt || DEFAULTS.animeTxt2Img.negativePrompt]
    .filter(Boolean).filter(Boolean).join(', ')

  const graph = {
    '1': { class_type: 'CheckpointLoaderSimple', inputs: { ckpt_name: o.checkpoint } },
    '2': { class_type: 'CLIPTextEncode', inputs: { text: String(o.prompt), clip: ['1', 1] } },
    '3': { class_type: 'CLIPTextEncode', inputs: { text: String(o.negative || negativePrompt), clip: ['1', 1] } },
    '4': { class_type: 'EmptyLatentImage', inputs: { width, height, batch_size: 1 } },
    '5': {
      class_type: 'KSampler',
      inputs: {
        seed, steps, cfg,
        sampler_name: o.sampler || DEFAULTS.animeTxt2Img.sampler,
        scheduler: o.scheduler || DEFAULTS.animeTxt2Img.scheduler,
        denoise: o.denoise ?? DEFAULTS.animeTxt2Img.denoise,
        model: ['1', 0], positive: ['2', 0], negative: ['3', 0], latent_image: ['4', 0],
      },
    },
    '6': { class_type: 'VAEDecode', inputs: { samples: ['5', 0], vae: ['1', 2] } },
    '7': {
      class_type: 'SaveImage',
      inputs: { images: ['6', 0], filename_prefix: 'yogatik_anime' },
    },
  }

  return { graph, outputNodeId: '7', seed, width, height }
}

/**
 * Pull the checkpoint / sampler / scheduler enums out of a raw GET /object_info
 * response. ComfyUI nests them as input.required.<field>[0] (an array whose
 * first element IS the enum list) — easy to misread as a value rather than a
 * list, which is why this is a named, tested function rather than inlined at
 * each call site.
 */
function parseObjectInfo(objectInfo) {
  const enumAt = (nodeClass, field) => {
    try {
      const arr = objectInfo?.[nodeClass]?.input?.required?.[field]?.[0]
      return Array.isArray(arr) ? arr : []
    } catch { return [] }
  }
  return {
    checkpoints: enumAt('CheckpointLoaderSimple', 'ckpt_name'),
    // SVD checkpoints are loaded through a DIFFERENT node with its own list —
    // conflating the two would offer an SD checkpoint where an SVD one is
    // required, and img2vid would fail opaquely mid-run instead of up front.
    svdCheckpoints: enumAt('ImageOnlyCheckpointLoader', 'ckpt_name'),
    videoModels: {
      diffusionModels: enumAt('UNETLoader', 'unet_name'),
      textEncoders1: enumAt('DualCLIPLoader', 'clip_name1'),
      textEncoders2: enumAt('DualCLIPLoader', 'clip_name2'),
      vaes: enumAt('VAELoader', 'vae_name'),
      clipVisionModels: enumAt('CLIPVisionLoader', 'clip_name'),
      hasHunyuanLatent: !!objectInfo?.EmptyHunyuanLatentVideo,
      hasHunyuan15Latent: !!objectInfo?.EmptyHunyuanVideo15Latent,
      hasHunyuan15ImageToVideo: !!objectInfo?.HunyuanVideo15ImageToVideo,
      hasClipVisionEncode: !!objectInfo?.CLIPVisionEncode,
      hasVideoSave: !!objectInfo?.SaveVideo,
      hasCreateVideo: !!objectInfo?.CreateVideo,
    },
    samplers: enumAt('KSampler', 'sampler_name'),
    schedulers: enumAt('KSampler', 'scheduler'),
  }
}

module.exports = {
  DEFAULTS,
  ANIME_PRESETS,
  buildTxt2ImgGraph,
  buildImg2VidGraph,
  buildTextToVideoGraph,
  buildMp4MuxGraph,
  buildAnimeTxt2ImgGraph,
  parseObjectInfo,
  randomSeed,
}
