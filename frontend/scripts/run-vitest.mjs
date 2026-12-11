// Vitest has no --configLoader flag and its default (esbuild) loader cannot run
// here — it leaves vitest.config.js.timestamp-*.mjs turds behind. So the config
// is imported directly and handed to vitest with config:false.
// It must NOT be re-declared inline: the old copy dropped setupFiles, so global
// DOMParser was missing under `npm test` only, and the search parsers silently
// fell back to bundling jsdom into the browser build.
import { createVitest } from 'vitest/node'
import config from '../vitest.config.js'

const args = process.argv.slice(2)
const watch = args.includes('--watch') || args.includes('-w')
const filters = args.filter(a => !a.startsWith('-'))

// The config goes in as viteOverrides: `test` inside CLI options is ignored, so
// the old inline copy silently ran every test in the NODE environment.
process.env.TEST = 'true'
process.env.VITEST = 'true'
process.env.NODE_ENV ??= 'test'

const reporter = process.env.VITEST_REPORTER
const vitest = await createVitest('test', {
  config: false,
  watch,
  run: !watch,
  ...(reporter ? { reporter } : {}),
}, config)
let exitCode = 0
try {
  await vitest.start(filters)
  exitCode = vitest.state.getCountOfFailedTests() ? 1 : 0
} catch (error) {
  console.error(error)
  exitCode = 1
}

if (!watch) {
  process.exitCode = exitCode
  // Vitest's exit() includes a teardown watchdog. startVitest() awaits close()
  // directly, so an open handle can otherwise prevent this script's process.exit
  // from ever running after the tests themselves have completed.
  await vitest.exit()
  process.exit(exitCode)
}
