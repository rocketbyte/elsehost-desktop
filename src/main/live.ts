// Live status for hosts and projects, pushed to the renderer as it changes.
//
// Performance notes:
// - Host inspections poll only while a window is visible, never overlap, and
//   back off when a host is offline.
// - Project status comes from a local dry run (no SSH), so it's cheap.
// - Log lines are batched before being sent to the renderer.

import { spawn, type ChildProcess } from 'node:child_process'
import type {
  Host,
  HostStatus,
  LiveSnapshot,
  LogLine,
  LogStream,
  Project,
  ProjectStatus,
  RuntimeHostInfo,
  RuntimePlan
} from '@shared/types'
import { computeHealth, isValidContainerName } from '@shared/logic'
import { childEnv, run, runJson, runStreaming, streamProcess } from './runtime'
import type { Store } from './store'

export interface LiveEvents {
  hostStatus(status: HostStatus): void
  projectStatus(status: ProjectStatus): void
  logs(lines: LogLine[]): void
}

const OFFLINE_BACKOFF = 3
const MAX_ACTIVITY_LINES = 400

export class Live {
  private hosts = new Map<string, HostStatus>()
  private projects = new Map<string, ProjectStatus>()
  private inFlight = new Map<string, Promise<void>>()
  private timer: NodeJS.Timeout | undefined
  private visible = true
  private tick = 0
  private pendingLogs: LogLine[] = []
  private logTimer: NodeJS.Timeout | undefined
  private followers = new Map<string, ChildProcess>()
  private activity = new Map<string, LogLine[]>()

  constructor(
    private readonly store: Store,
    private readonly events: LiveEvents
  ) {}

  // -------------------------------------------------------------------------
  // Lifecycle
  // -------------------------------------------------------------------------

  start(): void {
    this.reconcile()
    void this.pollAll(true)
    this.schedule()
  }

  stop(): void {
    clearTimeout(this.timer)
    for (const child of this.followers.values()) child.kill()
    this.followers.clear()
  }

  /** Pauses polling while no window is visible. */
  setVisible(visible: boolean): void {
    const resumed = visible && !this.visible
    this.visible = visible
    if (resumed) void this.pollAll(true)
  }

  /** Call after the store changes so new items appear and removed ones go. */
  reconcile(): void {
    const { hosts, projects } = this.store.get()
    for (const host of hosts) {
      if (!this.hosts.has(host.id)) {
        this.setHost({ hostId: host.id, health: 'unknown', refreshing: false })
        void this.refreshHost(host.id)
      }
    }
    for (const id of this.hosts.keys()) if (!hosts.some((h) => h.id === id)) this.hosts.delete(id)
    for (const project of projects) {
      if (!this.projects.has(project.id)) {
        this.setProject({ projectId: project.id, state: 'stopped' })
        void this.refreshProject(project.id)
      }
    }
    for (const id of this.projects.keys()) if (!projects.some((p) => p.id === id)) this.projects.delete(id)
  }

  snapshot(): LiveSnapshot {
    return { hosts: [...this.hosts.values()], projects: [...this.projects.values()] }
  }

  activityFor(projectId: string): LogLine[] {
    return this.activity.get(`project:${projectId}`) ?? []
  }

  private schedule(): void {
    clearTimeout(this.timer)
    const seconds = this.store.get().settings.pollIntervalSeconds
    this.timer = setTimeout(() => {
      if (this.visible) void this.pollAll(false)
      this.schedule()
    }, seconds * 1000)
  }

  /** Re-arms the timer, for example after the interval setting changes. */
  reschedule(): void {
    this.schedule()
  }

  private async pollAll(force: boolean): Promise<void> {
    this.tick++
    const { hosts, projects } = this.store.get()
    for (const host of hosts) {
      const status = this.hosts.get(host.id)
      // Offline hosts are retried less often to avoid hammering timeouts.
      if (!force && status?.health === 'offline' && this.tick % OFFLINE_BACKOFF !== 0) continue
      void this.refreshHost(host.id)
    }
    for (const project of projects) await this.refreshProject(project.id)
  }

