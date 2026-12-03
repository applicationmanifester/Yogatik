/**
 * impeccableContext.js — Inspired by pbakaus/impeccable
 *
 * Persistent PRODUCT.md & DESIGN.md context injection + Anti-"AI Slop" UI audit rules
 * so coding and UI agents stay strictly on-brand and ship polished interfaces.
 */

const PRODUCT_KEY = 'yogatik_impeccable_product_md'
const DESIGN_KEY = 'yogatik_impeccable_design_md'

export function getProductMd() {
  try {
    return localStorage.getItem(PRODUCT_KEY) || ''
  } catch {
    return ''
  }
}

export function setProductMd(content) {
  try {
    localStorage.setItem(PRODUCT_KEY, String(content || ''))
  } catch {
    // ignore storage errors
  }
}

export function getDesignMd() {
  try {
    return localStorage.getItem(DESIGN_KEY) || ''
  } catch {
    return ''
  }
}

export function setDesignMd(content) {
  try {
    localStorage.setItem(DESIGN_KEY, String(content || ''))
  } catch {
    // ignore storage errors
  }
}

export const IMPECCABLE_UI_AUDIT_PROMPT = `
IMPECCABLE UI CRITIQUE & ANTI-AI-SLOP CHECKLIST:
When generating or reviewing UI/frontend code, actively audit and eliminate generic "AI slop":
1. Typography & Hierarchy: Use intentional font pairings, clear scale contrast, and avoid generic default sizes.
2. Spacing & Rhythm: Use consistent spacing tokens; avoid cramped cards or arbitrary margins.
3. Color & Contrast: Ensure WCAG AA contrast; avoid unmotivated rainbow/neon gradients or generic purple-on-white defaults.
4. Interactive States: Every clickable element MUST have distinct hover, focus-visible, active, and disabled states.
5. Empty, Loading & Error States: Never leave async views without skeleton/loading, empty, and error states.
`.trim()

/**
 * Returns a system prompt addendum with PRODUCT.md, DESIGN.md, and UI quality rules
 * when configured or when UI/frontend work is detected.
 */
export function getImpeccableSystemPrompt(userPrompt = '') {
  const parts = []
  const productMd = getProductMd().trim()
  const designMd = getDesignMd().trim()

  if (productMd) {
    parts.push(`=== PRODUCT CONTEXT (PRODUCT.md) ===\n${productMd}`)
  }
  if (designMd) {
    parts.push(`=== DESIGN SYSTEM (DESIGN.md) ===\n${designMd}`)
  }

  const isUiTask = /\b(ui|ux|css|html|react|component|layout|button|modal|page|tailwind|design|style|frontend)\b/i.test(userPrompt)
  if (designMd || isUiTask) {
    parts.push(IMPECCABLE_UI_AUDIT_PROMPT)
  }

  return parts.join('\n\n')
}
