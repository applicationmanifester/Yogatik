// comfyWorkflows.cjs is pure (no require('electron')), so it is required
// directly the same way entitlement.test.js reaches entitlementCore.cjs —
// createRequire is what lets a vitest ESM test load a CommonJS module.
// @vitest-environment node
import { describe, it, expect } from 'vitest'
import { createRequire } from 'module'
import { comfyStatusTool, comfyWorkflowTool, localTextVideoGenTool } from './localGen'

const require_ = createRequire(import.meta.url)
const wf = require_('../../electron/comfyWorkflows.cjs')

describe('buildTxt2ImgGraph', () => {
  it('requires a checkpoint and a prompt', () => {
    expect(() => wf.buildTxt2ImgGraph({ prompt: 'a cat' })).toThrow(/checkpoint/)
    expect(() => wf.buildTxt2ImgGraph({ checkpoint: 'sdxl.safetensors' })).toThrow(/prompt/)
  })

  it('wires the core node graph: checkpoint → clip x2 → latent → sampler → decode → save', () => {
    const { graph, outputNodeId } = wf.buildTxt2ImgGraph({
      checkpoint: 'sdxl.safetensors', prompt: 'a fox', negative: 'blurry',
    })
    expect(graph['1'].class_type).toBe('CheckpointLoaderSimple')
    expect(graph['1'].inputs.ckpt_name).toBe('sdxl.safetensors')
    expect(graph['2'].inputs.text).toBe('a fox')
    expect(graph['3'].inputs.text).toBe('blurry')
    // KSampler must reference the positive/negative encodes and the checkpoint's
    // own model/vae outputs, not swap them — a swapped positive/negative link
    // would compile fine and produce a wrong, hard-to-diagnose image.
    expect(graph['5'].inputs.positive).toEqual(['2', 0])
    expect(graph['5'].inputs.negative).toEqual(['3', 0])
    expect(graph['5'].inputs.model).toEqual(['1', 0])
    expect(graph['6'].inputs.vae).toEqual(['1', 2])
    expect(outputNodeId).toBe('7')
    expect(graph['7'].class_type).toBe('SaveImage')
  })

  it('clamps width/height/steps/cfg to sane ranges instead of passing garbage to ComfyUI', () => {
    const { graph, width, height } = wf.buildTxt2ImgGraph({
      checkpoint: 'x', prompt: 'y', width: 999999, height: -5, steps: 0, cfg: -1,
    })
    expect(width).toBeLessThanOrEqual(2048)
    expect(height).toBeGreaterThanOrEqual(64)
    expect(graph['5'].inputs.steps).toBeGreaterThanOrEqual(1)
    expect(graph['5'].inputs.cfg).toBeGreaterThanOrEqual(0)
  })

  it('uses an explicit seed when given, and a random one otherwise', () => {
    const explicit = wf.buildTxt2ImgGraph({ checkpoint: 'x', prompt: 'y', seed: 42 })
    expect(explicit.seed).toBe(42)
    const random = wf.buildTxt2ImgGraph({ checkpoint: 'x', prompt: 'y' })
    expect(typeof random.seed).toBe('number')
  })
})

describe('ComfyUI media tool discovery', () => {
  it('reports the browser build as unavailable without throwing', async () => {
    await expect(comfyStatusTool.execute()).resolves.toMatchObject({
      success: true,
      desktop: false,
      running: false,
    })
  })

  it('documents WebP workflow footage as reusable in the animation renderer', () => {
    expect(comfyWorkflowTool.schema.description).toMatch(/animated WebP.*video_render/i)
  })

  it('documents native temporal text-to-video and its dependency on installed weights', () => {
    expect(localTextVideoGenTool.schema.description).toMatch(/native temporal video clip.*installed temporal weights/i)
    expect(localTextVideoGenTool.schema.parameters.required).toEqual(['prompt'])
  })
})

