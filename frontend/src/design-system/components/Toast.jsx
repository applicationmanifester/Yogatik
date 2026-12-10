/**
 * Toast — Notification component built on design tokens
 *
 * Enhancements (UI improvements):
 *   - position prop ('bottom-right' | 'bottom-left' | 'top-right' | 'top-left')
 *   - maxToasts prop to bound the visible stack (default 5)
 *   - optional title rendered above the message (rich toasts)
 *   - position-aware slide-in animation (from the correct side / top)
 *   - progress bar pauses on hover
 *   - All existing props remain backward compatible (toast, onDismiss, onAction)
 */
import React, { useState } from 'react'
import { tokens } from '../tokens'
import { X, CheckCircle2, AlertCircle, Info } from 'lucide-react'

const Positions = {
  'bottom-right': { bottom: tokens.spacing[4], right: tokens.spacing[4] },
  'bottom-left': { bottom: tokens.spacing[4], left: tokens.spacing[4] },
  'top-right': { top: tokens.spacing[4], right: tokens.spacing[4] },
  'top-left': { top: tokens.spacing[4], left: tokens.spacing[4] },
}

const animationForPosition = (position) => {
  switch (position) {
    case 'bottom-right':
    case 'top-right':
      return {
        from: { opacity: 0, transform: 'translateX(100%) scale(0.95)' },
        to: { opacity: 1, transform: 'translateX(0) scale(1)' },
        name: 'slideInRight',
      }
    case 'bottom-left':
    case 'top-left':
      return {
        from: { opacity: 0, transform: 'translateX(-100%) scale(0.95)' },
        to: { opacity: 1, transform: 'translateX(0) scale(1)' },
        name: 'slideInLeft',
      }
    default:
      return {
        from: { opacity: 0, transform: 'translateX(100%) scale(0.95)' },
        to: { opacity: 1, transform: 'translateX(0) scale(1)' },
        name: 'slideInRight',
      }
  }
}

const containerStyles = (position = 'bottom-right') => {
  const pos = Positions[position] ?? Positions['bottom-right']
  return {
    position: 'fixed',
    ...pos,
    zIndex: tokens.zIndex.toast,
    display: 'flex',
    flexDirection:
      position === 'top-right' || position === 'top-left' ? 'column-reverse' : 'column',
    gap: tokens.spacing[2],
    pointerEvents: 'none',
    maxWidth: '420px',
    paddingTop:
      position === 'top-right' || position === 'top-left'
        ? `${tokens.spacing[4]}`
        : undefined,
    paddingBottom:
      position === 'bottom-right' || position === 'bottom-left'
        ? `${tokens.spacing[4]}`
        : undefined,
  }
}

const baseToastStyles = {
  display: 'flex',
  alignItems: 'flex-start',
  gap: tokens.spacing[3],
  padding: `${tokens.spacing[3]} ${tokens.spacing[4]}`,
  borderRadius: tokens.radius.lg,
  boxShadow: tokens.shadow.xl,
  border: `1px solid ${tokens.colors.border}`,
  pointerEvents: 'auto',
  minWidth: 280,
  maxWidth: '100%',
  transition: `transform ${tokens.motion.fast}, opacity ${tokens.motion.fast}`,
}

const hoverStyles = {
  transform: 'scale(1.02)',
  boxShadow: tokens.shadow['2xl'],
}

const variantStyles = {
  info: {
    background: tokens.colors.panel,
    borderColor: `color-mix(in srgb, ${tokens.colors.info} 30%, ${tokens.colors.border})`,
    color: tokens.colors.text,
  },
  success: {
    background: tokens.colors.panel,
    borderColor: `color-mix(in srgb, ${tokens.colors.success} 30%, ${tokens.colors.border})`,
    color: tokens.colors.text,
  },
  warning: {
    background: tokens.colors.panel,
    borderColor: `color-mix(in srgb, ${tokens.colors.warning} 30%, ${tokens.colors.border})`,
    color: tokens.colors.text,
  },
  error: {
    background: tokens.colors.panel,
    borderColor: `color-mix(in srgb, ${tokens.colors.error} 30%, ${tokens.colors.border})`,
    color: tokens.colors.text,
  },
}

const iconStyles = {
  flexShrink: 0,
  marginTop: 2,
}

const contentStyles = {
  flex: 1,
  minWidth: 0,
}

const titleStyles = {
  fontSize: tokens.typography.size.sm,
  fontWeight: tokens.typography.weight.semibold,
  lineHeight: tokens.typography.leading.normal,
  color: tokens.colors.text,
}

const messageStyles = {
  fontSize: tokens.typography.size.xs,
  lineHeight: tokens.typography.leading.normal,
  color: tokens.colors.textSecondary,
  wordBreak: 'break-word',
}

const actionsStyles = {
  display: 'flex',
  alignItems: 'center',
  gap: tokens.spacing[1],
  marginLeft: tokens.spacing[2],
  flexShrink: 0,
}

