const FX_PATH = /^[a-z0-9][a-z0-9-]*\/[a-z0-9][a-z0-9-]*$/i

/** Build a small Pixelfx browser integration for use in a Yogatik video/game. */
export function generatePixelFxSnippet({
  effect = 'ice/frost-nova',
  width = 320,
  height = 180,
  fps = 12,
  background = '#10131a',
  palette = [],
} = {}) {
  if (!FX_PATH.test(effect)) throw new Error('effect must be a Pixelfx path such as "ice/frost-nova"')
  const w = Math.max(64, Math.min(1024, Math.round(Number(width) || 320)))
  const h = Math.max(64, Math.min(1024, Math.round(Number(height) || 180)))
  const rate = Math.max(1, Math.min(60, Math.round(Number(fps) || 12)))
  const bg = /^#[\da-f]{3,8}$/i.test(background) ? background : '#10131a'
  const colors = Array.isArray(palette) ? palette.filter(value => /^#[\da-f]{3,8}$/i.test(value)).slice(0, 12) : []
  return `import { createFrame, clearFrame, createFx, composite } from 'pixelfx'
import * as effect from 'pixelfx/fx/${effect}'

const width = ${w}
const height = ${h}
const fps = ${rate}
const frame = createFrame(width, height)
const pixels = new ImageData(width, height)
const fx = createFx(effect, {
  x: Math.floor(width / 2),
  y: Math.floor(height * 0.72),
  seed: 42,${colors.length ? `\n  palette: ${JSON.stringify(colors)},` : ''}
})

export function drawPixelFxFrame(ctx, deltaSeconds) {
  fx.update(Math.min(0.1, Math.max(0, deltaSeconds)))
  clearFrame(frame)
  fx.draw(frame, 'back')
  // Draw your pixel characters here, between the back and front passes.
  fx.draw(frame, 'front')
  composite(frame, pixels.data, '${bg}')
  ctx.imageSmoothingEnabled = false
  ctx.putImageData(pixels, 0, 0)
}

// Install in the consuming project with:
// npm i github:patch-gg/pixelfx
// Scale the canvas with CSS image-rendering: pixelated for crisp pixels.`
}

export const pixelFxTool = {
  schema: {
    description: 'Generate working browser code using the Pixelfx code-driven pixel-art effect library. Produces a seeded, palette-aware canvas effect renderer that can be used in Yogatik video scenes or a game. The consuming project needs the upstream pixelfx package.',
    parameters: {
      type: 'object',
      properties: {
        effect: { type: 'string', description: 'Pixelfx effect path category/name, e.g. ice/frost-nova, moves/fireball-throw, melee/sword-slash, or ui/coin-collect.' },
        width: { type: 'integer', description: 'Low-resolution pixel canvas width (64-1024, default 320).' },
        height: { type: 'integer', description: 'Low-resolution pixel canvas height (64-1024, default 180).' },
        fps: { type: 'integer', description: 'Target playback cadence (1-60, default 12).' },
        background: { type: 'string', description: 'Background color as a hex value.' },
        palette: { type: 'array', items: { type: 'string' }, description: 'Optional array of hex colors to recolor the effect.' },
      },
    },
  },
  async execute(args = {}) {
    try {
      return {
        success: true,
        tool: 'pixel_fx',
        title: `Pixelfx: ${args.effect || 'ice/frost-nova'}`,
        dependency: 'pixelfx',
        install_command: 'npm i github:patch-gg/pixelfx',
        code: generatePixelFxSnippet(args),
        source: 'https://github.com/patch-gg/pixelfx',
      }
    } catch (error) {
      return { success: false, error: error?.message || String(error) }
    }
  },
}
