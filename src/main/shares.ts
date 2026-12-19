// Sharing running apps on the internet. Everything goes through the runtime's
// "offload share" (run in the project's folder), which runs a Cloudflare
// connector next to the app on its host; Elsehost keeps what it last saw of
// each project's shares, reads them again in the background, and tells the
// window when they change.
//
// Shares are read every few seconds while one is starting, and less often
// otherwise; only for running projects, and only while the window is open.
// Cloudflare tokens for custom domains come from the token store and reach
// the runtime on standard input. A project's share actions run one at a time,
// since a custom domain's shares change one tunnel.

import type {
  CloudflareDomain,
  PendingShare,
  ProjectShares,
  RuntimeShare,
  RuntimeShareList,
  ShareMetricsEntry,
  ShareResult,
  SharingSupport,
  StartShareInput,
  StopShareResult
} from '@shared/types'
import { run, runJson } from './runtime'
import type { TokenStore } from './tokens'

/** How often a running project's shares are read. */
const LIST_INTERVAL_MS = 15_000
/** How often a running project without shares is read (it may be shared from a terminal). */
const IDLE_INTERVAL_MS = 30_000
/** How often they're read while one is starting or has a problem. */
const BUSY_INTERVAL_MS = 3_000
/** Starting shares waits for their addresses, and for their names to resolve. */
const START_TIMEOUT_MS = 5 * 60_000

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
  /** Each project's share actions, one after another. */
  private actions = new Map<string, Promise<unknown>>()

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
        (list) =>
          this.set({ ...this.get(projectId), shares: list.shares ?? [], ports: list.ports ?? [], error: undefined, updatedAt: new Date().toISOString() }),
        (error: unknown) => this.set({ ...this.get(projectId), error: errorMessage(error) })
      )
      .finally(() => {
        this.reading.delete(projectId)
        this.schedule(projectId)
      })
    this.reading.set(projectId, reading)
    return reading
  }

  /** Shares one port, or all of them, in one mode. */
  start(projectId: string, input: StartShareInput): Promise<ShareResult> {
    const project = this.requireRunning(projectId)
    const busy = this.get(projectId).pending.filter((p) => input.localPorts.includes(p.localPort))
    if (!input.all && busy.length) throw new Error(`Port ${busy[0]!.localPort} is being shared already.`)
    if (!input.all && input.localPorts.length !== 1) throw new Error('Choose one port to share.')
    const pending: PendingShare[] = input.localPorts.filter((port) => !busy.some((p) => p.localPort === port)).map((localPort) => ({ localPort, mode: input.mode }))
    this.set({ ...this.get(projectId), pending: [...this.get(projectId).pending, ...pending] })
    return this.serially(projectId, async () => {
      try {
        const args = ['share', '--json', ...(input.all ? ['--all'] : [String(input.localPorts[0])])]
        let stdin: string | undefined
        if (input.mode === 'domain') {
          if (!input.credentialId) throw new Error('Choose a Cloudflare account or tunnel.')
          const credential = await this.tokens.reveal(input.credentialId)
          stdin = credential.token
          if (credential.kind === 'account') {
            if (!input.domain) throw new Error('Choose a domain.')
            args.push('--domain', input.domain, '--api-token-stdin')
            if (input.hostname && !input.all) args.push('--hostname', input.hostname)
          } else {
            args.push('--token-stdin')
          }
        }
        if (input.keepHost) args.push('--keep-host')
        const output = await runJson<RuntimeShare | ShareResult>(args, { cwd: project.path, timeoutMs: START_TIMEOUT_MS, input: stdin })
        const result: ShareResult = 'shares' in output ? { shares: output.shares ?? [], problems: output.problems ?? [] } : { shares: [output], problems: [] }
        const current = this.get(projectId)
        const names = new Set(result.shares.map((share) => share.name))
        this.set({ ...current, shares: [...current.shares.filter((s) => !names.has(s.name)), ...result.shares] })
        return result
      } finally {
        const current = this.get(projectId)
        this.set({ ...current, pending: current.pending.filter((p) => !pending.includes(p)) })
        void this.refresh(projectId)
      }
    })
  }

  /**
   * Stops shares by name, or all of them with null. A custom domain's shares
   * on a connected account are stopped with that account's API token, which
   * removes their hostnames and DNS records too.
   */
  stop(projectId: string, names: string[] | null): Promise<StopShareResult> {
    const project = this.requireRunning(projectId)
    return this.serially(projectId, async () => {
      const chosen = this.get(projectId).shares.filter((share) => !names || names.includes(share.name))
      const accounts = new Set(chosen.filter((share) => share.mode === 'domain' && share.managed && share.account).map((share) => share.account!))
      if (accounts.size > 1) throw new Error('These shares use different Cloudflare accounts; stop them one account at a time.')
      const args = ['share', 'stop', '--json']
      let stdin: string | undefined
      const [account] = accounts
      if (account) {
        const credential = await this.tokens.accountFor(account)
        if (credential) {
          stdin = (await this.tokens.reveal(credential.id)).token
          args.push('--api-token-stdin')
        } else if (names) {
          throw new Error('This share was made with a Cloudflare account that isn’t connected here. Connect it in Settings → Cloudflare, or stop all of the project’s shares.')
        }
      }
      args.push(...(names ? ['--', ...names] : ['--all']))
      try {
        const result = await runJson<StopShareResult>(args, { cwd: project.path, timeoutMs: 2 * 60_000, input: stdin })
        const current = this.get(projectId)
        this.set({ ...current, shares: names ? current.shares.filter((s) => !names.includes(s.name)) : [] })
        return { stopped: result.stopped ?? [], warnings: result.warnings ?? [] }
      } finally {
        void this.refresh(projectId)
      }
    })
  }

  /** The domains an API token can share on, as Cloudflare reports them. */
  async domains(token: string): Promise<CloudflareDomain[]> {
    const result = await runJson<{ domains: { name: string; account: { id: string; name: string }; tunnels: boolean; problem?: string }[] }>(
      ['share', 'domains', '--json', '--api-token-stdin'],
      { timeoutMs: 60_000, input: token }
    )
    return (result.domains ?? []).map((domain) => ({
      name: domain.name,
      accountId: domain.account?.id ?? '',
      accountName: domain.account?.name ?? '',
      tunnels: domain.tunnels,
      ...(domain.problem ? { problem: domain.problem } : {})
    }))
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

  /** Runs a project's share actions one after another. */
  private serially<T>(projectId: string, action: () => Promise<T>): Promise<T> {
    const next = (this.actions.get(projectId) ?? Promise.resolve()).then(action, action)
    const settled = next.catch(() => undefined)
    this.actions.set(projectId, settled)
    void settled.then(() => {
      if (this.actions.get(projectId) === settled) this.actions.delete(projectId)
    })
    return next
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
