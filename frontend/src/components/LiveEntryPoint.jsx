import React, { useEffect, useCallback, useRef } from 'react'
import { LiveView } from './LiveView'
import * as liveMetrics from '../live/metrics'

/**
 * Standalone entry point for Live sessions.
 *
 * Wraps LiveView and wires the metrics lifecycle:
 * - startSession() on mount (call begins)
 * - endSession() on onEnd / unmount (call ends cleanly or user navigates away)
 *
 * Accepts the same props as LiveView plus an optional onEnd that receives
 * the handoff object (recapMarkdown, transcripts) from LiveView.
 */
export function LiveEntryPoint({
  engine = 'cascade', provider, apiKey, model, voice, voiceEngine, fallbacks,
  persona, disabledTools, modelCanSee, onTranscript, features = {},
  availableModels = [], onModelChange,
  allProviders = {}, onProviderChange, keyInfo = {},
  conversationId = null, projectId = null,
  theme = 'dark', onToggleTheme,
  docked = false,
  onEnd,
}) {
  const sessionRef = useRef(null)
  const initialMetricsContextRef = useRef({ engine, provider, modelCanSee })

  const endMetrics = useCallback((reason) => {
    if (sessionRef.current) {
      liveMetrics.endSession(reason)
      sessionRef.current = null
    }
  }, [])

  const handleLiveEnd = useCallback((handoff) => {
    endMetrics(liveMetrics.END_REASON.USER)
    onEnd?.(handoff)
  }, [onEnd, endMetrics])

  useEffect(() => {
    // Call begins — start the metrics session.
    sessionRef.current = liveMetrics.startSession(initialMetricsContextRef.current)

    return () => {
      // Component unmounted without an explicit end — record UNMOUNT.
      if (sessionRef.current) {
        liveMetrics.endSession(liveMetrics.END_REASON.UNMOUNT)
        sessionRef.current = null
      }
    }
  }, [])

  useEffect(() => {
    liveMetrics.updateSessionContext({ engine, provider, modelCanSee })
  }, [engine, provider, modelCanSee])

  return (
    <LiveView
      engine={engine}
      provider={provider}
      apiKey={apiKey}
      model={model}
      voice={voice}
      voiceEngine={voiceEngine}
      fallbacks={fallbacks}
      persona={persona}
      disabledTools={disabledTools}
      modelCanSee={modelCanSee}
      onEnd={handleLiveEnd}
      onTranscript={onTranscript}
      features={features}
      availableModels={availableModels}
      onModelChange={onModelChange}
      allProviders={allProviders}
      onProviderChange={onProviderChange}
      keyInfo={keyInfo}
      conversationId={conversationId}
      projectId={projectId}
      theme={theme}
      onToggleTheme={onToggleTheme}
      docked={docked}
    />
  )
}
