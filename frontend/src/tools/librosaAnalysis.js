import { isDesktop } from './localFs'

export const librosaAnalyzeTool = {
  schema: {
    description: 'Analyze a local audio file with librosa. Returns estimated tempo, beat and onset timestamps, RMS dynamics, spectral centroid, and dominant chroma for beat-synced video or music analysis. Requires the Yogatik desktop app, Python 3, and librosa installed with `python -m pip install librosa`.',
    parameters: {
      type: 'object',
      properties: { path: { type: 'string', description: 'Audio file path inside a folder granted to Yogatik.' } },
      required: ['path'],
    },
  },
  async execute({ path } = {}, opts = {}) {
    if (!isDesktop()) return { success: false, error: 'librosa analysis runs in the Yogatik desktop app.' }
    const invoke = window?.__TAURI__?.core?.invoke
    if (!invoke) return { success: false, error: 'The local audio analysis bridge is unavailable.' }
    try { return await invoke('librosa:analyze', { path, ctx: opts?.ctx }) }
    catch (error) { return { success: false, error: error?.message || String(error) } }
  },
}