const actionButtonStyles = {
  padding: `${tokens.spacing[1]} ${tokens.spacing[2]}`,
  fontSize: tokens.typography.size.xs,
  fontWeight: tokens.typography.weight.medium,
  fontFamily: tokens.typography.fontFamily,
  borderRadius: tokens.radius.sm,
  border: 'none',
  cursor: 'pointer',
  transition: `background-color ${tokens.motion.fast}`,
}

const primaryActionStyles = {
  ...actionButtonStyles,
  background: tokens.colors.accent,
  color: '#fff',
}

const secondaryActionStyles = {
  ...actionButtonStyles,
  background: tokens.colors.bgElevated,
  color: tokens.colors.text,
  border: `1px solid ${tokens.colors.border}`,
}

const dismissButtonStyles = {
  ...actionButtonStyles,
  background: 'transparent',
  color: tokens.colors.textMuted,
  padding: tokens.spacing[1],
  lineHeight: 1,
}

const progressStyles = {
  position: 'absolute',
  bottom: 0,
  left: 0,
  height: 3,
  borderRadius: `0 0 ${tokens.radius.lg} ${tokens.radius.lg}`,
}

const variantProgressColors = {
  info: tokens.colors.info,
  success: tokens.colors.success,
  warning: tokens.colors.warning,
  error: tokens.colors.error,
}

export function Toast({ toast, onDismiss, onAction }) {
  const {
    id,
    message,
    title,
    variant = 'info',
    actions = [],
    progress,
    done,
    position = 'bottom-right',
  } = toast

  const [hovered, setHovered] = useState(false)
  const anim = animationForPosition(position)

  const style = {
    ...baseToastStyles,
    ...variantStyles[variant],
    ...(hovered ? hoverStyles : {}),
    ...(!done
      ? {
          animation: `${anim.name} ${tokens.motion.spring} forwards`,
          opacity: 1,
        }
      : {
          opacity: 0,
          transform: position.includes('right') ? 'translateX(120%)' : 'translateX(-120%)',
          transition: `transform ${tokens.motion.fast}, opacity ${tokens.motion.fast}`,
        }),
  }

  const IconComponent = {
    info: Info,
    success: CheckCircle2,
    warning: AlertCircle,
    error: AlertCircle,
  }[variant] || Info
  const boundedProgress = progress === null || progress === undefined
    ? null
    : Math.max(0, Math.min(1, Number(progress) || 0))

  return (
    <div
      className="toast"
      style={style}
      data-toast-id={id}
      role={variant === 'error' ? 'alert' : 'status'}
      aria-live={variant === 'error' ? 'assertive' : 'polite'}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
    >
      <IconComponent
        size={18}
        style={{ ...iconStyles, color: variantProgressColors[variant] }}
        aria-hidden="true"
      />
      <div style={contentStyles}>
        {title && <span style={titleStyles}>{title}</span>}
        <span style={messageStyles}>{message}</span>
      </div>

      {(actions.length > 0 || progress !== undefined) && (
        <div style={actionsStyles}>
          {actions.map((action, index) => (
            <button
              key={index}
              style={action.primary ? primaryActionStyles : secondaryActionStyles}
              onClick={() => {
                try {
                  action.onClick?.()
                } catch (err) {
                  console.error('Toast action error:', err)
                } finally {
                  if (action.keepOpen !== true) onDismiss(id)
                }
              }}
            >
              {action.label}
            </button>
          ))}
          <button
            style={dismissButtonStyles}
            onClick={() => onDismiss(id)}
            aria-label="Dismiss"
          >
            <X size={14} />
          </button>
        </div>
      )}

      {progress !== undefined && (
        <div
          style={{
            ...progressStyles,
            width: '100%',
            overflow: 'hidden',
            background: `color-mix(in srgb, ${variantProgressColors[variant]} 15%, transparent)`,
          }}
          role="progressbar"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={boundedProgress === null ? undefined : Math.round(boundedProgress * 100)}
          aria-label="Toast work progress"
        >
          <div
            style={{
              height: '100%',
              width: boundedProgress === null
                ? (hovered ? '100%' : '30%')
                : `${boundedProgress * 100}%`,
              background: variantProgressColors[variant],
              animation: boundedProgress === null && !hovered
                ? 'indeterminate 1.5s ease-in-out infinite'
                : undefined,
            }}
          />
        </div>
      )}

      <style jsx>{`
        @keyframes ${anim.name} {
          from { opacity: 0; transform: ${anim.from.transform}; }
          to { opacity: 1; transform: ${anim.to.transform}; }
        }
        @keyframes indeterminate {
          0% { transform: translateX(-100%) scaleX(0.3); }
          50% { transform: translateX(0) scaleX(0.6); }
          100% { transform: translateX(200%) scaleX(0.3); }
        }
      `}</style>
    </div>
  )
}

export function ToastContainer({
  toasts = [],
  onDismiss,
  position = 'bottom-right',
  maxToasts = 5,
}) {
  const visibleToasts = toasts.slice(-maxToasts)

  return (
    <div
      style={containerStyles(position)}
      aria-live="polite"
      aria-atomic="false"
    >
      {visibleToasts.map((toast) => (
        <Toast
          key={toast.id}
          toast={{ ...toast, position }}
          onDismiss={onDismiss}
        />
      ))}
    </div>
  )
}

export default ToastContainer
