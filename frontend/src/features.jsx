/**
 * Feature switch registry for the Yogatik AI chat UI.
 *
 * Central place where every optional feature is declared with a shipped
 * default. Stored user preferences override defaults; only an explicit
 * `false` turns a feature off (undefined/null fall back to the default).
 *
 * Exports:
 *   FEATURES        — registry of { key, default, label, description }
 *   FEATURE_DEFAULTS — flat object of key → default value
 *   resolveFeatures(stored) — merge stored prefs over defaults
 *   isEnabled(features, key) — true unless explicitly false
 *   buzz(features, ms) — haptic pulse when haptics enabled & device supports
 *   FeaturePanel    — React settings UI to toggle feature flags
 */

export const FEATURES = {
  compare:   { default: false, label: 'Compare models', description: 'Side-by-side model comparison' },
  usage:     { default: true,  label: 'Usage stats',   description: 'Show token/cost usage per turn' },
  live:      { default: true,  label: 'Live mode',     description: 'Streaming responses enabled' },
  autoScan:  { default: false, label: 'Auto-scan',     description: 'Automatically scan pages for context' },
  tvVoice:   { default: false, label: 'TV voice',      description: 'Voice control for TV interface' },
  haptics:   { default: true,  label: 'Haptics',       description: 'Vibration feedback on actions' },
  darkMode:  { default: true,  label: 'Dark mode',     description: 'System dark theme' },
  citations: { default: true,  label: 'Citations',     description: 'Show source citations in answers' },
  artifacts: { default: true,  label: 'Artifacts',     description: 'Persistent side-panel for rich outputs' },
  voiceInput:{ default: true,  label: 'Voice input',   description: 'Microphone input in composer' },
  fileAttach:{ default: true,  label: 'File attach',   description: 'Attach files to messages' },
  slashCmds: { default: true,  label: 'Slash commands',description: '/' + 'slash command menu in composer' },
  deepResearch: { default: false, label: 'Deep Research', description: 'Multi-step autonomous web research with citations' },
  reasoningMode: { default: false, label: 'Reasoning Mode', description: 'o1-style chain-of-thought for complex problems' },
  customBots: { default: false, label: 'Custom Bots', description: 'Build and share GPT-style custom bots' },
  collaborativeCanvas: { default: false, label: 'Collaborative Canvas', description: 'Real-time collaborative document editing' },
  computerUse: { default: false, label: 'Computer Use Agent', description: 'Autonomous web navigation and task execution' },
  fineTuning: { default: false, label: 'Fine-Tuning', description: 'Train custom models on your own data' },
  ssoAdmin: { default: false, label: 'SSO + Admin Console', description: 'Enterprise SAML/OIDC and admin dashboard' },
};

export const FEATURE_DEFAULTS = Object.fromEntries(
  Object.entries(FEATURES).map(([k, v]) => [k, v.default])
);

/**
 * Merge stored user preferences over shipped defaults.
 * Missing keys fall back to their default. null/undefined stored → defaults.
 */
export function resolveFeatures(stored = {}) {
  if (!stored || typeof stored !== 'object') return { ...FEATURE_DEFAULTS };
  const merged = { ...FEATURE_DEFAULTS };
  for (const [key, value] of Object.entries(stored)) {
    if (key in FEATURE_DEFAULTS && value !== undefined) {
      merged[key] = value;
    }
  }
  return merged;
}

/**
 * Returns true unless the feature is explicitly set to false.
 * Missing / undefined → true (opt-out by default).
 */
export function isEnabled(features, key) {
  if (!features || typeof features !== 'object') return FEATURES[key]?.default ?? true;
  return features[key] !== false;
}

/**
 * Haptic pulse — fires only when haptics are enabled and the device
 * supports navigator.vibrate. Never throws.
 */
export function buzz(features, ms = 30) {
  if (!isEnabled(features, 'haptics')) return;
  try {
    if (typeof navigator !== 'undefined' && navigator.vibrate) {
      navigator.vibrate(ms);
    }
  } catch {
    // silence — haptics must never break the flow
  }
}

/* ===== React UI ===== */

import React, { useState } from 'react';

/**
 * FeaturePanel — settings UI to toggle feature flags on/off.
 * Renders a toggle list backed by the FEATURES registry. Changes are
 * persisted to localStorage under 'yogatik:features'.
 */
export function FeaturePanel({ className = 'feature-panel' } = {}) {
  const [features, setFeatures] = useState(() => {
    try {
      const raw = localStorage.getItem('yogatik:features');
      return raw ? resolveFeatures(JSON.parse(raw)) : { ...FEATURE_DEFAULTS };
    } catch {
      return { ...FEATURE_DEFAULTS };
    }
  });

  const toggle = (key) => {
    setFeatures((prev) => {
      const next = { ...prev, [key]: !prev[key] };
      try {
        localStorage.setItem('yogatik:features', JSON.stringify(next));
      } catch {
        // no-op — persistence is best-effort
      }
      return next;
    });
  };

  return (
    <section className={className} style={{ padding: 16, border: '1px solid #e5e7eb', borderRadius: 12, background: '#fff', color: '#111' }}>
      <h2 style={{ marginTop: 0, fontSize: 18, marginBottom: 12 }}>Features</h2>
      <ul style={{ listStyle: 'none', padding: 0, margin: 0, display: 'grid', gap: 8 }}>
        {Object.entries(FEATURES).map(([key, def]) => (
          <li key={key} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', fontSize: 14 }}>
            <span style={{ fontWeight: 500 }}>{def.label}</span>
            <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer', margin: 0, userSelect: 'none' }}>
              <input
                type="checkbox"
                checked={features[key] !== false}
                onChange={() => toggle(key)}
                style={{ width: 18, height: 18, accentColor: '#2563eb' }}
              />
              <span style={{ fontSize: 12, color: '#6b7280' }}>{def.description}</span>
            </label>
          </li>
        ))}
      </ul>
    </section>
  );
}
