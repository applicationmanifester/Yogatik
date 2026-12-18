function parseJsonObject(raw) {
  const text = String(raw || '').trim()
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)\s*```/i)
  const candidate = fenced ? fenced[1].trim() : text
  try { return JSON.parse(candidate) } catch { /* recover a JSON object from provider prose */ }
  const start = candidate.indexOf('{')
  const end = candidate.lastIndexOf('}')
  if (start < 0 || end <= start) return null
  try { return JSON.parse(candidate.slice(start, end + 1)) } catch { return null }
}

function makeId(prefix) {
  return `${prefix}-${globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`}`
}

/** Turn an editable creative brief into a normalized, editable storyboard. */
export async function generateStoryboardFromLLM({
  provider,
  model = '',
  prompt,
  styleGuide = '',
  duration = 30,
  aspectRatio = '16:9',
  existingCharacters = [],
  onProgress,
  signal,
} = {}) {
  const { streamChat, getProviders } = await import('../llm.js')
  const providers = getProviders()
  const providerConfig = providers[provider]
  if (!providerConfig || providerConfig.isLocal || providerConfig.isOllama) {
    throw new Error('Choose a configured online LLM provider for storyboard generation.')
  }
  if (!String(prompt || '').trim()) throw new Error('Write a logline or idea before generating a storyboard.')

  let apiKey = ''
  if (!providerConfig.noKey) {
    const { getApiKey } = await import('../db.js')
    apiKey = await getApiKey(provider)
    if (!apiKey) throw new Error(`${providerConfig.name || provider} API key is missing. Add it in Settings → Providers.`)
  }

  const resolvedModel = model || providerConfig.default || providerConfig.preferred?.[0] || providerConfig.models?.[0] || ''
  const targetDuration = Math.max(5, Math.min(600, Number(duration) || 30))
  const system = [
    'You are a film development assistant. Turn the brief into a coherent, production-ready storyboard with consistent characters and concise, visual shots.',
    'Return only one JSON object with keys: logline, styleGuide, characters, shots.',
    'characters must be an array of {name, designLock, palette, costume}. Keep the cast small and descriptions reusable across shots.',
    'shots must be an array of 4 to 12 items with {title, description, duration, camera, action, narration, continuityNotes, characters}.',
    'characters on a shot are names from the character list. Use no character IDs. Make durations add up to the target duration, within 10%.',
    'Every shot needs a distinct story beat, visible action, camera direction, and continuity handoff. Avoid dialogue unless it advances the story.',
    `Target runtime: ${targetDuration} seconds. Frame: ${aspectRatio}.`,
    'Do not include markdown, explanations, image prompts, or fields outside the requested schema.',
  ].join('\n')
  const user = [
    `Idea / logline:\n${String(prompt).trim().slice(0, 4000)}`,
    styleGuide ? `Visual direction:\n${String(styleGuide).trim().slice(0, 2500)}` : '',
    existingCharacters.length ? `Existing cast to preserve:\n${existingCharacters.map(character => `${character.name}: ${character.designLock || ''} ${character.palette || ''} ${character.costume || ''}`.trim()).join('\n')}` : '',
  ].filter(Boolean).join('\n\n')

  onProgress?.(`Writing a storyboard with ${providerConfig.name || provider}…`)
  let buffer = ''
  const response = await new Promise((resolve, reject) => {
    streamChat({
      provider,
      apiKey,
      model: resolvedModel,
      temperature: 0.65,
      maxTokens: 5000,
      signal,
      messages: [{ role: 'system', content: system }, { role: 'user', content: user }],
      onToken(chunk) {
        buffer += chunk
        onProgress?.(`Drafting storyboard… ${buffer.length} characters`)
      },
      onDone(finalPayload) {
        resolve(typeof finalPayload === 'string' ? finalPayload : finalPayload?.content || buffer)
      },
      onError(error) { reject(error instanceof Error ? error : new Error(String(error || 'Storyboard generation failed.'))) },
    }).catch(reject)
  })

  const parsed = parseJsonObject(response)
  if (!parsed || !Array.isArray(parsed.shots)) {
    throw new Error('The selected LLM returned an invalid storyboard. Try again or use a different model.')
  }

  const rawCharacters = Array.isArray(parsed.characters) ? parsed.characters : []
  const characters = rawCharacters.slice(0, 20).map((item, index) => ({
    id: makeId('character'),
    name: String(item?.name || `Character ${index + 1}`).trim().slice(0, 120),
    designLock: String(item?.designLock || item?.design_lock || '').trim().slice(0, 2000),
    palette: String(item?.palette || '').trim().slice(0, 500),
    costume: String(item?.costume || '').trim().slice(0, 500),
    referenceImageUrl: '',
    referenceSource: '',
  }))
  const characterByName = new Map(characters.map(character => [character.name.toLowerCase(), character.id]))
  let cursor = 0
  const shots = parsed.shots.slice(0, 100).map((item, index) => {
    const shotDuration = Math.max(1, Math.min(30, Number(item?.duration) || targetDuration / Math.max(1, parsed.shots.length)))
    const names = Array.isArray(item?.characters) ? item.characters : []
    const characterIds = names.map(name => characterByName.get(String(name).toLowerCase())).filter(Boolean)
    const shot = {
      id: makeId('shot'),
      title: String(item?.title || `Shot ${String(index + 1).padStart(2, '0')}`).trim().slice(0, 160),
      description: String(item?.description || '').trim().slice(0, 3000),
      duration: shotDuration,
      startTime: cursor,
      status: 'draft',
      camera: String(item?.camera || '').trim().slice(0, 1000),
      action: String(item?.action || '').trim().slice(0, 1000),
      narration: String(item?.narration || '').trim().slice(0, 2000),
      continuityNotes: String(item?.continuityNotes || item?.continuity_notes || '').trim().slice(0, 1200),
      characterIds,
      referenceImage: '',
      dialogue: [],
      takes: [],
    }
    cursor += shotDuration
    return shot
  })

  return {
    logline: String(parsed.logline || prompt).trim().slice(0, 2000),
    styleGuide: String(parsed.styleGuide || styleGuide).trim().slice(0, 4000),
    characters,
    shots,
    model: resolvedModel,
    provider,
  }
}