describe('buildImg2VidGraph', () => {
  it('requires a checkpoint and an uploaded image name', () => {
    expect(() => wf.buildImg2VidGraph({ imageName: 'a.png' })).toThrow(/checkpoint/)
    expect(() => wf.buildImg2VidGraph({ checkpoint: 'svd_xt.safetensors' })).toThrow(/imageName/)
  })

  it('wires ImageOnlyCheckpointLoader → conditioning → sampler → decode → animated webp', () => {
    const { graph, outputNodeId } = wf.buildImg2VidGraph({
      checkpoint: 'svd_xt.safetensors', imageName: 'src.png',
    })
    expect(graph['1'].class_type).toBe('ImageOnlyCheckpointLoader')
    expect(graph['2'].class_type).toBe('LoadImage')
    expect(graph['2'].inputs.image).toBe('src.png')
    expect(graph['3'].class_type).toBe('SVD_img2vid_Conditioning')
    // The conditioning node's own positive/negative/latent outputs feed the
    // sampler — SVD's conditioning node is the split point, not CLIPTextEncode.
    expect(graph['4'].inputs.positive).toEqual(['3', 0])
    expect(graph['4'].inputs.negative).toEqual(['3', 1])
    expect(graph['4'].inputs.latent_image).toEqual(['3', 2])
    expect(outputNodeId).toBe('6')
    expect(graph['6'].class_type).toBe('SaveAnimatedWEBP')
  })

  it('clamps frame count, fps and motion bucket id', () => {
    const { graph } = wf.buildImg2VidGraph({
      checkpoint: 'x', imageName: 'a.png', videoFrames: 9999, fps: 0, motionBucketId: 9999,
    })
    expect(graph['3'].inputs.video_frames).toBeLessThanOrEqual(120)
    expect(graph['3'].inputs.fps).toBeGreaterThanOrEqual(1)
    expect(graph['3'].inputs.motion_bucket_id).toBeLessThanOrEqual(255)
  })
})

describe('buildTextToVideoGraph', () => {
  it('uses Hunyuan temporal video latents and native MP4 saving', () => {
    expect(() => wf.buildTextToVideoGraph({ prompt: 'a fox runs' })).toThrow(/model files/)
    const { graph, outputNodeId, videoFrames, fps } = wf.buildTextToVideoGraph({
      diffusionModel: 'hunyuan_video_t2v_720p_bf16.safetensors',
      clipL: 'clip_l.safetensors', textEncoder: 'llava_llama3_fp8_scaled.safetensors',
      vae: 'hunyuan_video_vae_bf16.safetensors',
      prompt: 'A red fox runs through a snowy forest, tracking shot', seed: 42,
    })
    expect(graph['1'].class_type).toBe('UNETLoader')
    expect(graph['4'].class_type).toBe('CLIPTextEncode')
    expect(graph['11'].class_type).toBe('EmptyHunyuanLatentVideo')
    expect(graph['11'].inputs.length).toBe(videoFrames)
    expect(graph['12'].inputs.latent_image).toEqual(['11', 0])
    expect(graph['14']).toMatchObject({ class_type: 'CreateVideo', inputs: { fps } })
    expect(graph['15']).toMatchObject({ class_type: 'SaveVideo', inputs: { format: 'mp4', 'format.codec': 'h264' } })
    expect(outputNodeId).toBe('15')
  })

  it('builds the current Hunyuan Video 1.5 temporal graph', () => {
    const { graph, outputNodeId, videoFrames, width, height } = wf.buildTextToVideoGraph({
      diffusionModel: 'hunyuanvideo1.5_720p_t2v_fp16.safetensors',
      clipL: 'qwen_2.5_vl_7b_fp8_scaled.safetensors',
      textEncoder: 'byt5_small_glyphxl_fp16.safetensors',
      vae: 'hunyuanvideo15_vae_fp16.safetensors', prompt: 'A fox runs through a forest',
    })
    expect(graph['2'].inputs.type).toBe('hunyuan_video_15')
    expect(graph['7'].class_type).toBe('CFGGuider')
    expect(graph['13'].class_type).toBe('EmptyHunyuanVideo15Latent')
    expect(graph['13'].inputs).toMatchObject({ width: 1280, height: 720, length: 121 })
    expect({ outputNodeId, videoFrames, width, height }).toEqual({ outputNodeId: '16', videoFrames: 121, width: 1280, height: 720 })
  })

  it('builds reference-conditioned Hunyuan Video 1.5 image-to-video', () => {
    const { graph, referenceConditioned } = wf.buildTextToVideoGraph({
      diffusionModel: 'hunyuanvideo1.5_720p_i2v_fp16.safetensors',
      clipL: 'qwen_2.5_vl_7b_fp8_scaled.safetensors',
      textEncoder: 'byt5_small_glyphxl_fp16.safetensors',
      vae: 'hunyuanvideo15_vae_fp16.safetensors', clipVisionModel: 'sigclip_vision_patch14_384.safetensors',
      imageName: 'yogatik-reference.png', prompt: 'The same character waves',
    })
    expect(referenceConditioned).toBe(true)
    expect(graph['10'].class_type).toBe('HunyuanVideo15ImageToVideo')
    expect(graph['10'].inputs.start_image).toEqual(['18', 0])
    expect(graph['10'].inputs.clip_vision_output).toEqual(['19', 0])
    expect(graph['12'].inputs.latent_image).toEqual(['10', 2])
    expect(graph['18'].class_type).toBe('LoadImage')
  })

  it('builds the native Wan 2.1 T2V graph and normalizes latent frame length to 4n+1', () => {
    const { graph, outputNodeId, width, height, fps, videoFrames, modelFamily } = wf.buildTextToVideoGraph({
      diffusionModel: 'wan2.1_t2v_1.3B_fp16.safetensors',
      wanTextEncoder: 'umt5_xxl_fp8_e4m3fn_scaled.safetensors',
      vae: 'wan_2.1_vae.safetensors', prompt: 'A fox runs through a forest', videoFrames: 80,
    })
    expect(graph['38']).toMatchObject({ class_type: 'CLIPLoader', inputs: { type: 'wan', clip_name: 'umt5_xxl_fp8_e4m3fn_scaled.safetensors' } })
    expect(graph['40']).toMatchObject({ class_type: 'EmptyHunyuanLatentVideo', inputs: { width: 832, height: 480, length: 81 } })
    expect(graph['50']).toMatchObject({ class_type: 'SaveVideo', inputs: { video: ['49', 0], format: 'mp4', 'format.codec': 'h264' } })
    expect({ outputNodeId, width, height, fps, videoFrames, modelFamily }).toEqual({ outputNodeId: '50', width: 832, height: 480, fps: 16, videoFrames: 81, modelFamily: 'wan21' })
  })
})

