/**
 * Yogatik — Accessible loading spinner component.
 * Use wherever async operations need a visible loading state.
 */
import React from 'react';

export default function LoadingSpinner({ size = 24, message = 'Loading...' }) {
  return (
    <div
      role="status"
      aria-label={message}
      className="loading-spinner"
      style={{
        display: 'inline-flex',
        flexDirection: 'column',
        alignItems: 'center',
        gap: 8,
        color: 'var(--muted-foreground, #6b7280)',
      }}
    >
      <div
        className="spinner"
        style={{
          width: size,
          height: size,
          border: '2px solid currentColor',
          borderTopColor: 'transparent',
          borderRadius: '50%',
          animation: 'spin 0.8s linear infinite',
        }}
      />
      <span style={{ fontSize: 12 }}>{message}</span>
    </div>
  );
}