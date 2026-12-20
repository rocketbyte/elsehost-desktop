#!/usr/bin/env node
// Puts the Elsehost runtime (the eh CLI + agent bundle) where the app and
// installers expect it: resources/runtime/<os>-<arch>/, using electron-builder's names
// (os: mac, win, linux; arch: x64, arm64). The CLI and agent bundle must come
// from the same build, because their versions have to match exactly.
//
// Usage:
//   node scripts/fetch-runtime.mjs
//       Copies a local runtime build for this computer, from
//       $ELSEHOST_RUNTIME_DIR or ../offload-runtime/build.
//
//   node scripts/fetch-runtime.mjs --release [--os mac] [--arch arm64 ...]
//       Downloads the release bundles for the runtime version pinned in
//       package.json ("elsehost.runtimeVersion") from the runtime's public
//       releases ("elsehost.runtimeRepository", the same bundles people
//       install the CLI from) and verifies them against the release's
//       SHA256SUMS. No token is needed.
//
//   node scripts/fetch-runtime.mjs --bundle-dir <dir> [--os ...] [--arch ...]
//       Same as --release, but reads bundles and SHA256SUMS from a local
//       directory (such as offload-runtime/build/release).
//
//   --runtime-version <v> overrides the pinned version, for example to test a
//   pre-release.

