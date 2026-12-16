import React, { memo, useEffect, useMemo, useState } from 'react'
import { Activity, Zap } from 'lucide-react'
import { getModelContextLimits } from '../compaction'
import {
  estimateConversationTokens,
  estimateTokensFromText,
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
  isStreaming = false,
  liveTextRef = null,
  liveClientId = null,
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
  const [liveOutputTokens, setLiveOutputTokens] = useState(0)
  const estimatedTokens = historyTokens + estimateConversationTokens({ messages: [], systemPrompt: '', input }) + (isStreaming ? liveOutputTokens : 0)
  const limit = useMemo(() => getModelContextLimit(provider, model), [provider, model])
  const percent = calculateUsagePercent(estimatedTokens, limit)
  const latestUsageMessage = useMemo(
    () => [...messages].reverse().find(message => message?.role === 'assistant' && Number.isFinite(message?.telemetry?.promptTokens) && Number.isFinite(message?.telemetry?.completionTokens)),
    [messages],
  )
  const latestUsage = latestUsageMessage?.telemetry || null

  // The assistant stream is stored in a ref so it can update without
  // rerendering the whole conversation. Sample it here for live usage feedback.
  useEffect(() => {
    if (!isStreaming) {
      setLiveOutputTokens(0)
      return undefined
    }
    const update = () => {
      const currentText = liveClientId ? liveTextRef?.current?.[liveClientId] || '' : ''
      const nextTokens = estimateTokensFromText(currentText)
      setLiveOutputTokens(previous => previous === nextTokens ? previous : nextTokens)
    }
    update()
    const timer = setInterval(update, 200)
    return () => clearInterval(timer)
  }, [isStreaming, liveTextRef, liveClientId])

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
      outputTokens: out + (isStreaming ? liveOutputTokens : 0),
    }
  }, [messages, historyTokens, input, isStreaming, liveOutputTokens])

  const usageLabel = isStreaming
    ? `Live est. ${formatTokenCount(inputTokens)} in · ${formatTokenCount(liveOutputTokens)} out`
    : latestUsage
    ? `${latestUsage.usageProvider || latestUsageMessage?.provider || 'Usage'} ${formatTokenCount(latestUsage.promptTokens)} in · ${formatTokenCount(latestUsage.completionTokens)} out${latestUsage.usageSource === 'partial' ? ` · partial ${latestUsage.providerReportedCalls || 0}/${latestUsage.usageCallCount || 0}` : latestUsage.usageSource === 'provider' ? ' · provider' : ' · est.'}`
    : `Usage pending · est. ${formatTokenCount(inputTokens)} in / ${formatTokenCount(outputTokens)} out`

  const color = getUsageColor(percent)
  const formatTokens = formatTokenCount
  const formatCompactTokens = value => formatTokenCount(value).replace(/\.0(?=(?:k|M)$)/, '')
  const compactUsageLabel = isStreaming
    ? `${formatCompactTokens(inputTokens)} in · ${formatCompactTokens(liveOutputTokens)} out`
    : latestUsage
    ? `${formatCompactTokens(latestUsage.promptTokens)} in · ${formatCompactTokens(latestUsage.completionTokens)} out`
    : `${formatCompactTokens(inputTokens)} in · ${formatCompactTokens(outputTokens)} out`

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
      data-usage-source={isStreaming ? 'live-estimated' : latestUsage?.usageSource || 'unavailable'}
      title={`Estimated Context Window: approximately ${estimatedTokens.toLocaleString()} / ${limit.toLocaleString()} tokens (${percent}% used). ${isStreaming ? `Live request estimate: ${formatTokens(inputTokens)} input · ${formatTokens(liveOutputTokens)} output so far; exact provider usage is reported when the request completes.` : latestUsage ? `Latest completed request: ${formatTokens(latestUsage.promptTokens)} input · ${formatTokens(latestUsage.completionTokens)} output (${latestUsage.usageSource === 'provider' ? `reported by ${latestUsage.usageProvider || latestUsageMessage.provider || 'provider'}` : latestUsage.usageSource === 'partial' ? `provider-reported for ${latestUsage.providerReportedCalls || 0} of ${latestUsage.usageCallCount || 0} model calls; remaining calls estimated` : 'estimated; provider usage was unavailable'}).` : `No completed request usage is saved yet. Current conversation input/output estimates: ${formatTokens(inputTokens)} in / ${formatTokens(outputTokens)} out.`}${handleClick ? ' Click to view context usage & token details.' : ''}`}
      style={{
        '--context-meter-color': color,
        userSelect: 'none',
        cursor: handleClick ? 'pointer' : 'default',
        transition: 'background-color 0.15s ease, border-color 0.15s ease, color 0.15s ease',
      }}
    >
      <Activity className="context-meter-icon" aria-hidden="true" size={12} style={{ color }} />
      <span className="context-meter-context">
        <span className="context-meter-context-full">Context est. {formatTokens(estimatedTokens)} / {formatTokens(limit)}</span>
        <span className="context-meter-context-compact">Ctx {formatCompactTokens(estimatedTokens)}/{formatCompactTokens(limit)}</span>
      </span>
      <span className="context-meter-progress" aria-hidden="true">
        <div style={{
          width: `${Math.max(4, percent)}%`,
          height: '100%',
          backgroundColor: color,
          transition: 'width 0.3s ease'
        }} />
      </span>
      <span
        className={`context-meter-usage${!isStreaming && latestUsage?.usageSource === 'provider' ? ' provider-reported' : ''}`}
        aria-label={isStreaming ? 'Live estimated token usage' : latestUsage ? 'Latest request token usage' : 'Estimated token usage'}
        title={usageLabel}
      >
        <span className="context-meter-usage-full">{usageLabel}</span>
        <span className="context-meter-usage-compact">{compactUsageLabel}</span>
      </span>
      {percent >= 50 && onQuickCompact && (
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation()
            onQuickCompact()
          }}
          title="⚡ Quick Compact: Summarize older turns to free up tokens"
          className="context-meter-quick-compact"
        >
          <Zap size={10} /> Compact
        </button>
      )}
    </div>
  )
})