describe('parseObjectInfo', () => {
  it('reads each enum from its OWN node — CheckpointLoaderSimple and ImageOnlyCheckpointLoader must not be conflated', () => {
    const objectInfo = {
      CheckpointLoaderSimple: { input: { required: { ckpt_name: [['sd15.safetensors', 'sdxl.safetensors']] } } },
      ImageOnlyCheckpointLoader: { input: { required: { ckpt_name: [['svd_xt.safetensors']] } } },
      UNETLoader: { input: { required: { unet_name: [['hunyuan_video_t2v_720p_bf16.safetensors']] } } },
      DualCLIPLoader: { input: { required: { clip_name1: [['clip_l.safetensors']], clip_name2: [['llava_llama3_fp8_scaled.safetensors']] } } },
      CLIPLoader: { input: { required: { clip_name: [['umt5_xxl_fp8_e4m3fn_scaled.safetensors']] } } },
      VAELoader: { input: { required: { vae_name: [['hunyuan_video_vae_bf16.safetensors']] } } },
      CLIPVisionLoader: { input: { required: { clip_name: [['sigclip_vision_patch14_384.safetensors']] } } },
      EmptyHunyuanLatentVideo: {}, EmptyHunyuanVideo15Latent: {}, HunyuanVideo15ImageToVideo: {}, CLIPVisionEncode: {}, SaveVideo: {}, CreateVideo: {},
      KSampler: { input: { required: { sampler_name: [['euler', 'dpmpp_2m']], scheduler: [['normal', 'karras']] } } },
    }
    const parsed = wf.parseObjectInfo(objectInfo)
    expect(parsed.checkpoints).toEqual(['sd15.safetensors', 'sdxl.safetensors'])
    expect(parsed.svdCheckpoints).toEqual(['svd_xt.safetensors'])
    expect(parsed.samplers).toEqual(['euler', 'dpmpp_2m'])
    expect(parsed.schedulers).toEqual(['normal', 'karras'])
    expect(parsed.videoModels).toMatchObject({
      diffusionModels: ['hunyuan_video_t2v_720p_bf16.safetensors'],
      textEncoders1: ['clip_l.safetensors'],
      textEncoders2: ['llava_llama3_fp8_scaled.safetensors'],
      clipModels: ['umt5_xxl_fp8_e4m3fn_scaled.safetensors'],
      vaes: ['hunyuan_video_vae_bf16.safetensors'],
      clipVisionModels: ['sigclip_vision_patch14_384.safetensors'],
      hasHunyuanLatent: true,
      hasHunyuan15Latent: true,
      hasHunyuan15ImageToVideo: true,
      hasClipVisionEncode: true,
      hasVideoSave: true,
      hasCreateVideo: true,
      hasClipLoader: true,
    })
  })

  it('never throws on missing or malformed object_info — a probe failure must not crash status', () => {
    for (const bad of [null, undefined, {}, { CheckpointLoaderSimple: {} }, 'not an object', 42]) {
      expect(() => wf.parseObjectInfo(bad)).not.toThrow()
      const r = wf.parseObjectInfo(bad)
      expect(r.checkpoints).toEqual([])
      expect(r.svdCheckpoints).toEqual([])
      expect(r.videoModels.diffusionModels).toEqual([])
    }
  })
})
