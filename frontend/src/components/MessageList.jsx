import React, { memo } from 'react'
import { MessageBubble } from './MessageBubble'
import { VirtualizedMessageList } from './VirtualizedMessageList'

/**
 * MessageList — renders a stable list of MessageBubble children.
 *
 * Performance notes:
 * - Each bubble uses a stable key (msg.id || msg.clientId) so React can
 *   track identity when messages shift (append, insert, reorder). Using the
 *   array index as a key forces React to remount/re-render every bubble on
 *   every list change — that is the primary cause of "shifting chat slowed down".
 * - JSX elements instead of React.createElement avoid allocating new element
 *   objects on every render.
 * - Memoised: re-renders only when the shownMessages array reference changes.
 *   Individual bubbles are memoised inside MessageBubble (areMessageBubblePropsEqual).
 *
 * Virtual scrolling:
 * - When shownMessages.length exceeds VIRTUAL_THRESHOLD, the list switches to
 *   VirtualizedMessageList which only mounts visible bubbles + an overscan
 *   buffer. Off-screen bubbles are unmounted, keeping the DOM small and React
 *   reconciliation cheap for long conversations.
 */
const VIRTUAL_THRESHOLD = 20

export const MessageList = memo(function MessageList({ shownMessages, scrollToBottom }) {
  const useVirtual = shownMessages.length > VIRTUAL_THRESHOLD

  if (useVirtual) {
    return (
      <VirtualizedMessageList
        messages={shownMessages}
        scrollToBottom={scrollToBottom}
        className="flex flex-col gap-2 py-2 px-3"
      />
    )
  }

  return (
    <div className="flex flex-col gap-2 py-2 px-3">
      {shownMessages.map((m) => (
        <MessageBubble key={m.id || m.clientId} msg={m} />
      ))}
    </div>
  )
})
