// Sharing running apps on the internet. Everything goes through the runtime's
// "offload share" (run in the project's folder), which runs a Cloudflare
// connector next to the app on its host; Elsehost keeps what it last saw of
// each project's shares, reads them again in the background, and tells the
// window when they change.
//
// Shares are read every few seconds while one is starting, and less often
// otherwise; only for running projects, and only while the window is open.
// Tokens for the developer's own domain come from the token store and reach
// the runtime on standard input.

import type { PendingShare, ProjectShares, RuntimeShare, RuntimeShareList, ShareMetricsEntry, SharingSupport, StartShareInput } from '@shared/types'
import { run, runJson } from './runtime'
import type { TokenStore } from './tokens'

/** How often a running project's shares are read. */
const LIST_INTERVAL_MS = 15_000
/** How often a running project without shares is read (it may be shared from a terminal). */
const IDLE_INTERVAL_MS = 30_000
/** How often they're read while one is starting or has a problem. */
const BUSY_INTERVAL_MS = 3_000
/** Starting a share waits for its address, and for a quick link's name to resolve. */
const START_TIMEOUT_MS = 3 * 60_000

export interface ShareProject {
  id: string
  path: string
  /** Whether it runs now: only running projects have shares. */
  running: boolean
}

export interface SharesEvents {
  changed(shares: ProjectShares): void
}

export class Shares {
  private state = new Map<string, ProjectShares>()
  private reading = new Map<string, Promise<ProjectShares>>()
  private timers = new Map<string, NodeJS.Timeout>()
  private visible = true
  private supported: Promise<boolean> | undefined

  constructor(
    private readonly projects: () => ShareProject[],
    private readonly tokens: TokenStore,
    private readonly events: SharesEvents
  ) {}

  /** Whether the runtime can share ("offload share" is newer than some runtimes). */
  async support(): Promise<SharingSupport> {
    this.supported ??= run(['share', '--help'], { timeoutMs: 15_000 }).then(
      (result) => result.code === 0 && result.stdout.includes('Cloudflare'),
      () => false
    )
    const runtime = await this.supported
    if (!runtime) this.supported = undefined // Asked again, in case the runtime was updated.
    return { runtime, secureStorage: this.tokens.available() }
  }

  /** The runtime may have changed: it's asked again what it can do. */
  runtimeChanged(): void {
    this.supported = undefined
  }

  get(projectId: string): ProjectShares {
    return this.state.get(projectId) ?? { projectId, shares: [], pending: [] }
  }

  /** Reads a project's shares now (reads already under way are shared). */
  refresh(projectId: string): Promise<ProjectShares> {
    const project = this.projects().find((p) => p.id === projectId)
    if (!project) return Promise.resolve(this.get(projectId))
    if (!project.running) {
      // A stopped project's shares stopped with it.
      this.set({ ...this.get(projectId), shares: [], error: undefined })
      return Promise.resolve(this.get(projectId))
    }
    const under = this.reading.get(projectId)
    if (under) return under
    const reading = runJson<RuntimeShareList>(['share', 'list', '--json'], { cwd: project.path, timeoutMs: 60_000 })
      .then(
        (list) => this.set({ ...this.get(projectId), shares: list.shares ?? [], error: undefined, updatedAt: new Date().toISOString() }),
        (error: unknown) => this.set({ ...this.get(projectId), error: errorMessage(error) })
      )
      .finally(() => {
        this.reading.delete(projectId)
        this.schedule(projectId)
      })
    this.reading.set(projectId, reading)
    return reading
  }

