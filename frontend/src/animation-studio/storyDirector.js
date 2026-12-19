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

export const STORY_REVIEW_ROLES = [
  { id: 'story', label: 'Story editor', instruction: 'Check the protagonist goal, stakes, emotional arc, clarity, originality, and pacing.' },
  { id: 'continuity', label: 'Continuity supervisor', instruction: 'Check character design locks, geography, screen direction, props, and continuity between shots.' },
  { id: 'cinematography', label: 'Video prompt specialist', instruction: 'Check shot composition, camera movement, temporal action, visual specificity, and whether each prompt is practical for a video generator.' },
]

async function runModel({ provider, model, messages, signal, maxTokens = 5000, temperature = 0.55 }) {
  const { streamChat, getProviders } = await import('../llm.js')
  const providerConfig = getProviders()[provider]
  if (!providerConfig || providerConfig.isLocal || providerConfig.isOllama || provider === 'local' || provider === 'ollama') {
    throw new Error('Choose a configured online LLM provider for storyboard generation.')
  }

  let apiKey = ''
  if (!providerConfig.noKey) {
    // Provider keys live in db.js settings; there is no separate getApiKey helper.
    const { getSetting } = await import('../db.js')
    apiKey = await getSetting(`apikey_${provider}`, '')
    if (!apiKey) throw new Error(`${providerConfig.name || provider} API key is missing. Add it in Settings → Providers.`)
  }

  const resolvedModel = model || providerConfig.default || providerConfig.preferred?.[0] || providerConfig.models?.[0] || ''
  let buffer = ''
  return new Promise((resolve, reject) => {
    let settled = false
    const finish = (fn, value) => {
      if (settled) return
      settled = true
      fn(value)
    }
    try {
      const request = streamChat({
        provider,
        apiKey,
        model: resolvedModel,
        temperature,
        maxTokens,
        signal,
        messages,
        onToken(chunk) { buffer += chunk },
        onDone(payload) { finish(resolve, typeof payload === 'string' ? payload : payload?.content || buffer) },
        onError(error) { finish(reject, error instanceof Error ? error : new Error(String(error || 'Storyboard generation failed.'))) },
      })
      request?.catch?.(error => finish(reject, error))
    } catch (error) {
      finish(reject, error)
    }
  })
}

