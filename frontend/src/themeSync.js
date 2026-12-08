const THEME_KEY = 'yogatik_theme'
const EXPLICIT_THEME_KEY = 'yogatik_theme_explicit'
const VALID_THEMES = new Set(['light', 'dark', 'contrast'])

function resolveTheme() {
  try {
    const saved = localStorage.getItem(THEME_KEY)
    if (VALID_THEMES.has(saved)) return saved

    const legacy = localStorage.getItem('bgkai_theme')
    if (VALID_THEMES.has(legacy)) {
      localStorage.setItem(THEME_KEY, legacy)
      localStorage.removeItem('bgkai_theme')
      return legacy
    }
  } catch { /* Private browsing can disable storage; system preference still works. */ }

  return window.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
}

function applyTheme(theme) {
  if (!VALID_THEMES.has(theme)) return
  const root = document.documentElement
  root.setAttribute('data-theme', theme)
  document.body?.setAttribute('data-theme', theme)
  root.classList.remove('light', 'dark', 'contrast')
  root.classList.add(theme)
}

/** Keep standalone windows on the same persisted theme as the main Yogatik app. */
export function installThemeSync() {
  if (typeof window === 'undefined' || typeof document === 'undefined') return () => {}

  applyTheme(resolveTheme())

  const onStorage = (event) => {
    if (event.key === THEME_KEY) applyTheme(event.newValue)
    else if (event.key === null) applyTheme(resolveTheme())
  }
  window.addEventListener('storage', onStorage)

  const media = window.matchMedia?.('(prefers-color-scheme: dark)')
  const onSystemThemeChange = (event) => {
    try {
      if (localStorage.getItem(EXPLICIT_THEME_KEY) === 'true' || VALID_THEMES.has(localStorage.getItem(THEME_KEY))) return
    } catch { /* Continue with the system preference if storage is unavailable. */ }
    applyTheme(event.matches ? 'dark' : 'light')
  }
  media?.addEventListener?.('change', onSystemThemeChange)

  return () => {
    window.removeEventListener('storage', onStorage)
    media?.removeEventListener?.('change', onSystemThemeChange)
  }
}
