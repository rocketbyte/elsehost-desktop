#!/usr/bin/env node
// Copies the offload runtime (CLI + agent bundle) into resources/bin so it's
// bundled with the app. The CLI and agents must come from the same build:
// their versions have to match exactly.
//
// Source, in order: $ELSEHOST_RUNTIME_DIR, then ../offload-runtime/build.
// Release builds should point ELSEHOST_RUNTIME_DIR at the pinned, verified
// runtime release artifacts for the target platform.

import { chmod, copyFile, mkdir, stat } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const source = resolve(process.env.ELSEHOST_RUNTIME_DIR ?? join(root, '..', 'offload-runtime', 'build'))
const target = join(root, 'resources', 'bin')
const exe = process.platform === 'win32' ? 'offload.exe' : 'offload'

for (const file of [exe, 'offload-agents.tar.gz']) {
  try {
    await stat(join(source, file))
  } catch {
    console.error(`Missing ${join(source, file)}.\nBuild the runtime first (go run scripts/build.go in offload-runtime) or set ELSEHOST_RUNTIME_DIR.`)
    process.exit(1)
  }
}

await mkdir(target, { recursive: true })
await copyFile(join(source, exe), join(target, exe))
await copyFile(join(source, 'offload-agents.tar.gz'), join(target, 'offload-agents.tar.gz'))
if (process.platform !== 'win32') await chmod(join(target, exe), 0o755)
console.log(`Runtime copied from ${source} to ${target}`)
