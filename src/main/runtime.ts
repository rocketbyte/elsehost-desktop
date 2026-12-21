// Locates and runs the bundled Elsehost runtime (the eh CLI). Every invocation uses
// execFile/spawn with an argument array (never a shell), so user-provided
// values can't be interpreted as shell syntax.

import { execFile, spawn, type ChildProcess } from 'node:child_process'
import { constants } from 'node:fs'
import { access, realpath } from 'node:fs/promises'
import { homedir } from 'node:os'
import { delimiter, dirname, join } from 'node:path'
import { createInterface } from 'node:readline'
import { app } from 'electron'
import { canReplace, parseVersion } from '@shared/version'

const WINDOWS = process.platform === 'win32'
const exe = (name: string): string => (WINDOWS ? `${name}.exe` : name)

/** The runtime's executable: eh, as the app bundles it. */
export const EXECUTABLE = exe('eh')
/**
 * The names the runtime is installed under for the terminal. offload is
 * always among them (it's the name from before the rename), so it's what
 * the app keeps track of; eh and elsehost are added next to it.
 */
export const COMMAND_NAMES = ['eh', 'elsehost', 'offload'].map(exe)
/** The agent bundle that sits next to every copy of the runtime. */
export const AGENTS = 'offload-agents.tar.gz'

/** electron-builder's platform names, used for resources/runtime/<os>-<arch>. */
const BUILDER_OS: Partial<Record<NodeJS.Platform, string>> = { darwin: 'mac', win32: 'win', linux: 'linux' }

/**
 * GUI apps on macOS and Linux don't inherit the login shell's PATH, but ssh
 * configurations often rely on tools such as cloudflared from Homebrew.
 */
export function childEnv(): NodeJS.ProcessEnv {
  const parts = (process.env.PATH ?? '').split(delimiter).filter(Boolean)
  if (process.platform !== 'win32') {
    for (const dir of [
      '/opt/homebrew/bin',
      '/usr/local/bin',
      join(homedir(), '.local', 'bin'),
      // Docker Desktop's own folder, when it doesn't link into /usr/local/bin.
      join(homedir(), '.docker', 'bin'),
      '/usr/bin',
      '/bin',
      '/usr/sbin',
      '/sbin'
    ]) {
      if (!parts.includes(dir)) parts.push(dir)
    }
  }
  const env: NodeJS.ProcessEnv = { ...process.env, PATH: parts.join(delimiter) }
  // The runtime records which program ran a command in the project's
  // activity log, so the app can tell its own runs from a terminal's.
  env.OFFLOAD_CLIENT = 'Elsehost'
  // Never leak Electron's own switches into child processes.
  delete env.ELECTRON_RUN_AS_NODE
  delete env.NODE_OPTIONS
  return env
}

let overridePath: string | undefined
let resolved: Promise<ResolvedRuntime> | undefined

export function setRuntimeOverride(path: string | undefined): void {
  overridePath = path || undefined
  resetRuntime()
}

/** Forgets which runtime is used, so the next command looks again. */
export function resetRuntime(): void {
  resolved = undefined
}

export async function isExecutable(path: string): Promise<boolean> {
  try {
    await access(path, process.platform === 'win32' ? constants.F_OK : constants.X_OK)
    return true
  } catch {
    return false
  }
}

/** The runtime that ships with the app (or the development copy). */
export function bundledRuntimePath(): string {
  return app.isPackaged
    ? join(process.resourcesPath, 'bin', EXECUTABLE)
    : join(app.getAppPath(), 'resources', 'runtime', `${BUILDER_OS[process.platform] ?? process.platform}-${process.arch}`, EXECUTABLE)
}

/**
 * Where the runtime is installed for the terminal: by Elsehost or the
 * install scripts at these locations first, then anywhere on the PATH, as
 * offload, elsehost or eh.
 */
