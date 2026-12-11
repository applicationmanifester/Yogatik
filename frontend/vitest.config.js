import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    environment: 'jsdom',          // DOMParser for the search/extract parsers
    include: ['src/**/*.test.{js,jsx}'],
    // Bound parallelism so per-file jsdom startup does not serialize the suite
    // for several minutes, while keeping CI memory use predictable.
    setupFiles: ['./test-setup.js'],
    pool: 'forks',
    fileParallelism: true,
    maxWorkers: 4,
  },
})