function normalizeStoryboard(parsed, { prompt, styleGuide, duration, provider, model } = {}) {
  if (!parsed || !Array.isArray(parsed.shots)) return null
  const targetDuration = Math.max(5, Math.min(600, Number(duration) || 30))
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
  const rawShots = parsed.shots.slice(0, 100)
  const shots = rawShots.map((item, index) => {
    const shotDuration = Math.max(1, Math.min(30, Number(item?.duration) || targetDuration / Math.max(1, rawShots.length)))
    const names = Array.isArray(item?.characters) ? item.characters : []
    const characterIds = names.map(name => characterByName.get(String(name).toLowerCase())).filter(Boolean)
    const description = String(item?.description || '').trim().slice(0, 3000)
    const camera = String(item?.camera || '').trim().slice(0, 1000)
    const action = String(item?.action || '').trim().slice(0, 1000)
    const motionPrompt = String(item?.motionPrompt || item?.motion_prompt || item?.videoPrompt || '').trim().slice(0, 4000)
      || [description, action && `Continuous action: ${action}`, camera && `Camera: ${camera}`, styleGuide && `Visual style: ${styleGuide}`].filter(Boolean).join('. ').slice(0, 4000)
    const shot = {
      id: makeId('shot'),
      title: String(item?.title || `Shot ${String(index + 1).padStart(2, '0')}`).trim().slice(0, 160),
      description,
      duration: shotDuration,
      startTime: cursor,
      status: 'draft',
      camera,
      action,
      motionPrompt,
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
    model,
    provider,
  }
}

/** Turn a creative brief into a storyboard, optionally using a small LLM review team. */
export async function generateStoryboardFromLLM({
  provider,
  model = '',
  reviewers = [],
  prompt,
  styleGuide = '',
  duration = 30,
  aspectRatio = '16:9',
  existingCharacters = [],
  videoTarget = null,
  onProgress,
  signal,
} = {}) {
  const { getProviders } = await import('../llm.js')
  const providers = getProviders()
  const providerConfig = providers[provider]
  if (!providerConfig || providerConfig.isLocal || providerConfig.isOllama || provider === 'local' || provider === 'ollama') {
    throw new Error('Choose a configured online LLM provider for storyboard generation.')
  }
  if (!String(prompt || '').trim()) throw new Error('Write a logline or idea before generating a storyboard.')

  const targetDuration = Math.max(5, Math.min(600, Number(duration) || 30))
  const resolvedModel = model || providerConfig.default || providerConfig.preferred?.[0] || providerConfig.models?.[0] || ''
  const videoContext = videoTarget
    ? `Video target: ${videoTarget.name || videoTarget.id || 'selected video generator'}${videoTarget.provider ? ` (${videoTarget.provider})` : ''}. ${videoTarget.description || ''}\nSupported ratios: ${(videoTarget.aspectRatios || []).join(', ') || aspectRatio}. Supported lengths: ${(videoTarget.durations || []).join(', ') || 'not specified'}.`
    : `Video target aspect ratio: ${aspectRatio}.`
  const system = [
    'You are the lead film director and storyboard artist for a short video production.',
    'Return only one JSON object with keys: logline, styleGuide, characters, shots.',
    'characters must be an array of {name, designLock, palette, costume}. Keep the cast small and descriptions reusable across shots.',
    'shots must be an array of 4 to 12 items with {title, description, duration, camera, action, motionPrompt, narration, continuityNotes, characters}.',
    'motionPrompt is a production-ready video generation prompt: identify the visible subject, one continuous physical action with a clear beginning and end, composition, lighting, camera movement, motion pace, and visual style. Keep it concrete and avoid conflicting actions or impossible cuts inside a short clip.',
    'characters on a shot are names from the character list. Use no character IDs. Make durations add up to the target duration, within 10%.',
    'Every shot needs a distinct story beat, visible action, camera direction, and continuity handoff. Preserve character appearance, screen direction, and props across neighboring shots. Avoid dialogue unless it advances the story.',
    `Target runtime: ${targetDuration} seconds. Frame: ${aspectRatio}.`,
    videoContext,
    'Do not include markdown, explanations, image prompts, or fields outside the requested schema.',
  ].join('\n')
  const user = [
    `Idea / logline:\n${String(prompt).trim().slice(0, 4000)}`,
    styleGuide ? `Visual direction:\n${String(styleGuide).trim().slice(0, 2500)}` : '',
    existingCharacters.length ? `Existing cast to preserve:\n${existingCharacters.map(character => `${character.name}: ${character.designLock || ''} ${character.palette || ''} ${character.costume || ''}`.trim()).join('\n')}` : '',
  ].filter(Boolean).join('\n\n')

  onProgress?.(`Director drafting with ${providerConfig.name || provider}…`)
  const draftText = await runModel({
    provider,
    model: resolvedModel,
    signal,
    temperature: 0.7,
    maxTokens: 6500,
    messages: [{ role: 'system', content: system }, { role: 'user', content: user }],
  })
  const draft = parseJsonObject(draftText)
  if (!draft || !Array.isArray(draft.shots)) {
    throw new Error('The selected director LLM returned an invalid storyboard. Try again or use a different model.')
  }

  const activeReviewers = (Array.isArray(reviewers) ? reviewers : []).slice(0, 3).filter(reviewer => reviewer?.provider)
  let reviewResults = []
  if (activeReviewers.length) {
    onProgress?.(`Creative team reviewing ${draft.shots.length} shots…`)
    reviewResults = await Promise.all(activeReviewers.map(async (reviewer, index) => {
      const reviewerProvider = providers[reviewer.provider]
      const role = STORY_REVIEW_ROLES.find(item => item.id === reviewer.role)
      if (!reviewerProvider || reviewerProvider.isLocal || reviewerProvider.isOllama) {
        return { reviewer, error: 'Provider is unavailable for online review.' }
      }
      try {
        const result = await runModel({
          provider: reviewer.provider,
          model: reviewer.model,
          signal,
          temperature: 0.35,
          maxTokens: 1400,
          messages: [
            { role: 'system', content: `You are an independent ${role?.label || 'creative'} reviewing a short video plan. ${role?.instruction || ''} Return concise, high-value feedback as JSON: {strengths:[], risks:[], edits:[{shotNumber, issue, recommendation, revisedMotionPrompt}]}. Suggest edits only when they materially improve the film. Never change the premise or add unrenderable visual complexity.` },
            { role: 'user', content: `Review this brief and draft. ${videoContext}\n\nBRIEF:\n${user}\n\nDRAFT:\n${JSON.stringify(draft).slice(0, 20000)}` },
          ],
        })
        onProgress?.(`Review ${index + 1}/${activeReviewers.length} complete · ${reviewerProvider.name || reviewer.provider}`)
        return { reviewer, role: role?.label || 'Creative reviewer', result: String(result).slice(0, 9000) }
      } catch (error) {
        return { reviewer, role: role?.label || 'Creative reviewer', error: error?.message || 'Review failed.' }
      }
    }))
  }

  const completedReviews = reviewResults.filter(result => result.result)
  let finalPlan = draft
  let synthesisWarning = ''
  if (completedReviews.length) {
    onProgress?.(`Director consolidating ${completedReviews.length} review${completedReviews.length === 1 ? '' : 's'}…`)
    try {
      const feedback = completedReviews.map(({ reviewer, role, result }, index) => `${index + 1}. ${role} (${reviewer.provider}/${reviewer.model}):\n${result}`).join('\n\n')
      const synthesis = await runModel({
        provider,
        model: resolvedModel,
        signal,
        temperature: 0.45,
        maxTokens: 6500,
        messages: [
          { role: 'system', content: system },
          { role: 'user', content: `Synthesize the original storyboard and the independent reviews into the final production plan. Keep only useful feedback that agrees with the brief and preserves character continuity. Return the same JSON schema.\n\nORIGINAL BRIEF:\n${user}\n\nDRAFT:\n${JSON.stringify(draft).slice(0, 24000)}\n\nREVIEW NOTES:\n${feedback}` },
        ],
      })
      const consolidated = parseJsonObject(synthesis)
      if (consolidated && Array.isArray(consolidated.shots)) finalPlan = consolidated
      else synthesisWarning = 'The director could not consolidate the review notes, so the original draft was kept.'
    } catch (error) {
      synthesisWarning = `The director could not consolidate the review notes, so the original draft was kept. ${error?.message || ''}`.trim()
    }
  }

  const normalized = normalizeStoryboard(finalPlan, { prompt, styleGuide, duration: targetDuration, provider, model: resolvedModel })
  if (!normalized) throw new Error('The selected LLM returned an invalid storyboard. Try again or use a different model.')
  return {
    ...normalized,
    reviewersUsed: completedReviews.length,
    reviewersFailed: reviewResults.length - completedReviews.length,
    synthesisWarning,
  }
}
