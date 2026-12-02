// @vitest-environment node
import { describe, it, expect } from 'vitest'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const cliCore = require('../electron/cliDriversCore.cjs')
const gitCore = require('../electron/gitCore.cjs')
const harnessCore = require('../electron/harnessServerCore.cjs')
const terminalCore = require('../electron/terminalCore.cjs')

describe('cliDriversCore ACP & multi-driver normalization', () => {
  it('supports ACP providers (opencode, kiro, pi, cursor, acp) alongside claude/codex/grok', () => {
    expect(cliCore.VALID_ENGINES).toEqual(
      expect.arrayContaining(['claude', 'codex', 'grok', 'opencode', 'kiro', 'pi', 'cursor', 'acp'])
    )
    expect(cliCore.buildCliArgs('opencode')).toEqual(['acp'])
    expect(cliCore.buildCliArgs('acp', { literalArgs: ['my-agent', '--acp', '\0bad\nline'] }))
      .toEqual(['my-agent', '--acp'])
  })

  it('sanitizes blocked loader env vars on per-instance profiles', () => {
    const clean = cliCore.sanitizeEnvOverrides({
      ANTHROPIC_API_KEY: 'sk-123',
      LD_PRELOAD: '/tmp/evil.so',
      NODE_OPTIONS: '--require evil',
      'bad key': 'nope',
    })
    expect(clean).toEqual({ ANTHROPIC_API_KEY: 'sk-123' })
  })

  it('builds ACP initialize/session/prompt/permission JSON-RPC frames and parses session updates', () => {
    const init = JSON.parse(cliCore.buildAcpInitializeRequest(1))
    expect(init.method).toBe('initialize')
    expect(init.params.supportedProtocolVersions).toEqual([2, 1])

    const reply = JSON.parse(cliCore.buildPermissionReplyLine('opencode', 77, true, 'allow_always'))
    expect(reply.result.outcome).toEqual({ outcome: 'selected', optionId: 'allow_always' })

    const events = cliCore.normalizeCliLine('opencode', JSON.stringify({
      jsonrpc: '2.0',
      method: 'session/update',
      params: { update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Hello ACP' } } },
    }))
    expect(events).toEqual([{ type: 'text', text: 'Hello ACP', message: 'Hello ACP' }])

    const perm = cliCore.normalizeCliLine('pi', JSON.stringify({
      jsonrpc: '2.0',
      id: 9,
      method: 'session/request_permission',
      params: { toolCall: { title: 'Run npm test', kind: 'execute' }, options: [{ optionId: 'allow_once', name: 'Allow' }] },
    }))
    expect(perm[0].type).toBe('permission_request')
    expect(perm[0].id).toBe(9)
    expect(perm[0].options).toHaveLength(1)
  })
})

describe('gitCore hidden checkpoints & project config', () => {
  it('formats and validates hidden checkpoint refs without polluting branch names', () => {
    const ref = gitCore.checkpointRefFor('chat 123', 'turn:42')
    expect(ref).toBe('refs/yogatik/checkpoints/chat_123/turn_42')
    expect(gitCore.isValidCheckpointRef(ref)).toBe(true)
    expect(gitCore.isValidCheckpointRef('refs/heads/main')).toBe(false)
    expect(gitCore.isValidCheckpointRef('refs/yogatik/checkpoints/../evil')).toBe(false)
  })

  it('normalizes .yogatik/config.json / t3.json scripts cleanly', () => {
    const cfg = gitCore.normalizeRepoProjectConfig({
      defaultThreadEnvMode: 'worktree',
      ignoreRepositories: ['vendor/big'],
      scripts: [{ name: 'Dev', command: 'npm run dev', previewUrl: 'http://localhost:5173', autoOpenPreview: true }],
    })
    expect(cfg.defaultThreadEnvMode).toBe('worktree')
    expect(cfg.ignoreRepositories).toEqual(['vendor/big'])
    expect(cfg.scripts[0]).toMatchObject({ name: 'Dev', command: 'npm run dev', autoOpenPreview: true })
  })
})

describe('harnessServerCore WebSocket framing & Guest Links', () => {
  it('computes RFC-6455 Sec-WebSocket-Accept and decodes masked frames', () => {
    expect(harnessCore.computeWsAccept('dGhlIHNhbXBsZSBub25jZQ==')).toBe('s3pPLMBiTxaQ9kYGzzhZRbK+xOo=')
    const serverFrame = harnessCore.encodeWsTextFrame({ ok: true })
    const decodedServer = harnessCore.decodeWsFrames(serverFrame)
    expect(decodedServer.frames).toHaveLength(1)
    expect(JSON.parse(decodedServer.frames[0].payload.toString('utf8'))).toEqual({ ok: true })

    // Masked client text frame: "hi"
    const mask = Buffer.from([0x11, 0x22, 0x33, 0x44])
    const maskedPayload = Buffer.from(['h'.charCodeAt(0) ^ 0x11, 'i'.charCodeAt(0) ^ 0x22])
    const clientFrame = Buffer.concat([Buffer.from([0x81, 0x82]), mask, maskedPayload])
    const res = harnessCore.decodeWsFrames(clientFrame)
    expect(res.frames[0].payload.toString('utf8')).toBe('hi')
  })

  it('builds scoped guest URLs with 24h tokens', () => {
    const tok = harnessCore.generateGuestToken()
    expect(tok.startsWith('yg_')).toBe(true)
    const url = harnessCore.createGuestUrl({ host: '127.0.0.1', port: 8799, guestToken: tok })
    expect(url).toContain('/guest?g=' + tok)
  })
})

describe('terminalCore reconnect sequence cursor', () => {
  it('replays only blocks after sinceSeq plus still-running blocks', () => {
    const s = terminalCore.createSession('chat-1')
    terminalCore.beginBlock(s, { id: 'b1', author: 'user', command: 'echo 1', now: 1 })
    terminalCore.finishBlock(s, 'b1', { exitCode: 0, now: 2 })
    terminalCore.beginBlock(s, { id: 'b2', author: 'agent', command: 'npm test', now: 3 })
    const snap = terminalCore.serializeSession(s, { sinceSeq: 1 })
    expect(snap.seq).toBe(2)
    expect(snap.blocks.map(b => b.id)).toEqual(['b2'])
  })
})
