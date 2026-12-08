import React, { useEffect, useState } from 'react'
import TerminalDrawer from './TerminalDrawer'

function initialConversationId() {
  const search = new URLSearchParams(window.location.search)
  const hash = new URLSearchParams(window.location.hash.replace(/^#/, ''))
  return search.get('conversationId')
    || hash.get('conversationId')
    || window.__YOGATIK_DESKTOP__?.windowParams?.conversationId
    || null
}

export default function TerminalStandaloneView() {
  const [conversationId, setConversationId] = useState(initialConversationId)

  useEffect(() => {
    document.title = 'Yogatik Terminal'
    const desktop = window.__YOGATIK_DESKTOP__
    const unsubscribe = desktop?.onToolWindowParams?.('terminal', params => {
      if (params?.conversationId != null) setConversationId(String(params.conversationId))
    })
    return () => unsubscribe?.()
  }, [])

  const close = () => {
    const desktop = window.__YOGATIK_DESKTOP__
    if (desktop?.closeToolWindow) desktop.closeToolWindow('terminal')
    else window.close()
  }

  return (
    <TerminalDrawer
      open
      standalone
      conversationId={conversationId}
      onClose={close}
    />
  )
}
