import { afterEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  streamChat: vi.fn(),
  getSetting: vi.fn(async key => `${key}-test-key`),
}))

vi.mock('../llm.js', () => ({
  getProviders: () => ({
    nvidia: { name: 'NVIDIA', default: 'nvidia/director', noKey: false },
    openai: { name: 'OpenAI', default: 'gpt-review', noKey: false },
    local: { name: 'Local', default: 'local-model', isLocal: true },
  }),
  streamChat: mocks.streamChat,
}))

vi.mock('../db.js', () => ({ getSetting: mocks.getSetting }))

const plan = (motionPrompt = 'A courier runs through the rain as the camera tracks beside her.') => ({
  logline: 'A courier delivers hope.',
  styleGuide: 'Painterly amber and blue.',
  characters: [{ name: 'Mira', designLock: 'Short dark hair' }],
  shots: [{
    title: 'The delivery',
    description: 'Mira reaches the station.',
    duration: 6,
    camera: 'Side tracking shot',
    action: 'Runs into the station',
    motionPrompt,
    continuityNotes: 'Keep her red satchel on the left shoulder.',
    characters: ['Mira'],
  }],
})

function respondWith(value) {
  mocks.streamChat.mockImplementation(({ onDone }) => {
    queueMicrotask(() => onDone(JSON.stringify(value)))
    return Promise.resolve()
  })
}

afterEach(() => vi.clearAllMocks())

describe('generateStoryboardFromLLM', () => {
  it('creates normalized shot prompts and preserves character references', async () => {
    respondWith(plan('A courier races through rain, amber station lights glinting on her red satchel.'))
    const { generateStoryboardFromLLM } = await import('./storyDirector')
    const result = await generateStoryboardFromLLM({ provider: 'nvidia', prompt: 'A courier delivers hope.' })

    expect(result.shots).toHaveLength(1)
    expect(result.shots[0].motionPrompt).toContain('amber station lights')
    expect(result.shots[0].characterIds).toEqual([result.characters[0].id])
    expect(mocks.getSetting).toHaveBeenCalledWith('apikey_nvidia', '')
  })

  it('runs specialist reviewers and has the Director consolidate feedback', async () => {
    const reviewerNotes = { strengths: ['Clear goal'], risks: [], edits: [] }
    mocks.streamChat.mockImplementation(({ provider, messages, onDone }) => {
      const system = messages[0]?.content || ''
      const response = system.includes('independent')
        ? reviewerNotes
        : messages.some(message => String(message.content).includes('Synthesize the original storyboard'))
          ? plan('Director applied the continuity review: stable red satchel and a clean tracking move.')
          : plan()
      queueMicrotask(() => onDone(JSON.stringify(response)))
      return Promise.resolve()
    })

    const { generateStoryboardFromLLM } = await import('./storyDirector')
    const result = await generateStoryboardFromLLM({
      provider: 'nvidia',
      prompt: 'A courier delivers hope.',
      reviewers: [{ provider: 'openai', model: 'gpt-review', role: 'continuity' }],
    })

    expect(result.reviewersUsed).toBe(1)
    expect(result.reviewersFailed).toBe(0)
    expect(result.shots[0].motionPrompt).toContain('continuity review')
    expect(mocks.streamChat).toHaveBeenCalledTimes(3)
    expect(mocks.streamChat.mock.calls.map(([args]) => args.provider)).toEqual(['nvidia', 'openai', 'nvidia'])
  })

  it('keeps the director draft when reviewer requests fail', async () => {
    mocks.streamChat.mockImplementation(({ provider, messages, onDone, onError }) => {
      if (provider === 'openai') {
        queueMicrotask(() => onError(new Error('Reviewer unavailable')))
      } else {
        queueMicrotask(() => onDone(JSON.stringify(plan())))
      }
      return Promise.resolve()
    })
    const { generateStoryboardFromLLM } = await import('./storyDirector')
    const result = await generateStoryboardFromLLM({
      provider: 'nvidia',
      prompt: 'A courier delivers hope.',
      reviewers: [{ provider: 'openai', model: 'gpt-review', role: 'story' }],
    })

    expect(result.reviewersUsed).toBe(0)
    expect(result.reviewersFailed).toBe(1)
    expect(result.shots).toHaveLength(1)
  })

  it('builds a prompt fallback when the model omits motionPrompt', async () => {
    respondWith(plan(''))
    const { generateStoryboardFromLLM } = await import('./storyDirector')
    const result = await generateStoryboardFromLLM({ provider: 'nvidia', prompt: 'A courier delivers hope.', styleGuide: 'Painterly amber and blue.' })
    expect(result.shots[0].motionPrompt).toContain('Mira reaches the station')
    expect(result.shots[0].motionPrompt).toContain('Visual style: Painterly amber and blue.')
  })
})