export function commandCandidates(): string[] {
  const installDir = WINDOWS
    ? join(process.env.LOCALAPPDATA ?? join(homedir(), 'AppData', 'Local'), 'Programs', 'offload')
    : join(homedir(), '.local', 'bin')
  const dirs = [installDir, ...(childEnv().PATH ?? '').split(delimiter).filter(Boolean)]
  const list: string[] = []
  // offload first: every install has it, and it's never another program.
  for (const name of [...COMMAND_NAMES].reverse()) {
    for (const dir of dirs) {
      const path = join(dir, name)
      if (!list.includes(path)) list.push(path)
    }
  }
  return list
}

/**
 * Whether a command found on the PATH is this runtime. eh and elsehost are
 * short, common names, so one is used only when its agent bundle is next to
 * it: another program called eh is never run.
 */
async function isRuntime(path: string, real: string): Promise<boolean> {
  const name = path.split(/[\\/]/).pop()?.toLowerCase()
  if (name === exe('offload')) return true
  return access(join(dirname(real), AGENTS)).then(
    () => true,
    () => false
  )
}

/** The runtime the terminal runs, other than the app's own copy. */
export async function terminalRuntime(): Promise<string | undefined> {
  const bundled = await realpath(bundledRuntimePath()).catch(() => bundledRuntimePath())
  for (const path of commandCandidates()) {
    if (!(await isExecutable(path))) continue
    const real = await realpath(path).catch(() => path)
    if (real !== bundled && (await isRuntime(path, real))) return path
  }
  return undefined
}

const versions = new Map<string, Promise<string | undefined>>()

/** Asks a runtime binary for its version, or undefined if it can't say. */
export function versionAt(path: string, fresh = false): Promise<string | undefined> {
  const cached = versions.get(path)
  if (cached && !fresh) return cached
  const pending = runAt(path, ['version'], { timeoutMs: 10_000 }).then(
    (result) => (result.code === 0 ? result.stdout.trim() || undefined : undefined),
    () => undefined
  )
  versions.set(path, pending)
  return pending
}

export type RuntimeSource = 'custom' | 'bundled' | 'terminal'

export interface ResolvedRuntime {
  path: string
  version?: string
  source: RuntimeSource
  bundledVersion?: string
}

/**
 * Chooses the runtime: a custom path if one is set; otherwise the bundled
 * runtime, unless the terminal's offload can stand in for it (the same
 * channel and at least as new). Using the newest runtime for both means the
 * app and the terminal share one background daemon and see the same
 * projects: a runtime only talks to a daemon of its exact version.
 */
async function resolveRuntime(): Promise<ResolvedRuntime> {
  if (overridePath) {
    if (!(await isExecutable(overridePath))) throw new Error(`The runtime at ${overridePath} can’t be run. Fix its path in Settings.`)
    return { path: overridePath, source: 'custom', version: await versionAt(overridePath, true) }
  }
  const bundled = bundledRuntimePath()
  const hasBundled = await isExecutable(bundled)
  const bundledVersion = hasBundled ? await versionAt(bundled) : undefined
  const terminal = await terminalRuntime()
  const terminalVersion = terminal ? await versionAt(terminal, true) : undefined
  if (hasBundled) {
    const own = parseVersion(bundledVersion)
    const other = parseVersion(terminalVersion)
    if (terminal && own && other && canReplace(other, own)) {
      return { path: terminal, version: terminalVersion, source: 'terminal', bundledVersion }
    }
    return { path: bundled, version: bundledVersion, source: 'bundled', bundledVersion }
  }
  if (terminal) return { path: terminal, version: terminalVersion, source: 'terminal' }
  throw new Error('The Elsehost runtime (eh) was not found. Reinstall the app or set its path in Settings.')
}

export function currentRuntime(): Promise<ResolvedRuntime> {
  resolved ??= resolveRuntime().catch((error) => {
    resolved = undefined
    throw error
  })
  return resolved
}

export async function locateRuntime(): Promise<string> {
  return (await currentRuntime()).path
}

export interface RunResult {
  code: number
  stdout: string
  stderr: string
}

