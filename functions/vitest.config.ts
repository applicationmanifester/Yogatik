// Consolidated vitest config — single source of truth for functions/ tests.
// Covers both TypeScript tests under src/ and legacy JS tests at package root.
import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts', '*.test.js'],
    globals: true,
    setupFiles: ['./test/setup.ts'],
  },
})