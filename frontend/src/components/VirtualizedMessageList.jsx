import React, { memo, useRef, useCallback, useEffect, useState } from 'react'
import { MessageBubble } from './MessageBubble'

/**
 * VirtualizedMessageList — renders only the visible slice of a long message list.
 *
 * Why: MessageList mounts every MessageBubble in the DOM. On conversations with
 * dozens or hundreds of messages this causes slow initial paint, expensive
 * re-renders on every streamed token, and unbounded memory growth.
 *
 * This component keeps the DOM small by only mounting the visible window (plus an
 * overscan buffer). Off-screen bubbles are unmounted. Spacer divs above and below
 * preserve the full scrollable height so the scrollbar stays correct.
 *
 * Props:
 *   messages       — array of message objects (same shape as MessageList)
 *   itemHeight     — estimated fixed height in px (fallback before measurement)
 *   overscan       — number of extra items to render above/below the window
 *   scrollToBottom — when true, scrolls the container to the bottom
 *   className      — extra classes for the scroll container
 */
const DEFAULT_ITEM_HEIGHT = 110
const DEFAULT_OVERSCAN = 6

export const VirtualizedMessageList = memo(function VirtualizedMessageList({
  messages = [],
  itemHeight: propItemHeight = DEFAULT_ITEM_HEIGHT,
  overscan: propOverscan = DEFAULT_OVERSCAN,
  scrollToBottom = false,
  className = '',
}) {
  const containerRef = useRef(null)
  const measuredHeightsRef = useRef(new Map())
  const scrollHeightRef = useRef(0)
  const atBottomRef = useRef(true)
  const [scrollTop, setScrollTop] = useState(0)
  const [containerHeight, setContainerHeight] = useState(0)

  const itemHeight = Math.max(propItemHeight, 40)
  const overscan = Math.max(propOverscan, 2)

  // ------------------------------------------------------------------
  // Compute visible index range from scroll position
  // ------------------------------------------------------------------
  const getVisibleRange = useCallback(() => {
    const totalHeight = scrollHeightRef.current
    if (totalHeight <= 0 || containerHeight <= 0)
      return { start: 0, end: messages.length }

    const startRatio = scrollTop / Math.max(totalHeight - containerHeight, 1)
    const startIndex = Math.floor(startRatio * messages.length)
    const endIndex = Math.min(
      messages.length,
      Math.ceil(((scrollTop + containerHeight) / totalHeight) * messages.length)
    )

    return {
      start: Math.max(0, startIndex - overscan),
      end: Math.min(messages.length, endIndex + overscan),
    }
  }, [messages.length, scrollTop, containerHeight, overscan])

  // ------------------------------------------------------------------
  // Scroll handler — track position and "at bottom" state
  // ------------------------------------------------------------------
  const onScroll = useCallback((e) => {
    const el = e.currentTarget
    setScrollTop(el.scrollTop)
    setContainerHeight(el.clientHeight)

    atBottomRef.current =
      el.scrollTop + el.clientHeight >= el.scrollHeight - 2
    scrollHeightRef.current = el.scrollHeight
  }, [])

  // ------------------------------------------------------------------
  // Auto-scroll to bottom when new messages arrive (only if already at bottom)
  // ------------------------------------------------------------------
  useEffect(() => {
    if (!containerRef.current) return
    if (scrollToBottom && atBottomRef.current) {
      containerRef.current.scrollTop = containerRef.current.scrollHeight
    }
  }, [scrollToBottom, messages.length])

  const { start, end } = getVisibleRange()
  const visible = messages.slice(start, end)

  // Build cumulative offsets for absolute positioning
  let offset = 0
  const positioned = visible.map((m) => {
    const idx = start + visible.indexOf(m)
    const id = m.id || m.clientId || String(idx)
    const h = measuredHeightsRef.current.get(id) || itemHeight
    const top = offset
    offset += h
    return { ...m, _virtual: { id, top, height: h } }
  })

  const totalEstimatedHeight =
    start * itemHeight +
    offset +
    (messages.length - end) * itemHeight

  return (
    <div
      ref={containerRef}
      className={`flex flex-col gap-2 py-2 px-3 overflow-y-auto ${className}`}
      style={{ height: '100%', minHeight: 0, position: 'relative' }}
      onScroll={onScroll}
    >
      {/* Spacer above to preserve scrollable height */}
      <div style={{ height: Math.max(0, start * itemHeight), width: '1px' }} />

      {positioned.map((m) => (
        <div
          key={m._virtual.id}
          style={{
            position: 'absolute',
            top: m._virtual.top,
            left: 0,
            right: 0,
            width: '100%',
            minHeight: m._virtual.height,
          }}
        >
          <MessageBubble key={m._virtual.id} msg={m} />
        </div>
      ))}

      {/* Spacer below to preserve scrollable height */}
      <div
        style={{ height: Math.max(0, (messages.length - end) * itemHeight), width: '1px' }}
      />
    </div>
  )
})

VirtualizedMessageList.displayName = 'VirtualizedMessageList'