export interface RunOptions {
  cwd?: string
  timeoutMs?: number
  /**
   * Written to the command's standard input, which is then closed. Secrets
   * (such as tunnel tokens) go this way, never in arguments or environment
   * variables, which other processes on the computer can read.
   */
  input?: string
}

/**
 * Runs an operation with the runtime's path. If the cached binary has
 * disappeared (an update, a rebuild, or a changed install), the location is
 * looked up again once instead of failing until the app restarts.
 */
async function withRuntime<T>(operation: (path: string) => Promise<T>): Promise<T> {
  try {
    return await operation(await locateRuntime())
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    resetRuntime()
    return operation(await locateRuntime())
  }
}

export function run(args: string[], options: RunOptions = {}): Promise<RunResult> {
  return withRuntime((path) => runAt(path, args, options))
}

export function runAt(path: string, args: string[], options: RunOptions): Promise<RunResult> {
  return new Promise((resolve, reject) => {
    const child = execFile(
      path,
      args,
      {
        cwd: options.cwd,
        env: childEnv(),
        timeout: options.timeoutMs ?? 60_000,
        maxBuffer: 16 * 1024 * 1024,
        windowsHide: true
      },
      (error, stdout, stderr) => {
        if (error && typeof error.code !== 'number') {
          if (error.killed) reject(new Error('The runtime took too long to respond.'))
          else reject(error)
          return
        }
        resolve({ code: typeof error?.code === 'number' ? error.code : 0, stdout, stderr })
      }
    )
    // Without input, standard input is closed at once, so a command that
    // would wait for it doesn't.
    child.stdin?.on('error', () => undefined)
    child.stdin?.end(options.input ?? '')
  })
}

/**
 * Runs a --json command. The runtime prints {"error": "..."} on failure, and
 * some commands (doctor) print a full result with a non-zero exit code.
 */
export async function runJson<T>(args: string[], options?: RunOptions): Promise<T> {
  const result = await run(args, options)
  let parsed: unknown
  try {
    parsed = JSON.parse(result.stdout)
  } catch {
    // A runtime older than the app doesn't have its newer commands.
    if (/unknown (command|flag)/.test(result.stderr)) {
      throw new Error(
        `The Elsehost runtime (${await locateRuntime()}) is older than this app and can’t run “eh ${args[0]}”. Update the runtime, then try again.`
      )
    }
    const message = result.stderr.trim().split('\n').pop()
    throw new Error(message || `The runtime exited with status ${result.code}.`)
  }
  if (parsed && typeof parsed === 'object' && 'error' in parsed && Object.keys(parsed).length === 1) {
    throw new Error(String((parsed as { error: unknown }).error))
  }
  return parsed as T
}

export interface StreamOptions extends RunOptions {
  onLine: (line: string, stream: 'stdout' | 'stderr') => void
}

/** Runs a command, streaming its output line by line. */
export function runStreaming(args: string[], options: StreamOptions): Promise<number> {
  return withRuntime((path) =>
    streamProcess(spawn(path, args, { cwd: options.cwd, env: childEnv(), windowsHide: true }), options)
  )
}

export function streamProcess(child: ChildProcess, options: StreamOptions): Promise<number> {
  return new Promise((resolve, reject) => {
    if (child.stdout) createInterface({ input: child.stdout }).on('line', (line) => options.onLine(line, 'stdout'))
    if (child.stderr) createInterface({ input: child.stderr }).on('line', (line) => options.onLine(line, 'stderr'))
    const timer = options.timeoutMs ? setTimeout(() => child.kill(), options.timeoutMs) : undefined
    child.once('error', (error) => {
      if (timer) clearTimeout(timer)
      reject(error)
    })
    child.once('close', (code) => {
      if (timer) clearTimeout(timer)
      resolve(code ?? 1)
    })
  })
}

export async function runtimeVersion(): Promise<string> {
  return (await currentRuntime()).version ?? ''
}