  // -------------------------------------------------------------------------
  // Hosts
  // -------------------------------------------------------------------------

  private host(id: string): Host | undefined {
    return this.store.get().hosts.find((h) => h.id === id)
  }

  private setHost(status: HostStatus): void {
    this.hosts.set(status.hostId, status)
    this.events.hostStatus(status)
  }

  refreshHost(hostId: string): Promise<void> {
    const existing = this.inFlight.get(hostId)
    if (existing) return existing
    const promise = this.inspect(hostId).finally(() => this.inFlight.delete(hostId))
    this.inFlight.set(hostId, promise)
    return promise
  }

  private async inspect(hostId: string): Promise<void> {
    const host = this.host(hostId)
    if (!host) return
    const previous = this.hosts.get(hostId)
    this.setHost({
      ...(previous ?? { hostId, health: 'unknown' }),
      health: previous?.info || previous?.health === 'offline' ? previous.health : 'connecting',
      refreshing: true
    })
    try {
      const info = await runJson<RuntimeHostInfo>(['inspect', '--json', host.sshTarget], { timeoutMs: 60_000 })
      if (!this.host(hostId)) return
      this.setHost({ hostId, info, refreshing: false, updatedAt: new Date().toISOString(), ...computeHealth(info, undefined) })
    } catch (error) {
      if (!this.host(hostId)) return
      const message = error instanceof Error ? error.message : String(error)
      // Keep the last known info so the UI can show stale data, marked offline.
      this.setHost({
        hostId,
        info: previous?.info,
        error: message,
        refreshing: false,
        updatedAt: new Date().toISOString(),
        ...computeHealth(undefined, message)
      })
    }
  }

  // -------------------------------------------------------------------------
  // Projects
  // -------------------------------------------------------------------------

  private project(id: string): Project | undefined {
    return this.store.get().projects.find((p) => p.id === id)
  }

  private setProject(status: ProjectStatus): void {
    this.projects.set(status.projectId, status)
    this.events.projectStatus(status)
  }

  /**
   * Reads every project's plan again, such as when the window regains focus
   * after the user edited offload.yml. Calls within a few seconds are merged.
   */
  refreshProjects(): void {
    const now = Date.now()
    if (now - this.lastProjectsRefresh < 3_000) return
    this.lastProjectsRefresh = now
    for (const project of this.store.get().projects) void this.refreshProject(project.id)
  }
  private lastProjectsRefresh = 0

  /** Reads a project's plan and whether it's running. Local only. */
  async refreshProject(projectId: string): Promise<void> {
    const project = this.project(projectId)
    const current = this.projects.get(projectId)
    if (!project || current?.state === 'starting' || current?.state === 'stopping') return
    const host = this.host(project.hostId)
    if (!host) {
      this.setProject({ projectId, state: 'error', error: 'This project’s host was removed.' })
      return
    }
    try {
      const plan = await preview(project.path, host.sshTarget, true)
      const after = this.projects.get(projectId)
      if (after?.state === 'starting' || after?.state === 'stopping') return
      this.setProject({ projectId, state: plan.running ? 'running' : 'stopped', plan })
    } catch (error) {
      this.setProject({ projectId, state: 'error', plan: current?.plan, error: errorMessage(error) })
    }
  }

  async startProject(projectId: string): Promise<void> {
    const project = this.project(projectId)
    const host = project && this.host(project.hostId)
    if (!project || !host) throw new Error('Unknown project.')
    await this.transition(project, 'starting', ['up', host.sshTarget], `Starting on ${host.name}…`)
    this.store.update((draft) => {
      const saved = draft.projects.find((p) => p.id === projectId)
      if (saved) saved.lastStartedAt = new Date().toISOString()
    })
    void this.refreshHost(host.id)
  }

  async stopProject(projectId: string): Promise<void> {
    const project = this.project(projectId)
    if (!project) throw new Error('Unknown project.')
    await this.transition(project, 'stopping', ['down'], 'Stopping…')
    void this.refreshHost(project.hostId)
  }

