// Runs "eh configure", which asks the developer's own Claude Code, with
// their Anthropic API key, to propose the project file, read-only. The runtime confines Claude Code and
// validates the proposal; the app only starts and cancels runs, shows their
// events, and applies or discards proposals when the developer asks. Nothing
// here ever starts the project.

import { spawn, type ChildProcess } from 'node:child_process'
import { parseConfigureEvent } from '@shared/configure'
import type { ConfigureCheck, ConfigureProposal, ConfigureUpdate } from '@shared/types'
import { childEnv, locateRuntime, run, runJson, streamProcess } from './runtime'

/** Longest a run may take, matching the runtime's default. */
const RUN_TIMEOUT_MS = 16 * 60_000

export class Configure {
  /** Running configure processes, by project folder. */
  private readonly runs = new Map<string, ChildProcess>()

  constructor(private readonly send: (update: ConfigureUpdate) => void) {}

  check(): Promise<ConfigureCheck> {
    return runJson<ConfigureCheck>(['configure', 'check', '--json'], { timeoutMs: 30_000 })
  }

  running(path: string): boolean {
    return this.runs.has(path)
  }

  /** Starts a run in the background; its events and end arrive through send. */
  async start(path: string, answers: string[], apiKey: string): Promise<void> {
    if (this.runs.has(path)) throw new Error('Claude Code is already configuring this project.')
    // The key goes on standard input, never in arguments or the environment.
    const args = ['configure', '--yes', '--json', '--api-key-stdin']
    for (const answer of answers) args.push('--answer', answer)
    const child = spawn(await locateRuntime(), args, { cwd: path, env: childEnv(), windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] })
    child.stdin?.on('error', () => undefined)
    child.stdin?.end(apiKey)
    this.runs.set(path, child)

    let lastError: string | undefined
    let stderr = ''
    void streamProcess(child, {
      timeoutMs: RUN_TIMEOUT_MS,
      onLine: (line, stream) => {
        if (stream === 'stderr') {
          if (stderr.length < 4000) stderr += line + '\n'
          return
        }
        const event = parseConfigureEvent(line)
        if (!event) return
        if (event.kind === 'error') lastError = event.title
        this.send({ path, event })
      }
    })
      .then((code) => {
        const message = code === 0 ? undefined : (lastError ?? lastLine(stderr) ?? `Configuring stopped (status ${code}).`)
        this.send({ path, done: { ok: code === 0, message } })
      })
      .catch((error: unknown) => this.send({ path, done: { ok: false, message: (error as Error).message } }))
      .finally(() => this.runs.delete(path))
  }

  /** Stops a run. The runtime stops Claude Code and removes any partial proposal. */
  cancel(path: string): void {
    this.runs.get(path)?.kill('SIGTERM')
  }

  cancelAll(): void {
    for (const child of this.runs.values()) child.kill('SIGTERM')
  }

  show(path: string): Promise<ConfigureProposal> {
    return runJson<ConfigureProposal>(['configure', 'show', '--json'], { cwd: path, timeoutMs: 30_000 })
  }

  async apply(path: string): Promise<void> {
    const result = await run(['configure', 'apply'], { cwd: path, timeoutMs: 60_000 })
    if (result.code !== 0) throw new Error(lastLine(result.stderr) ?? 'Couldn’t apply the proposal.')
  }

  async discard(path: string): Promise<void> {
    const result = await run(['configure', 'discard'], { cwd: path, timeoutMs: 30_000 })
    if (result.code !== 0) throw new Error(lastLine(result.stderr) ?? 'Couldn’t discard the proposal.')
  }
}

function lastLine(text: string): string | undefined {
  const line = text.trim().split('\n').pop()?.replace(/^Error:\s*/, '')
  return line || undefined
}