import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { chmod, copyFile, mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const pkg = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'))

const BUILDER_OS = { darwin: 'mac', win32: 'win', linux: 'linux' }
const GO_OS = { mac: 'darwin', win: 'windows', linux: 'linux' }
const GO_ARCH = { x64: 'amd64', arm64: 'arm64' }

const { values } = parseArgs({
  options: {
    release: { type: 'boolean', default: false },
    'bundle-dir': { type: 'string' },
    'runtime-version': { type: 'string' },
    os: { type: 'string', default: BUILDER_OS[process.platform] },
    arch: { type: 'string', multiple: true, default: [process.arch] }
  }
})

const fail = (message) => {
  console.error(message)
  process.exit(1)
}

if (!GO_OS[values.os]) fail(`Unsupported --os ${values.os} (use mac, win, or linux).`)
for (const arch of values.arch) if (!GO_ARCH[arch]) fail(`Unsupported --arch ${arch} (use x64 or arm64).`)

const exe = (os, name) => (os === 'win' ? `${name}.exe` : name)
/** The CLI's name in the app: eh. */
const executable = (os) => exe(os, 'eh')

/** The CLI in a runtime build or bundle: eh, or offload before the rename. */
async function findCli(dir, os) {
  for (const name of ['eh', 'offload']) {
    const path = join(dir, exe(os, name))
    if (await exists(path)) return path
  }
  return join(dir, executable(os))
}
const targetDir = (os, arch) => join(root, 'resources', 'runtime', `${os}-${arch}`)

async function exists(path) {
  return stat(path).then(
    () => true,
    () => false
  )
}

async function install(os, arch, cli, agents) {
  const target = targetDir(os, arch)
  await rm(target, { recursive: true, force: true })
  await mkdir(target, { recursive: true })
  await copyFile(cli, join(target, executable(os)))
  await copyFile(agents, join(target, 'offload-agents.tar.gz'))
  if (os !== 'win') await chmod(join(target, executable(os)), 0o755)
  console.log(`Runtime for ${os}-${arch} installed in ${target}`)
}

// ---------------------------------------------------------------------------
// Local development build
// ---------------------------------------------------------------------------

async function fromLocalBuild() {
  const source = resolve(process.env.ELSEHOST_RUNTIME_DIR ?? join(root, '..', 'offload-runtime', 'build'))
  const os = BUILDER_OS[process.platform]
  const cli = await findCli(source, os)
  const agents = join(source, 'offload-agents.tar.gz')
  for (const file of [cli, agents]) {
    if (!(await exists(file))) {
      fail(
        `Missing ${file}.\nBuild the runtime first (go run scripts/build.go in offload-runtime) or set ELSEHOST_RUNTIME_DIR.`
      )
    }
  }
  await install(os, process.arch, cli, agents)
}

// ---------------------------------------------------------------------------
// Release bundles
// ---------------------------------------------------------------------------

const version = values['runtime-version'] ?? pkg.elsehost?.runtimeVersion
const repository = pkg.elsehost?.runtimeRepository ?? 'rocketbyte/offload-releases'
const bundleName = (os, arch) => `offload_${GO_OS[os]}_${GO_ARCH[arch]}_v${version}.tar.gz`

function parseChecksums(text) {
  const sums = new Map()
  for (const line of text.split('\n')) {
    const match = /^([0-9a-f]{64})\s+\*?(\S+)$/.exec(line.trim())
    if (match) sums.set(match[2], match[1])
  }
  return sums
}

async function githubAsset(name) {
  const url = `https://github.com/${repository}/releases/download/v${version}/${name}`
  const download = await fetch(url, { redirect: 'follow' })
  if (download.status === 404) fail(`Runtime release v${version} has no ${name} (${url}). Is v${version} published in ${repository}?`)
  if (!download.ok) fail(`Unable to download ${name} (HTTP ${download.status}).`)
  return Buffer.from(await download.arrayBuffer())
}

/** Runs tar in a directory. */
function tar(cwd, args) {
  // COPYFILE_DISABLE keeps macOS tar from adding AppleDouble (._*) entries.
  execFileSync('tar', args, { cwd, stdio: 'inherit', env: { ...process.env, COPYFILE_DISABLE: '1' } })
}

/**
 * Installers carry agents for the servers people actually run projects on,
 * listed in package.json ("elsehost.agentPlatforms"). Release bundles are
 * built with the same list; a bundle with more agents (such as a local
 * release build of every platform) is slimmed down to it. A missing agent
 * only matters if someone connects to a server of that platform, and the
 * runtime reports that clearly.
 */
async function slimAgents(work, folder) {
  const bundle = join(work, folder, 'offload-agents.tar.gz')
  const keep = pkg.elsehost?.agentPlatforms
  if (!Array.isArray(keep) || keep.length === 0) return bundle
  const unpacked = `${folder}-agents`
  await mkdir(join(work, unpacked))
  tar(work, ['-xzf', join(folder, 'offload-agents.tar.gz'), '-C', unpacked])
  const available = new Set(await readdir(join(work, unpacked)))
  const missing = keep.filter((name) => !available.has(name))
  if (missing.length) fail(`The runtime release has no agents for: ${missing.join(', ')}.`)
  // Release bundles are built with exactly these agents; use them as they are.
  if (available.size === keep.length) return bundle
  const slim = `${folder}-agents.tar.gz`
  tar(join(work, unpacked), ['-czf', join('..', slim), ...keep])
  return join(work, slim)
}

async function fromBundles(readAsset) {
  if (!version) fail('Set "elsehost.runtimeVersion" in package.json.')
  const sums = parseChecksums((await readAsset('SHA256SUMS')).toString('utf8'))
  const work = await mkdtemp(join(tmpdir(), 'elsehost-runtime-'))
  try {
    for (const arch of values.arch) {
      const name = bundleName(values.os, arch)
      const data = await readAsset(name)
      const expected = sums.get(name)
      if (!expected) fail(`SHA256SUMS has no entry for ${name}.`)
      const actual = createHash('sha256').update(data).digest('hex')
      if (actual !== expected) fail(`Checksum mismatch for ${name}: expected ${expected}, got ${actual}.`)

      const folder = `${values.os}-${arch}`
      const extracted = join(work, folder)
      await writeFile(join(work, name), data)
      await mkdir(extracted)
      // Relative paths: GNU tar on Windows treats "C:\..." as a remote host.
      tar(work, ['-xzf', name, '-C', folder])
      const agents = await slimAgents(work, folder)
      const cli = await findCli(extracted, values.os)
      if (!(await exists(cli))) fail(`${name} has no CLI.`)
      await install(values.os, arch, cli, agents)
    }
  } finally {
    await rm(work, { recursive: true, force: true })
  }
}

if (values['bundle-dir']) {
  const dir = resolve(values['bundle-dir'])
  await fromBundles((name) => readFile(join(dir, name)))
} else if (values.release) {
  await fromBundles(githubAsset)
} else {
  await fromLocalBuild()
}
