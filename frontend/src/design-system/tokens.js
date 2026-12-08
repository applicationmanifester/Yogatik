/**
 * Yogatik Design System Tokens
 * Single source of truth for colors, spacing, typography, motion, shadows, radius.
 * All components should import from here instead of hardcoding values.
 */
export const tokens = {
  colors: {
    // Base
    bg: 'var(--bg-primary, #0a0e14)',
    bgElevated: 'var(--bg-elevated, #12161f)',
    panel: 'var(--bg-secondary, #111820)',
    panelHover: 'var(--bg-tertiary, #1a2233)',
    border: 'var(--border, #253040)',
    borderFocus: 'color-mix(in srgb, var(--accent, #ff6b35) 55%, transparent)',
    
    // Text
    text: 'var(--text-primary, #e4e8ee)',
    textSecondary: 'var(--text-secondary, #8899aa)',
    textMuted: 'var(--text-muted, #7d8fa3)',
    textInverse: 'var(--accent-text, #0a0e14)',
    
    // Brand
    brand: 'var(--accent, #ff6b35)',
    brandHover: 'var(--accent-hover, #ff8c5a)',
    brandLight: 'var(--accent-glow, rgba(255, 107, 53, 0.12))',
    brandMedium: 'color-mix(in srgb, var(--accent, #ff6b35) 25%, transparent)',
    brandStrong: 'color-mix(in srgb, var(--accent, #ff6b35) 40%, transparent)',
    
    // Semantic
    success: '#10b981',
    successLight: 'rgba(16, 185, 129, 0.12)',
    warning: '#f59e0b',
    warningLight: 'rgba(245, 158, 11, 0.12)',
    error: '#ef4444',
    errorLight: 'rgba(239, 68, 68, 0.12)',
    info: '#38bdf8',
    infoLight: 'rgba(56, 189, 248, 0.12)',
    
    // Accent follows Yogatik's theme-aware brand color.
    accent: 'var(--accent, #ff6b35)',
    accentHover: 'var(--accent-hover, #ff8c5a)',
    accentLight: 'var(--accent-glow, rgba(255, 107, 53, 0.12))',
    
    // Overlay
    overlay: 'var(--color-overlay, rgba(0, 0, 0, 0.6))',
    overlayStrong: 'var(--color-overlay-strong, rgba(0, 0, 0, 0.8))',
  },
  
  spacing: {
    0: 0,
    1: 4,
    2: 8,
    3: 12,
    4: 16,
    5: 20,
    6: 24,
    8: 32,
    10: 40,
    12: 48,
    16: 64,
  },
  
  radius: {
    none: 0,
    sm: 6,
    md: 10,
    lg: 14,
    xl: 18,
    '2xl': 24,
    full: 9999,
  },
  
  shadow: {
    none: 'none',
    sm: '0 1px 3px rgba(0,0,0,0.12), 0 1px 2px rgba(0,0,0,0.08)',
    md: '0 4px 12px rgba(0,0,0,0.18), 0 2px 6px rgba(0,0,0,0.12)',
    lg: '0 12px 28px rgba(0,0,0,0.25), 0 4px 12px rgba(0,0,0,0.15)',
    xl: '0 20px 40px rgba(0,0,0,0.3), 0 8px 16px rgba(0,0,0,0.18)',
    focus: '0 0 0 3px color-mix(in srgb, var(--accent, #ff6b35) 55%, transparent)',
    focusError: '0 0 0 3px rgba(239, 68, 68, 0.45)',
  },
  
  motion: {
    fast: '100ms cubic-bezier(0.2, 0, 0, 1)',
    base: '180ms cubic-bezier(0.16, 1, 0.3, 1)',
    slow: '280ms cubic-bezier(0.16, 1, 0.3, 1)',
    spring: '350ms cubic-bezier(0.34, 1.56, 0.64, 1)',
  },
  
  typography: {
    fontFamily: "'Inter', -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif",
    fontFamilyMono: "'JetBrains Mono', 'Fira Code', Consolas, monospace",
    
    // Font sizes (px)
    size: {
      xs: 11,
      sm: 13,
      base: 15,
      lg: 17,
      xl: 20,
      '2xl': 26,
      '3xl': 32,
      '4xl': 40,
    },
    
    // Font weights
    weight: {
      normal: 400,
      medium: 500,
      semibold: 600,
      bold: 700,
      extrabold: 800,
    },
    
    // Line heights
    leading: {
      tight: 1.15,
      snug: 1.35,
      normal: 1.55,
      relaxed: 1.75,
    },
    
    // Letter spacing
    tracking: {
      tight: '-0.02em',
      normal: '0',
      wide: '0.02em',
    },
  },
  
  zIndex: {
    base: 0,
    dropdown: 100,
    sticky: 200,
    modal: 300,
    popover: 400,
    tooltip: 500,
    toast: 600,
    max: 9999,
  },
  
  breakpoints: {
    sm: '640px',
    md: '768px',
    lg: '1024px',
    xl: '1280px',
    '2xl': '1536px',
  },
}

// CSS custom property generator for :root
export function generateCSSVariables(tokens) {
  const css = {}
  
  // Flatten tokens to CSS custom properties
  function flatten(obj, prefix = '') {
    for (const [key, value] of Object.entries(obj)) {
      const propName = prefix ? `--${prefix}-${key}` : `--${key}`
      if (value && typeof value === 'object' && !Array.isArray(value)) {
        flatten(value, prefix ? `${prefix}-${key}` : key)
      } else {
        css[propName] = value
      }
    }
  }
  
  flatten(tokens.colors, 'color')
  flatten(tokens.spacing, 'space')
  flatten(tokens.radius, 'radius')
  flatten(tokens.shadow, 'shadow')
  flatten(tokens.motion, 'motion')
  flatten(tokens.typography.size, 'text')
  flatten(tokens.typography.weight, 'font')
  flatten(tokens.typography.leading, 'leading')
  flatten(tokens.typography.tracking, 'tracking')
  flatten(tokens.zIndex, 'z')
  
  return css
}

export const cssVariables = generateCSSVariables(tokens)

export default tokens
