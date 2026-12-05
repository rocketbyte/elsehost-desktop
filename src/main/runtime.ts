// Locates and runs the bundled offload runtime. Every invocation uses
// execFile/spawn with an argument array (never a shell), so user-provided
// values can't be interpreted as shell syntax.

import { execFile, spawn, type ChildProcess } from 'node:child_process'
import { constants } from 'node:fs'
import { access } from 'node:fs/promises'
import { homedir } from 'node:os'
import { delimiter, join } from 'node:path'
import { createInterface } from 'node:readline'
import { app } from 'electron'

const EXECUTABLE = process.platform === 'win32' ? 'offload.exe' : 'offload'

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
let cachedPath: string | undefined

export function setRuntimeOverride(path: string | undefined): void {
  overridePath = path || undefined
  cachedPath = undefined
}

async function isExecutable(path: string): Promise<boolean> {
  try {
    await access(path, process.platform === 'win32' ? constants.F_OK : constants.X_OK)
    return true
  } catch {
    return false
  }
}

/** Candidate locations, most preferred first. The bundled copy wins. */
function candidates(): string[] {
  const bundled = app.isPackaged
    ? join(process.resourcesPath, 'bin', EXECUTABLE)
    : join(app.getAppPath(), 'resources', 'runtime', `${BUILDER_OS[process.platform] ?? process.platform}-${process.arch}`, EXECUTABLE)
  const list = [bundled, join(homedir(), '.local', 'bin', EXECUTABLE)]
  for (const dir of (childEnv().PATH ?? '').split(delimiter)) {
    if (dir) list.push(join(dir, EXECUTABLE))
  }
  return overridePath ? [overridePath, ...list] : list
}

export async function locateRuntime(): Promise<string> {
  if (cachedPath) return cachedPath
  for (const path of candidates()) {
    if (await isExecutable(path)) {
      cachedPath = path
      return path
    }
  }
  throw new Error('The Elsehost runtime (offload) was not found. Reinstall the app or set its path in Settings.')
}

export interface RunResult {
  code: number
  stdout: string
  stderr: string
}

export interface RunOptions {
  cwd?: string
  timeoutMs?: number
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
    cachedPath = undefined
    return operation(await locateRuntime())
  }
}

export function run(args: string[], options: RunOptions = {}): Promise<RunResult> {
  return withRuntime((path) => runAt(path, args, options))
}

function runAt(path: string, args: string[], options: RunOptions): Promise<RunResult> {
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
        `The Elsehost runtime (${await locateRuntime()}) is older than this app and can’t run “offload ${args[0]}”. Update the runtime, then try again.`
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
  const result = await run(['version'], { timeoutMs: 10_000 })
  return result.stdout.trim()
}
