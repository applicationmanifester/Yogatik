/**
 * EmptyState — Polished empty-state surface for views with no content yet.
 * Built on design tokens; opt-in glass styling + entrance animation.
 */
import React, { forwardRef } from 'react';
import { tokens } from '../tokens';

const rootStyles = {
  display: 'flex',
  flexDirection: 'column',
  alignItems: 'center',
  justifyContent: 'center',
  textAlign: 'center',
  padding: `${tokens.spacing[12]}px ${tokens.spacing[8]}px`,
  color: tokens.colors.textSecondary,
};

const iconWrapper = {
  width: 64,
  height: 64,
  borderRadius: tokens.radius['2xl'],
  background: tokens.colors.brandLight,
  color: tokens.colors.brand,
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  marginBottom: tokens.spacing[6],
  boxShadow: `0 0 24px ${tokens.colors.brandLight}`,
};

const titleStyles = {
  margin: 0,
  fontSize: tokens.typography.size.xl + 'px',
  fontWeight: tokens.typography.weight.semibold,
  color: tokens.colors.text,
  letterSpacing: tokens.typography.tracking.tight,
  lineHeight: tokens.typography.leading.snug,
};

const descStyles = {
  marginTop: tokens.spacing[2],
  fontSize: tokens.typography.size.sm + 'px',
  lineHeight: tokens.typography.leading.relaxed,
  color: tokens.colors.textMuted,
};

const actionsStyles = {
  display: 'flex',
  gap: tokens.spacing[3],
  marginTop: tokens.spacing[8],
};

export const EmptyState = forwardRef(function EmptyState({
  title = 'No messages yet',
  description = 'Start a conversation to get started.',
  icon,
  action,
  className = '',
  style = {},
}, ref) {
  return (
    <div
      ref={ref}
      className={['yoga-empty-state', className].filter(Boolean).join(' ')}
      style={{ ...rootStyles, ...style }}
      role="region"
      aria-label={title}
    >
      <div style={iconWrapper} aria-hidden="true">
        {icon || (
          <svg
            width="32"
            height="32"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.6"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
          </svg>
        )}
      </div>
      <h2 style={titleStyles}>{title}</h2>
      <p style={descStyles}>{description}</p>
      {action && (
        <div style={actionsStyles}>
          <button
            type="button"
            onClick={action.onClick}
            style={{
              ...{
                display: 'inline-flex',
                alignItems: 'center',
                gap: tokens.spacing[2],
                padding: `${tokens.spacing[2]}px ${tokens.spacing[5]}px`,
                borderRadius: tokens.radius.md,
                border: `1px solid ${tokens.colors.border}`,
                background: tokens.colors.bg,
                color: tokens.colors.text,
                fontFamily: tokens.typography.fontFamily,
                fontSize: tokens.typography.size.sm + 'px',
                fontWeight: tokens.typography.weight.medium,
                cursor: 'pointer',
                transition: `background ${tokens.motion.fast}, border-color ${tokens.motion.fast}, color ${tokens.motion.fast}`,
              },
              ...(action.disabled && { opacity: 0.5, cursor: 'not-allowed' }),
            }}
            disabled={action.disabled}
            aria-disabled={action.disabled}
          >
            {action.label}
          </button>
        </div>
      )}
    </div>
  );
});

EmptyState.displayName = 'EmptyState';
export default EmptyState;
