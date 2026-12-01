import React, { memo, useCallback, useMemo } from 'react'
import { MessageBubble } from './MessageBubble'
import { StreamingMessage } from './StreamingMessage'
import { ToolResultCard } from './ToolResultCard'

export const MessageList = memo(function MessageList(props) {
  const shownMessages = props.shownMessages
  const allMessages = props.allMessages

  const lastUserIdx = useMemo(() => {
    for (let idx = allMessages.length - 1; idx >= 0; idx--) {
      if (allMessages[idx]?.role === 'user') return idx
    }
    return -1
  }, [allMessages])

  const bubbles = shownMessages.map((m, i) => {
    return React.createElement(MessageBubble, { key: i, msg: m })
  })

  return React.createElement('div', { className: 'message-list' }, bubbles)
})