  async start(projectId: string, input: StartShareInput): Promise<RuntimeShare> {
    const project = this.requireRunning(projectId)
    if (this.get(projectId).pending.some((p) => p.localPort === input.localPort)) throw new Error(`Port ${input.localPort} is being shared already.`)
    const args = ['share', '--json', String(input.localPort)]
    let stdin: string | undefined
    if (input.mode === 'domain') {
      if (!input.tokenId) throw new Error('Choose a Cloudflare tunnel.')
      stdin = (await this.tokens.reveal(input.tokenId)).token
      args.push('--token-stdin')
    }
    if (input.mode === 'quick' && input.keepHost) args.push('--keep-host')
    const pending: PendingShare = { localPort: input.localPort, mode: input.mode }
    this.set({ ...this.get(projectId), pending: [...this.get(projectId).pending, pending] })
    try {
      const share = await runJson<RuntimeShare>(args, { cwd: project.path, timeoutMs: START_TIMEOUT_MS, input: stdin })
      const current = this.get(projectId)
      this.set({ ...current, shares: [...current.shares.filter((s) => s.name !== share.name), share] })
      return share
    } finally {
      const current = this.get(projectId)
      this.set({ ...current, pending: current.pending.filter((p) => p !== pending) })
      void this.refresh(projectId)
    }
  }

  /** Stops shares by name, or all of them with null. */
  async stop(projectId: string, names: string[] | null): Promise<void> {
    const project = this.requireRunning(projectId)
    const args = ['share', 'stop', '--json', ...(names ? ['--', ...names] : ['--all'])]
    try {
      await runJson<{ stopped: string[] }>(args, { cwd: project.path, timeoutMs: 2 * 60_000 })
      const current = this.get(projectId)
      this.set({ ...current, shares: names ? current.shares.filter((s) => !names.includes(s.name)) : [] })
    } finally {
      void this.refresh(projectId)
    }
  }

  async metrics(projectId: string): Promise<ShareMetricsEntry[]> {
    const project = this.requireRunning(projectId)
    if (!this.get(projectId).shares.length) return []
    const result = await runJson<{ metrics: ShareMetricsEntry[] }>(['share', 'metrics', '--json'], { cwd: project.path, timeoutMs: 60_000 })
    return result.metrics ?? []
  }

  /** Follows projects starting and stopping: shares of stopped projects are gone. */
  reconcile(): void {
    const projects = this.projects()
    for (const projectId of this.state.keys()) {
      if (!projects.some((p) => p.id === projectId)) this.forget(projectId)
    }
    for (const project of projects) {
      const known = this.state.get(project.id)
      if (!project.running) {
        if (known?.shares.length || known?.error) this.set({ ...known, shares: [], error: undefined })
        clearTimeout(this.timers.get(project.id))
        this.timers.delete(project.id)
      } else if (!this.timers.has(project.id) && !this.reading.has(project.id)) {
        void this.refresh(project.id)
      }
    }
  }

  /** Reads less while the window is closed (shares keep running, and are read when it opens). */
  setVisible(visible: boolean): void {
    const was = this.visible
    this.visible = visible
    if (visible && !was) for (const project of this.projects()) if (project.running) void this.refresh(project.id)
  }

  stopAll(): void {
    for (const timer of this.timers.values()) clearTimeout(timer)
    this.timers.clear()
  }

  private schedule(projectId: string): void {
    clearTimeout(this.timers.get(projectId))
    this.timers.delete(projectId)
    const project = this.projects().find((p) => p.id === projectId)
    if (!project?.running || !this.visible) return
    const current = this.get(projectId)
    const busy = current.pending.length > 0 || current.shares.some((s) => s.state === 'starting' || s.state === 'error')
    const idle = !current.shares.length && !current.error
    this.timers.set(
      projectId,
      setTimeout(() => {
        this.timers.delete(projectId)
        void this.refresh(projectId)
      }, busy ? BUSY_INTERVAL_MS : idle ? IDLE_INTERVAL_MS : LIST_INTERVAL_MS)
    )
  }

  private requireRunning(projectId: string): ShareProject {
    const project = this.projects().find((p) => p.id === projectId)
    if (!project) throw new Error('Unknown project.')
    if (!project.running) throw new Error('Start the project first: only running apps can be shared.')
    return project
  }

  private set(shares: ProjectShares): ProjectShares {
    this.state.set(shares.projectId, shares)
    this.events.changed(shares)
    return shares
  }

  private forget(projectId: string): void {
    clearTimeout(this.timers.get(projectId))
    this.timers.delete(projectId)
    this.state.delete(projectId)
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
