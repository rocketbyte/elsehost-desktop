// Live status for hosts and projects, pushed to the renderer as it changes.
//
// Projects follow the runtime, whichever client drives it: a project started
// or stopped in a terminal shows up at once, with its output.
// - Each project's folder is watched (see watch.ts). The lock file says
//   whether it runs; the activity log (.offload/activity.log, written by the
//   runtime for every client) carries each run's output and says when a run
//   starts and ends.
// - The activity log is the project's history, so it survives restarts of
//   the app. The app's own runs are shown live from their output, and
//   skipped when they arrive through the log.
//
// Performance notes:
// - Host inspections poll only while a window is visible, never overlap, and
//   back off when a host is offline.
// - Project plans come from a local dry run (no SSH). They're read again
//   when the files they come from change, and otherwise once a minute.
// - Log lines are batched before being sent to the renderer.

import { spawn, type ChildProcess } from 'node:child_process'
import { open, stat } from 'node:fs/promises'
import { join } from 'node:path'
import type {
  Host,
  HostStatus,
  LiveSnapshot,
  LogLine,
  LogStream,
  PortCheck,
  PortMove,
  Project,
  ProjectStatus,
  RuntimeHostInfo,
  RuntimePlan
} from '@shared/types'
import { computeHealth, isLocalHost, isValidContainerName } from '@shared/logic'
import { ACTIVITY_FILE, ELSEHOST_CLIENT, describeEntry, isRunEnd, isRunStart, processOfRun, splitActivity, transitionOf } from '@shared/activity'
import { PROJECT_FILES, STATE_DIRS, stateDir } from './project-file'
import { childEnv, run, runJson, runStreaming, streamProcess } from './runtime'
import type { Store } from './store'
import { ProjectWatch, type ProjectChange } from './watch'

export interface LiveEvents {
  hostStatus(status: HostStatus): void
  projectStatus(status: ProjectStatus): void
  logs(lines: LogLine[]): void
  /** A project's whole activity, replacing what was shown. */
  activity(source: string, lines: LogLine[]): void
}

const OFFLINE_BACKOFF = 3
const MAX_ACTIVITY_LINES = 1000
/** How much of the activity log is read when the app starts. */
const ACTIVITY_TAIL_BYTES = 256 * 1024
/** Plans are read again at least this often, in case a change wasn't seen. */
const PLAN_MAX_AGE_MS = 60_000
/** How often a terminal's run in progress is checked for having ended without a word (such as Ctrl-C). */
const RUN_CHECK_MS = 2_000

/** A run of the runtime that another client (a terminal) has in progress. */
interface ExternalRun {
  run: string
  command: string
  pid?: number
}

