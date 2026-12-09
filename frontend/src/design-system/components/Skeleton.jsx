/**
 * Skeleton — Theme-aware loading placeholder with a subtle shimmer.
 * Variants: 'text' | 'circle' | 'block' | 'round'. Driven by design tokens.
 */
import React, { forwardRef } from 'react';
import { tokens } from '../tokens';

const base = {
  display: 'inline-block',
  background: tokens.colors.panelHover,
  borderRadius: tokens.radius.md,
  overflow: 'hidden',
  position: 'relative',
  color: 'transparent',
};

const shimmer = {
  position: 'absolute',
  inset: 0,
  transform: 'translateX(-100%)',
  background: 'linear-gradient(90deg, transparent, rgba(255,255,255,0.06), transparent)',
  animation: `skeleton-shimmer ${tokens.motion.slow} ease-in-out infinite`,
};

export const Skeleton = forwardRef(function Skeleton({
  variant = 'text',
  width,
  height,
  className = '',
  style = {},
}, ref) {
  const isCircle = variant === 'circle';
  const isRound = variant === 'round';

  const dims = {
    ...(width ? { width } : {}),
    ...(height ? { height } : {}),
    minHeight:
      variant === 'text'
        ? `${tokens.typography.size.base}px`
        : height || (isCircle ? '40px' : `${tokens.typography.size.base}px`),
    minWidth:
      variant === 'circle' ? '40px' : width || (isRound ? '40%' : undefined),
  };

  const borderRadius =
    isCircle || isRound ? tokens.radius.full : tokens.radius.md;

  return (
    <span
      ref={ref}
      className={['yoga-skeleton', `yoga-skeleton-${variant}`, className]
        .filter(Boolean)
        .join(' ')}
      style={{
        ...base,
        ...dims,
        borderRadius,
        ...style,
      }}
      aria-hidden="true"
    >
      <span style={shimmer} />
      <style dangerouslySetInnerHTML={{ __html: `
        @keyframes skeleton-shimmer {
          100% { transform: translateX(120%); }
        }
      `}} />
    </span>
  );
});

Skeleton.displayName = 'Skeleton';
export default Skeleton;
