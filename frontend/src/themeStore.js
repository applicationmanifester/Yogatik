/**
 * themeStore.js — Persisted dark-mode state using zustand.
 *
 * Stores the current theme ('light' | 'dark') in localStorage so it survives
 * reloads. Reads the system prefers-color-scheme on first load when no
 * preference has been saved yet.
 */

import { create } from 'zustand';
import { persist, createJSONStorage } from 'zustand/middleware';

function systemPrefersDark() {
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    ? window.matchMedia('(prefers-color-scheme: dark)').matches
    : false;
}

export const useThemeStore = create(
  persist(
    (set, get) => ({
      theme: 'system', // 'system' | 'light' | 'dark'

      setTheme: (theme) => set({
        theme,
        resolvedTheme: theme === 'system' ? (systemPrefersDark() ? 'dark' : 'light') : theme,
      }),

      // Resolve the effective theme (system -> light/dark based on media query)
      resolvedTheme: systemPrefersDark() ? 'dark' : 'light',

      // Re-evaluate resolved theme when system preference changes
      syncSystem: () => {
        if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
        const media = window.matchMedia('(prefers-color-scheme: dark)');
        const handler = () => {
          if (get().theme === 'system') {
            set({ resolvedTheme: media.matches ? 'dark' : 'light' });
          }
        };
        if (media.addEventListener) {
          media.addEventListener('change', handler);
          return () => media.removeEventListener('change', handler);
        }
        media.addListener?.(handler);
        return () => media.removeListener?.(handler);
      },
    }),
    {
      name: 'yogatik-theme',
      storage: createJSONStorage(() => localStorage),
      partialize: (state) => ({ theme: state.theme }),
    }
  )
);

// Initialize resolvedTheme from localStorage theme on first use
if (typeof window !== 'undefined') {
  const store = useThemeStore.getState();
  if (store.theme === 'system') {
    store.syncSystem();
  } else {
    const isDark = store.theme === 'dark';
    useThemeStore.setState({ resolvedTheme: isDark ? 'dark' : 'light' });
  }

  // Apply theme class to document root
  const applyTheme = (theme) => {
    const root = document.documentElement;
    root.classList.remove('light', 'dark');
    root.classList.add(theme);
    root.setAttribute('data-theme', theme);
  };

  applyTheme(useThemeStore.getState().resolvedTheme);
  useThemeStore.subscribe((state) => applyTheme(state.resolvedTheme));
}