  private async transition(
    project: Project,
    state: 'starting' | 'stopping',
    args: string[],
    banner: string
  ): Promise<void> {
    const current = this.projects.get(project.id)
    if (current?.state === 'starting' || current?.state === 'stopping') throw new Error('Please wait for the current action to finish.')
    const source = `project:${project.id}`
    this.setProject({ projectId: project.id, state, plan: current?.plan })
    this.log(source, 'system', banner)
    let lastLine = ''
    try {
      const code = await runStreaming(args, {
        cwd: project.path,
        timeoutMs: 10 * 60_000,
        onLine: (line, stream) => {
          if (line.trim()) lastLine = line.trim()
          this.log(source, stream, line)
        }
      })
      this.log(source, 'system', code === 0 ? 'Done.' : `Failed (exit status ${code}).`)
      this.setProject({ projectId: project.id, state: 'stopped', plan: current?.plan })
      await this.refreshProject(project.id)
      if (code !== 0) {
        const after = this.projects.get(project.id)
        this.setProject({ projectId: project.id, state: 'error', plan: after?.plan, error: lastLine || 'The action failed.' })
        throw new Error(lastLine || 'The action failed.')
      }
    } catch (error) {
      if (this.projects.get(project.id)?.state === state) {
        this.setProject({ projectId: project.id, state: 'error', plan: current?.plan, error: errorMessage(error) })
      }
      throw error
    }
  }

  // -------------------------------------------------------------------------
  // Logs
  // -------------------------------------------------------------------------

  private log(source: string, stream: LogStream, text: string): void {
    const line: LogLine = { source, stream, text, at: Date.now() }
    if (source.startsWith('project:')) {
      const lines = this.activity.get(source) ?? []
      lines.push(line)
      if (lines.length > MAX_ACTIVITY_LINES) lines.splice(0, lines.length - MAX_ACTIVITY_LINES)
      this.activity.set(source, lines)
    }
    this.pendingLogs.push(line)
    this.logTimer ??= setTimeout(() => {
      this.logTimer = undefined
      const batch = this.pendingLogs
      this.pendingLogs = []
      this.events.logs(batch)
    }, 80)
  }

  /** Streams a container's logs over SSH until stopped. */
  followContainer(hostId: string, containerName: string): string {
    const host = this.host(hostId)
    if (!host) throw new Error('Unknown host.')
    if (!isValidContainerName(containerName)) throw new Error('Invalid container name.')
    const source = `container:${hostId}:${containerName}`
    this.stopFollowing(source)
    const child = spawn(
      'ssh',
      ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=20', '--', host.sshTarget, 'docker', 'logs', '--follow', '--tail', '500', containerName],
      { env: childEnv(), windowsHide: true }
    )
    this.followers.set(source, child)
    this.log(source, 'system', `Following logs for ${containerName} on ${host.name}…`)
    streamProcess(child, { onLine: (line, stream) => this.log(source, stream, line) })
      .then((code) => {
        if (this.followers.get(source) === child) {
          this.followers.delete(source)
          this.log(source, 'system', `Log stream ended (exit status ${code}).`)
        }
      })
      .catch((error) => this.log(source, 'system', `Unable to read logs: ${errorMessage(error)}`))
    return source
  }

  stopFollowing(source: string): void {
    const child = this.followers.get(source)
    if (child) {
      this.followers.delete(source)
      child.kill()
    }
  }
}

/** Runs the runtime's dry run for a folder. */
export async function preview(path: string, sshTarget: string, skipChecks: boolean): Promise<RuntimePlan> {
  const args = ['up', '--dry-run', '--json']
  if (skipChecks) args.push('--skip-checks')
  args.push(sshTarget)
  return runJson<RuntimePlan>(args, { cwd: path, timeoutMs: skipChecks ? 30_000 : 90_000 })
}

export async function checkHost(sshTarget: string) {
  return runJson<import('@shared/types').RuntimeReport>(['doctor', '--json', '--host-only', sshTarget], {
    timeoutMs: 90_000
  })
}

export { run }

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
