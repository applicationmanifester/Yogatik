/** Encode a browser-decodable audio file (including the MusicGen WAV output) as MP3. */
export async function encodeAudioBlobToMp3(blob, bitrateKbps = 192) {
  if (!(blob instanceof Blob) || blob.size === 0) throw new TypeError('A non-empty audio file is required.')
  const AudioContextImpl = window.AudioContext || window.webkitAudioContext
  if (!AudioContextImpl) throw new Error('This environment cannot decode audio for MP3 export.')

  const context = new AudioContextImpl()
  let audio
  try {
    audio = await context.decodeAudioData(await blob.arrayBuffer())
  } finally {
    await context.close().catch(() => {})
  }
  const [{ default: lamejs }] = await Promise.all([import('lamejs')])
  const channels = Math.min(2, audio.numberOfChannels)
  const encoder = new lamejs.Mp3Encoder(channels, audio.sampleRate, bitrateKbps)
  const leftData = audio.getChannelData(0)
  const rightData = channels === 2 ? audio.getChannelData(1) : null
  const blockSize = 1152
  const chunks = []

  for (let offset = 0; offset < audio.length; offset += blockSize) {
    const count = Math.min(blockSize, audio.length - offset)
    const left = new Int16Array(count)
    const right = channels === 2 ? new Int16Array(count) : null
    for (let i = 0; i < count; i++) {
      const l = Math.max(-1, Math.min(1, leftData[offset + i]))
      left[i] = l < 0 ? l * 0x8000 : l * 0x7fff
      if (right) {
        const r = Math.max(-1, Math.min(1, rightData[offset + i]))
        right[i] = r < 0 ? r * 0x8000 : r * 0x7fff
      }
    }
    const encoded = right ? encoder.encodeBuffer(left, right) : encoder.encodeBuffer(left)
    if (encoded.length) chunks.push(encoded)
  }
  const finalChunk = encoder.flush()
  if (finalChunk.length) chunks.push(finalChunk)
  return new Blob(chunks, { type: 'audio/mpeg' })
}
