/**
 * Button — Primary interactive component built on design tokens
 * Replaces 15+ inline button styles across the codebase
 */
import React, { forwardRef } from 'react'
import { tokens } from '../tokens'

const baseStyles = {
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  gap: tokens.spacing[2],
  fontFamily: tokens.typography.fontFamily,
  fontSize: tokens.typography.size.sm,
  fontWeight: tokens.typography.weight.medium,
  lineHeight: tokens.typography.leading.normal,
  borderRadius: tokens.radius.md,
  border: 'none',
  cursor: 'pointer',
  transition: `background-color ${tokens.motion.fast}, color ${tokens.motion.fast}, box-shadow ${tokens.motion.fast}, transform ${tokens.motion.fast}, border-color ${tokens.motion.fast}`,
  whiteSpace: 'nowrap',
  userSelect: 'none',
}

const sizeStyles = {
  sm: { padding: `${tokens.spacing[1]} ${tokens.spacing[3]}`, minHeight: 32, fontSize: tokens.typography.size.xs },
  md: { padding: `${tokens.spacing[2]} ${tokens.spacing[4]}`, minHeight: 40, fontSize: tokens.typography.size.sm },
  lg: { padding: `${tokens.spacing[3]} ${tokens.spacing[6]}`, minHeight: 48, fontSize: tokens.typography.size.base },
}

const variantBaseStyles = {
  primary: {
    background: 'var(--accent-gradient, linear-gradient(135deg, var(--accent, #ff6b35), var(--accent-hover, #ff8c5a)))',
    color: 'var(--accent-text, var(--text-inverse, #0a0e14))',
    boxShadow: '0 4px 16px var(--accent-glow, rgba(255, 107, 53, 0.18))',
  },
  secondary: {
    background: 'var(--bg-secondary, var(--color-panel, #121824))',
    color: 'var(--text-primary, var(--color-text, #e8edf4))',
    border: '1px solid var(--border, var(--color-border, rgba(255,255,255,0.08)))',
  },
  ghost: {
    background: 'transparent',
    color: 'var(--text-primary, var(--color-text, #e8edf4))',
  },
  danger: {
    background: 'var(--color-error-light, rgba(239, 68, 68, 0.12))',
    color: 'var(--error, var(--color-error, #ef4444))',
  },
  outline: {
    background: 'transparent',
    color: 'var(--text-primary, var(--color-text, #e8edf4))',
    border: '1px solid var(--border, var(--color-border, rgba(255,255,255,0.08)))',
  },
}

const disabledStyles = {
  opacity: 0.45,
  cursor: 'not-allowed',
  transform: 'none',
}

function getVariantStyles(variant, disabled) {
  const base = variantBaseStyles[variant] || variantBaseStyles.secondary
  if (disabled) return { ...base, ...disabledStyles }
  return base
}

export const Button = forwardRef(function Button({
  children,
  variant = 'secondary',
  size = 'md',
  disabled = false,
  loading = false,
  fullWidth = false,
  leftIcon,
  rightIcon,
  onClick,
  type = 'button',
  className = '',
  style = {},
  'aria-label': ariaLabel,
  ...props
}, ref) {
  const combinedStyle = {
    ...baseStyles,
    ...sizeStyles[size],
    ...getVariantStyles(variant, disabled),
    width: fullWidth ? '100%' : 'auto',
    opacity: loading ? 0.8 : undefined,
    cursor: disabled || loading ? 'not-allowed' : 'pointer',
    ...style,
  }

  return (
    <button
      ref={ref}
      type={type}
      disabled={disabled || loading}
      onClick={onClick}
      className={['yoga-btn', `yoga-btn--${variant}`, className].filter(Boolean).join(' ')}
      style={combinedStyle}
      aria-label={ariaLabel}
      aria-busy={loading}
      aria-disabled={disabled || loading}
      {...props}
    >
      {loading && (
        <svg
          width={16}
          height={16}
          viewBox="0 0 24 24"
          fill="none"
          style={{ animation: 'spin 1s linear infinite' }}
          aria-hidden="true"
        >
          <circle
            cx="12"
            cy="12"
            r="10"
            stroke="currentColor"
            strokeWidth="3"
            strokeLinecap="round"
            strokeDasharray="31.4 31.4"
          />
        </svg>
      )}
      {!loading && leftIcon && <span style={{ display: 'flex' }}>{leftIcon}</span>}
      <span>{children}</span>
      {!loading && rightIcon && <span style={{ display: 'flex' }}>{rightIcon}</span>}
      <style jsx>{`
        @keyframes spin { to { transform: rotate(360deg); } }
      `}</style>
    </button>
  )
})

Button.displayName = 'Button'

export default Button
