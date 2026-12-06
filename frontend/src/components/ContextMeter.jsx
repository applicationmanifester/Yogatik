import React, { memo, useMemo } from 'react'
import { Activity, Zap } from 'lucide-react'
import { getModelContextLimits } from '../compaction'
import {
  estimateConversationTokens,
  formatTokenCount,
  calculateUsagePercent,
  getUsageColor,
} from '../tokenEstimator'

/**
 * Approximate context token capacity for the active model.
 *
 * compaction.js owns the single source of truth for context limits — the one
 * the agent actually budgets against. This meter reads from it so the UI never
 * disagrees with the compactor.
 */
export function getModelContextLimit(provider, model) {
  return getModelContextLimits(provider, model).estimatedMaxTokens
}

export { estimateConversationTokens, formatTokenCount, calculateUsagePercent, getUsageColor } from '../tokenEstimator'

export const ContextMeter = memo(function ContextMeter({
  messages = [],
  systemPrompt = '',
  input = '',
  provider = 'local',
  model = '',
  onOpenContextModal = null,
  onClick = null,
  onQuickCompact = null,
}) {
  const handleClick = onOpenContextModal || onClick

  // Memoised on the message list — walks every message and JSON.stringifies
  // every tool result. Sits in the header, which re-renders for reasons
  // unrelated to conversation length, so this avoids a full pass per render.
  const historyTokens = useMemo(
    () => estimateConversationTokens({ messages, systemPrompt, input: '' }),
    [messages, systemPrompt],
  )
  const estimatedTokens = historyTokens + estimateConversationTokens({ messages: [], systemPrompt: '', input })
  const limit = useMemo(() => getModelContextLimit(provider, model), [provider, model])
  const percent = calculateUsagePercent(estimatedTokens, limit)
  const latestUsageMessage = useMemo(
    () => [...messages].reverse().find(message => message?.role === 'assistant' && Number.isFinite(message?.telemetry?.promptTokens) && Number.isFinite(message?.telemetry?.completionTokens)),
    [messages],
  )
  const latestUsage = latestUsageMessage?.telemetry || null

  const { inputTokens, outputTokens } = useMemo(() => {
    let out = 0
    for (const m of messages) {
      if (m?.role === 'assistant') {
        const text = typeof m.content === 'string' ? m.content : (m.text || '')
        out += Math.ceil(String(text).length / 3.8)
      }
    }
    const total = historyTokens + estimateConversationTokens({ messages: [], systemPrompt: '', input })
    return {
      inputTokens: Math.max(0, total - out),
      outputTokens: out,
    }
  }, [messages, historyTokens, input])

  const color = getUsageColor(percent)
  const formatTokens = formatTokenCount

  return (
    <div
      className={`context-meter-badge${handleClick ? ' clickable' : ''}`}
      role={handleClick ? 'button' : undefined}
      tabIndex={handleClick ? 0 : undefined}
      onClick={handleClick || undefined}
      onKeyDown={handleClick ? (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault()
          handleClick()
        }
      } : undefined}
      data-usage-source={latestUsage?.usageSource || 'unavailable'}
      title={`Estimated Context Window: ${estimatedTokens.toLocaleString()} / ${limit.toLocaleString()} tokens (${percent}% used). ${latestUsage ? `Latest completed request: ${formatTokens(latestUsage.promptTokens)} input · ${formatTokens(latestUsage.completionTokens)} output (${latestUsage.usageSource === 'provider' ? `reported by ${latestUsage.usageProvider || latestUsageMessage.provider || 'provider'}` : 'estimated; provider usage was unavailable'}).` : `No completed provider usage is saved yet. Conversation input/output estimates: ${formatTokens(inputTokens)} in / ${formatTokens(outputTokens)} out.`}${handleClick ? ' Click to view context usage & token details.' : ''}`}
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        gap: '5px',
        fontSize: '11px',
        fontWeight: 600,
        color: 'var(--text-secondary, #a6adc8)',
        background: 'var(--bg-secondary, rgba(255,255,255,0.04))',
        padding: '2px 8px',
        borderRadius: '6px',
        border: '1px solid var(--border-color, rgba(255,255,255,0.08))',
        userSelect: 'none',
        height: '24px',
        cursor: handleClick ? 'pointer' : 'default',
        transition: 'all 0.15s ease'
      }}
    >
      <Activity size={12} style={{ color: color }} />
      <span>{formatTokens(estimatedTokens)} / {formatTokens(limit)}</span>
      <div style={{
        width: '28px',
        height: '4px',
        background: 'rgba(255,255,255,0.1)',
        borderRadius: '2px',
        overflow: 'hidden',
        marginLeft: '2px'
      }}>
        <div style={{
          width: `${Math.max(4, percent)}%`,
          height: '100%',
          background: color,
          transition: 'width 0.3s ease'
        }} />
      </div>
      {percent >= 50 && onQuickCompact && (
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation()
            onQuickCompact()
          }}
          title="⚡ Quick Compact: Summarize older turns to free up tokens"
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: '3px',
            background: 'rgba(251, 191, 36, 0.15)',
            border: '1px solid rgba(251, 191, 36, 0.3)',
            borderRadius: '4px',
            color: '#fbbf24',
            fontSize: '10px',
            fontWeight: 700,
            padding: '1px 5px',
            cursor: 'pointer',
            marginLeft: '4px',
            transition: 'all 0.15s ease',
          }}
        >
          <Zap size={10} /> Compact
        </button>
      )}
    </div>
  )
})