/** Where reading a project's activity log got to. */
interface ActivityCursor {
  offset: number
  rest: string
}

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
  private sequence = 0
  private watches = new Map<string, ProjectWatch>()
  private cursors = new Map<string, ActivityCursor>()
  private reading = new Map<string, Promise<void>>()
  /** Projects with a start or stop the app runs itself. */
  private ownTransitions = new Set<string>()
  /** Runs of the app's own, which it shows from their output. */
  private ownRuns = new Set<string>()
  private externalRuns = new Map<string, ExternalRun>()
  private runCheck: NodeJS.Timeout | undefined
  private planRefreshedAt = new Map<string, number>()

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
    clearInterval(this.runCheck)
    for (const child of this.followers.values()) child.kill()
    this.followers.clear()
    for (const watch of this.watches.values()) watch.close()
    this.watches.clear()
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
      this.watchProject(project)
    }
    for (const id of this.projects.keys()) {
      if (projects.some((p) => p.id === id)) continue
      this.projects.delete(id)
      this.watches.get(id)?.close()
      this.watches.delete(id)
      this.cursors.delete(id)
      this.externalRuns.delete(id)
      this.planRefreshedAt.delete(id)
      this.activity.delete(`project:${id}`)
    }
  }

  snapshot(): LiveSnapshot {
    return { hosts: [...this.hosts.values()], projects: [...this.projects.values()] }
  }

  /** A project's recent activity, from the app and from terminals. */
  activityFor(projectId: string): LogLine[] {
    return this.activity.get(`project:${projectId}`) ?? []
  }

  // -------------------------------------------------------------------------
  // Following projects' folders
  // -------------------------------------------------------------------------

  private watchProject(project: Project): void {
    const existing = this.watches.get(project.id)
    if (existing?.active) return
    existing?.close()
    this.watches.set(project.id, new ProjectWatch(project.path, (change) => this.onProjectChange(project.id, change)))
    if (!this.cursors.has(project.id)) void this.readActivity(project.id)
  }

  private onProjectChange(projectId: string, change: ProjectChange): void {
    if (change === 'activity') void this.readActivity(projectId)
    else if (change === 'lock') void this.followLock(projectId)
    else void this.refreshProject(projectId)
  }

  /**
   * Shows a project as running or stopped as soon as its lock changes,
   * before its plan is read again.
   */
  private async followLock(projectId: string): Promise<void> {
    const project = this.project(projectId)
    const current = this.projects.get(projectId)
    if (!project || !current) return
    if (current.state === 'starting' || current.state === 'stopping') {
      // A terminal's run ends with its outcome in the activity log; the lock
      // tells too, if the log doesn't (an older runtime).
      if (!this.externalRuns.has(projectId)) return
    }
    const running = await isLocked(project.path)
    if (this.ownTransitions.has(projectId)) return
    const state = running ? 'running' : 'stopped'
    if (current.state !== state && !this.externalRuns.has(projectId)) {
      this.setProject({ ...current, state, error: undefined })
    }
    void this.refreshProject(projectId)
  }

  /** Reads what's new in a project's activity log. Reads never overlap. */
  private readActivity(projectId: string): Promise<void> {
    const previous = this.reading.get(projectId) ?? Promise.resolve()
    const next = previous.then(() => this.readActivityNow(projectId)).catch(() => undefined)
    this.reading.set(projectId, next)
    return next
  }

  private async readActivityNow(projectId: string): Promise<void> {
    const project = this.project(projectId)
    if (!project) return
    const path = join(project.path, stateDir(project.path), ACTIVITY_FILE)
    const size = await stat(path).then(
      (info) => info.size,
      () => -1
    )
    const first = !this.cursors.has(projectId)
    let cursor = this.cursors.get(projectId) ?? { offset: 0, rest: '' }
    if (size < 0) {
      this.cursors.set(projectId, { offset: 0, rest: '' })
      return
    }
    // A smaller file was rotated: read the new one from the start.
    if (size < cursor.offset) cursor = { offset: 0, rest: '' }
    // At startup, only the end of a long history is read.
    let skipPartialLine = false
    if (first && size > ACTIVITY_TAIL_BYTES) {
      cursor = { offset: size - ACTIVITY_TAIL_BYTES, rest: '' }
      skipPartialLine = true
    }
    if (size === cursor.offset) {
      this.cursors.set(projectId, cursor)
      return
    }
    const file = await open(path, 'r')
    let text: string
    try {
      const buffer = Buffer.alloc(size - cursor.offset)
      const { bytesRead } = await file.read(buffer, 0, buffer.length, cursor.offset)
      text = buffer.subarray(0, bytesRead).toString('utf8')
      cursor = { offset: cursor.offset + bytesRead, rest: cursor.rest }
    } finally {
      await file.close()
    }
    if (skipPartialLine) text = text.slice(text.indexOf('\n') + 1)
    const { entries, rest } = splitActivity(cursor.rest + text)
    this.cursors.set(projectId, { offset: cursor.offset, rest })

    const source = `project:${projectId}`
    let openRun: ExternalRun | undefined = this.externalRuns.get(projectId)
    let ended = false
    for (const entry of entries) {
      // The app's own runs are already shown, from their output.
      const own = this.ownRuns.has(entry.run) || (entry.client === ELSEHOST_CLIENT && this.ownTransitions.has(projectId) && !first)
      if (own) {
        this.ownRuns.add(entry.run)
        if (isRunEnd(entry)) this.ownRuns.delete(entry.run)
        continue
      }
      const line = describeEntry(entry)
      this.log(source, line.stream, line.text, line.at, !first)
      if (isRunStart(entry)) openRun = { run: entry.run, command: entry.command, pid: processOfRun(entry.run) }
      else if (isRunEnd(entry) && openRun?.run === entry.run) {
        openRun = undefined
        ended = true
      }
    }
    if (first) this.flushActivity(source)
    this.trackExternalRun(projectId, openRun, ended)
  }

  /**
   * Shows a terminal's start or stop in progress, and reads the project again
   * when it ends. A run that's still open in the log but whose process is
   * gone ended without writing its outcome (such as with Ctrl-C).
   */
  private trackExternalRun(projectId: string, run: ExternalRun | undefined, ended: boolean): void {
    const wasTracked = this.externalRuns.has(projectId)
    if (run && !this.ownTransitions.has(projectId) && isAlive(run.pid)) {
      this.externalRuns.set(projectId, run)
      const state = transitionOf(run.command)
      const current = this.projects.get(projectId)
      if (state && current && current.state !== state) this.setProject({ ...current, state, error: undefined })
      this.runCheck ??= setInterval(() => this.checkExternalRuns(), RUN_CHECK_MS)
      return
    }
    this.externalRuns.delete(projectId)
    if (wasTracked || ended) void this.settle(projectId)
  }

  private checkExternalRuns(): void {
    for (const [projectId, run] of this.externalRuns) {
      if (isAlive(run.pid)) continue
      this.externalRuns.delete(projectId)
      void this.settle(projectId)
    }
    if (this.externalRuns.size === 0) {
      clearInterval(this.runCheck)
      this.runCheck = undefined
    }
  }

  /** Leaves a terminal's start or stop: the lock says where the project ended up. */
  private async settle(projectId: string): Promise<void> {
    const project = this.project(projectId)
    const current = this.projects.get(projectId)
    if (!project || !current || this.ownTransitions.has(projectId)) return
    const running = await isLocked(project.path)
    this.setProject({ ...current, state: running ? 'running' : 'stopped', error: undefined })
    await this.refreshProject(projectId)
    void this.refreshHost(project.hostId)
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
    // Plans follow their files (see watch.ts); this catches what wasn't seen.
    const now = Date.now()
    for (const project of projects) {
      this.watchProject(project)
      if (force || now - (this.planRefreshedAt.get(project.id) ?? 0) >= PLAN_MAX_AGE_MS) await this.refreshProject(project.id)
    }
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

  /** Shows a host that was just turned off as offline, without waiting for a check to time out. */
  markOff(hostId: string): void {
    const previous = this.hosts.get(hostId)
    this.setHost({ hostId, info: previous?.info, health: 'offline', error: 'It was turned off.', refreshing: false, updatedAt: new Date().toISOString() })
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
    this.planRefreshedAt.set(projectId, Date.now())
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

  /**
   * Finds the project's ports that are taken here or on its host, with free
   * ones to use, and names the Elsehost project holding each one here.
   * Returns null when the runtime can't check (an older runtime), so that
   * starting goes on as before and its own checks report a taken port.
   */
  async checkPorts(projectId: string): Promise<PortCheck | null> {
    const project = this.project(projectId)
    const host = project && this.host(project.hostId)
    if (!project || !host) throw new Error('Unknown project.')
    let check: PortCheck
    try {
      check = await runJson<PortCheck>(['ports', 'check', '--json', host.sshTarget], { cwd: project.path, timeoutMs: 45_000 })
    } catch (error) {
      if (/older than this app/.test(errorMessage(error))) return null
      throw error
    }
    if (!Array.isArray(check?.conflicts)) return null
    for (const conflict of check.conflicts) {
      if (!conflict.local) continue
      const holder = this.store.get().projects.find((other) => {
        if (other.id === projectId) return false
        const status = this.projects.get(other.id)
        if (status?.state !== 'running' && status?.state !== 'starting') return false
        return status.plan?.forwards.some((forward) => forward.localPort === conflict.port) ?? false
      })
      if (holder) conflict.heldBy = { projectId: holder.id, name: holder.name }
    }
    return check
  }

  /**
   * Opens ports at other numbers on this computer, one at a time, as
   * "offload ports move" does; it refuses ports that are taken or are the
   * project's own. offload.yml isn't changed.
   */
  async movePorts(projectId: string, moves: PortMove[]): Promise<void> {
    const project = this.project(projectId)
    if (!project) throw new Error('Unknown project.')
    try {
      for (const move of moves) {
        await runJson(['ports', 'move', String(move.port), String(move.to), '--json'], { cwd: project.path, timeoutMs: 15_000 })
      }
    } finally {
      await this.refreshProject(projectId)
    }
  }

  /** Opens every port at offload.yml's number again. */
  async resetPorts(projectId: string): Promise<void> {
    const project = this.project(projectId)
    if (!project) throw new Error('Unknown project.')
    try {
      await runJson(['ports', 'reset', '--json'], { cwd: project.path, timeoutMs: 15_000 })
    } finally {
      await this.refreshProject(projectId)
    }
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
    this.ownTransitions.add(project.id)
    this.externalRuns.delete(project.id)
    this.setProject({ projectId: project.id, state, plan: current?.plan })
    this.log(source, 'system', banner)
    let lastLine = ''
    try {
      const code = await runStreaming(args, {
        cwd: project.path,
        // Starting can include turning the host on.
        timeoutMs: 20 * 60_000,
        onLine: (line, stream) => {
          if (line.trim()) lastLine = line.trim()
          this.log(source, stream, line)
        }
      })
      this.log(source, 'system', code === 0 ? 'Done.' : `Failed (exit status ${code}).`)
      // The last of the run's activity log entries are skipped as the app's own.
      await this.readActivity(project.id)
      this.ownTransitions.delete(project.id)
      this.setProject({ projectId: project.id, state: 'stopped', plan: current?.plan })
      await this.refreshProject(project.id)
      if (code !== 0) {
        const after = this.projects.get(project.id)
        this.setProject({ projectId: project.id, state: 'error', plan: after?.plan, error: lastLine || 'The action failed.' })
        throw new Error(lastLine || 'The action failed.')
      }
    } catch (error) {
      this.ownTransitions.delete(project.id)
      if (this.projects.get(project.id)?.state === state) {
        this.setProject({ projectId: project.id, state: 'error', plan: current?.plan, error: errorMessage(error) })
      }
      throw error
    }
  }

  // -------------------------------------------------------------------------
  // Logs
  // -------------------------------------------------------------------------

  /**
   * Records a line. Project activity is kept (numbered, so the renderer can
   * merge it with what it already has) and sent unless send is false, as
   * for the history read at startup.
   */
  private log(source: string, stream: LogStream, text: string, at = Date.now(), send = true): void {
    const line: LogLine = { source, stream, text, at }
    if (source.startsWith('project:')) {
      line.seq = ++this.sequence
      const lines = this.activity.get(source) ?? []
      lines.push(line)
      if (lines.length > MAX_ACTIVITY_LINES) lines.splice(0, lines.length - MAX_ACTIVITY_LINES)
      this.activity.set(source, lines)
    }
    if (!send) return
    this.pendingLogs.push(line)
    this.logTimer ??= setTimeout(() => {
      this.logTimer = undefined
      const batch = this.pendingLogs
      this.pendingLogs = []
      this.events.logs(batch)
    }, 80)
  }

  /** Sends a project's activity again, as a whole, after history was read. */
  private flushActivity(source: string): void {
    const lines = this.activity.get(source)
    if (lines?.length) this.events.activity(source, lines)
  }

  /** Streams a container's logs (over SSH, unless it runs on this computer) until stopped. */
  followContainer(hostId: string, containerName: string): string {
    const host = this.host(hostId)
    if (!host) throw new Error('Unknown host.')
    if (!isValidContainerName(containerName)) throw new Error('Invalid container name.')
    const source = `container:${hostId}:${containerName}`
    this.stopFollowing(source)
    const logs = ['docker', 'logs', '--follow', '--tail', '500', containerName]
    const [command, ...args] = isLocalHost(host) ? logs : ['ssh', '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=20', '--', host.sshTarget, ...logs]
    const child = spawn(command!, args, { env: childEnv(), windowsHide: true })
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

/** Whether a project runs: a running project holds a non-empty lock. */
async function isLocked(path: string): Promise<boolean> {
  const locks = [...STATE_DIRS.map((dir) => join(path, dir, 'session.yml.lock')), ...PROJECT_FILES.map((name) => join(path, `${name}.lock`))]
  for (const lock of locks) {
    const info = await stat(lock).catch(() => undefined)
    if (info && info.size > 0) return true
  }
  return false
}

/** Whether a process is still running. Unknown processes count as running. */
function isAlive(pid: number | undefined): boolean {
  if (!pid) return true
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    // EPERM: it runs, as another user.
    return (error as NodeJS.ErrnoException).code === 'EPERM'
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
