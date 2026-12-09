import { spawnSync } from 'node:child_process'
import { chmodSync, copyFileSync, existsSync, mkdirSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const frontendDir = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const repoRoot = resolve(frontendDir, '..')
const rustDir = join(repoRoot, 'rust')
const manifest = join(rustDir, 'Cargo.toml')
const binaryName = process.platform === 'win32' ? 'yogatik-accel.exe' : 'yogatik-accel'
const targetDir = process.env.CARGO_TARGET_DIR || join(rustDir, 'target')
const builtBinary = join(targetDir, 'release', binaryName)
const outputDir = join(frontendDir, 'bin', 'yogatik-accel')
const outputBinary = join(outputDir, binaryName)

const result = spawnSync('cargo', ['build', '--release', '--package', 'yogatik-accel', '--manifest-path', manifest], {
  cwd: repoRoot,
  stdio: 'inherit',
})

if (result.error) throw result.error
if (result.status !== 0) process.exit(result.status ?? 1)
if (!existsSync(builtBinary)) throw new Error(`Cargo reported success but did not create ${builtBinary}`)

mkdirSync(outputDir, { recursive: true })
copyFileSync(builtBinary, outputBinary)
if (process.platform !== 'win32') chmodSync(outputBinary, 0o755)
console.log(`Rust accelerator ready for packaging: ${outputBinary}`)
