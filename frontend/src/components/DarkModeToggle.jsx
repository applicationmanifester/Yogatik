/**
 * DarkModeToggle — theme switcher using the existing useThemeStore.
 *
 * Toggles between light / dark / system preferences. Persists choice to
 * localStorage via themeStore and applies a data-theme attribute on the
 * document root element so CSS variables respond automatically.
 *
 * Props:
 *   className — optional extra CSS class
 *   size      — button size: 'sm' | 'md' | 'lg' (default 'md')
 */

import React from 'react';
import { useThemeStore } from '../themeStore';

const SUN = (
  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <circle cx="12" cy="12" r="5" />
    <path d="M12 1v2M12 21v2M4.22 4.22l1.42 1.42M18.36 18.36l1.42 1.42M1 12h2M21 12h2M4.22 19.78l1.42-1.42M18.36 5.64l1.42-1.42" />
  </svg>
);

const MOON = (
  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79" />
  </svg>
);

const SYSTEM = (
  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <rect width="18" height="18" x="3" y="3" rx="2" ry="2" />
    <line x1="9" y1="9" x2="15" y2="15" />
    <line x1="15" y1="9" x2="9" y2="15" />
  </svg>
);

export default function DarkModeToggle({ className = '', size = 'md' } = {}) {
  const { theme, setTheme } = useThemeStore();

  const sizes = {
    sm: { padding: '4px 8px', fontSize: 14 },
    md: { padding: '6px 10px', fontSize: 15 },
    lg: { padding: '8px 12px', fontSize: 16 },
  }[size];

  const label =
    theme === 'dark' ? 'Switch to light mode' :
    theme === 'light' ? 'Switch to dark mode' :
    'Use system theme';

  const icon = theme === 'dark' ? SUN : theme === 'light' ? MOON : SYSTEM;

  return (
    <button
      className={className}
      onClick={() => {
        const next = theme === 'dark' ? 'light' : theme === 'light' ? 'system' : 'dark';
        setTheme(next);
      }}
      title={label}
      aria-label={label}
      style={{
        display: 'flex', alignItems: 'center', justifyContent: 'center',
        gap: 6, padding: sizes.padding, borderRadius: 10,
        border: '1px solid #d1d5db', background: '#f9fafb',
        color: '#374151', cursor: 'pointer', fontSize: sizes.fontSize,
        ':hover': { background: '#f3f4f6' },
        ':focus-visible': { outline: '2px solid #2563eb', outlineOffset: 2 },
      }}
    >
      {icon}
    </button>
  );
}
