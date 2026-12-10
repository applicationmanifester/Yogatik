/**
 * Input — Form input component built on design tokens
 *
 * Enhancements (UI improvements):
 *   - size variants ('sm' | 'md' | 'lg') with token-driven padding/font-size/min-height
 *   - focus ring applied via :focus-visible behaviour (tracked with React state so it works with inline styles)
 *   - error border + focus ring applied automatically when `error` is present
 *   - optional `errorIcon` for inline validation icon in error state
 *   - disabled state keeps opacity + cursor + background tokens
 *   - All ARIA attributes preserved (aria-invalid, aria-describedby, aria-required)
 */
import React, { forwardRef, useId, useState } from 'react'
import { tokens } from '../tokens'

// Size scale — keeps the component consistent with the spacing/typography tokens.
const sizeScale = {
  sm: {
    fontSize: tokens.typography.size.xs,
    padding: `${tokens.spacing[1]} ${tokens.spacing[2]}`,
    minHeight: 32,
    gap: 4,
  },
  md: {
    fontSize: tokens.typography.size.sm,
    padding: `${tokens.spacing[2]} ${tokens.spacing[3]}`,
    minHeight: 40,
    gap: 6,
  },
  lg: {
    fontSize: tokens.typography.size.base,
    padding: `${tokens.spacing[3]} ${tokens.spacing[4]}`,
    minHeight: 48,
    gap: 8,
  },
}

const labelStyles = {
  display: 'block',
  fontSize: tokens.typography.size.xs,
  fontWeight: tokens.typography.weight.medium,
  color: tokens.colors.textSecondary,
  marginBottom: tokens.spacing[1],
}

const helperStyles = {
  display: 'block',
  fontSize: tokens.typography.size.xs,
  color: tokens.colors.textMuted,
  marginTop: tokens.spacing[1],
}

const iconStyles = {
  position: 'absolute',
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  color: tokens.colors.textMuted,
  pointerEvents: 'none',
  zIndex: 1,
}

export const Input = forwardRef(function Input({
  label,
  error,
  helperText,
  leftIcon,
  rightIcon,
  errorIcon,
  size = 'md',
  fullWidth = true,
  className = '',
  style = {},
  id: providedId,
  ...props
}, ref) {
  const generatedId = useId()
  const id = providedId || generatedId
  const errorId = error ? `${id}-error` : undefined
  const helperId = helperText && !error ? `${id}-helper` : undefined
  const describedBy = [errorId, helperId].filter(Boolean).join(' ') || undefined

  const [isFocused, setIsFocused] = useState(false)
  const isDisabled = props.disabled === true

  const sizeToken = sizeScale[size] ?? sizeScale.md

  const baseStyles = {
    width: '100%',
    fontFamily: tokens.typography.fontFamily,
    fontSize: sizeToken.fontSize,
    lineHeight: tokens.typography.leading.normal,
    color: tokens.colors.text,
    background: tokens.colors.panel,
    border: `1px solid ${tokens.colors.border}`,
    borderRadius: tokens.radius.md,
    padding: sizeToken.padding,
    minHeight: sizeToken.minHeight,
    outline: 'none',
    transition: `border-color ${tokens.motion.fast}, box-shadow ${tokens.motion.fast}, background-color ${tokens.motion.fast}`,
    boxSizing: 'border-box',
  }

  const focusStyles = {
    borderColor: tokens.colors.accent,
    boxShadow: tokens.shadow.focus,
  }

  const errorStyles = {
    borderColor: tokens.colors.error,
    boxShadow: tokens.shadow.focusError,
  }

  const disabledStyles = {
    opacity: 0.5,
    cursor: 'not-allowed',
    background: tokens.colors.bgElevated,
  }

  // Determine active styles: error takes precedence for border color; focus ring stacks on top.
  const inputStyle = {
    ...baseStyles,
    ...(isDisabled && disabledStyles),
    ...(error && errorStyles),
    ...(isFocused && !isDisabled && focusStyles),
    ...style,
  }

  return (
    <div style={{ width: fullWidth ? '100%' : 'auto' }} className={className}>
      {label && (
        <label htmlFor={id} style={labelStyles}>
          {label}
          {props.required && <span style={{ color: tokens.colors.error, marginLeft: 4 }}>*</span>}
        </label>
      )}
      <div style={{ display: 'flex', alignItems: 'center', position: 'relative' }}>
        {leftIcon && (
          <span
            style={{
              ...iconStyles,
              left: tokens.spacing[3],
            }}
            aria-hidden="true"
          >
            {leftIcon}
          </span>
        )}
        <input
          ref={ref}
          id={id}
          style={{
            ...inputStyle,
            paddingLeft: leftIcon ? tokens.spacing[8] : undefined,
            paddingRight: rightIcon || errorIcon ? tokens.spacing[8] : undefined,
          }}
          onFocus={() => setIsFocused(true)}
          onBlur={() => setIsFocused(false)}
          aria-invalid={error ? 'true' : 'false'}
          aria-describedby={describedBy}
          aria-required={props.required}
          {...props}
        />
        {rightIcon && (
          <span
            style={{
              ...iconStyles,
              right: tokens.spacing[3],
            }}
            aria-hidden="true"
          >
            {rightIcon}
          </span>
        )}
        {errorIcon && error && (
          <span
            style={{
              ...iconStyles,
              right: tokens.spacing[3],
              color: tokens.colors.error,
            }}
            aria-hidden="true"
          >
            {errorIcon}
          </span>
        )}
        {props.loading && (
          <span
            style={{
              ...iconStyles,
              right: tokens.spacing[3],
              color: tokens.colors.textMuted,
            }}
            aria-hidden="true"
          >
            <svg
              width={16}
              height={16}
              viewBox="0 0 24 24"
              fill="none"
              style={{ animation: 'spin 1s linear infinite' }}
            >
              <circle cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeDasharray="31.4 31.4" />
              <style jsx>{`@keyframes spin { to { transform: rotate(360deg); } }`}</style>
            </svg>
          </span>
        )}
      </div>
      {error && (
        <p id={errorId} style={{ ...helperStyles, color: tokens.colors.error }} role="alert">{error}</p>
      )}
      {helperText && !error && (
        <p id={helperId} style={helperStyles}>{helperText}</p>
      )}
    </div>
  )
})

Input.displayName = 'Input'
export default Input
