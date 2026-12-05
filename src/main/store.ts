// Persistent app state: saved hosts, projects, and settings.
//
// The file lives in the per-user app data directory. Writes are debounced and
// atomic (write a temporary file, then rename), so a crash can never leave a
// half-written file. The file is validated on load; a corrupt file is moved
// aside rather than silently discarded, and versioned so future releases can
// migrate it. No secrets are stored here: SSH keys stay with ssh itself.

import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { app } from 'electron'
import { z } from 'zod'
import type { AppState, Settings } from '@shared/types'
import { AUTO_ROUTE, hostTarget } from '@shared/logic'

const settingsSchema = z.object({
  theme: z.enum(['system', 'light', 'dark']).catch('system'),
  pollIntervalSeconds: z.number().int().min(5).max(600).catch(10),
  runtimePath: z.string().max(4096).optional().catch(undefined),
  statusBarHostId: z.string().max(64).optional().catch(undefined)
})

const connectionSchema = z.object({
  id: z.string(),
  name: z.string(),
  sshTarget: z.string()
})

const stateSchema = z.object({
  version: z.literal(2),
  hosts: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      addedAt: z.string(),
      connections: z.array(connectionSchema).min(1),
      route: z.string(),
      activeConnectionId: z.string(),
      alias: z.string().optional(),
      sshTarget: z.string()
    })
  ),
  projects: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      path: z.string(),
      hostId: z.string(),
      addedAt: z.string(),
      lastStartedAt: z.string().optional()
    })
  ),
  settings: settingsSchema
})

export const DEFAULT_SETTINGS: Settings = { theme: 'system', pollIntervalSeconds: 10 }

function emptyState(): AppState {
  return { version: 2, hosts: [], projects: [], settings: { ...DEFAULT_SETTINGS } }
}

/**
 * Upgrades older files. Version 2 gave hosts a list of connections; a
 * version 1 host becomes a host with its target as its only connection.
 */
export function migrate(raw: unknown): unknown {
  const state = raw as { version?: number; hosts?: Array<Record<string, unknown>> }
  if (state?.version === 1) {
    state.version = 2
    for (const host of state.hosts ?? []) {
      const id = randomUUID()
      host.connections = [{ id, name: String(host.sshTarget), sshTarget: host.sshTarget }]
      host.route = id
      host.activeConnectionId = id
    }
  }
  return state
}

/** Keeps what's derived from a host's connections consistent. */
function normalize(state: AppState): AppState {
  for (const host of state.hosts) {
    if (!host.connections.some((c) => c.id === host.activeConnectionId)) host.activeConnectionId = host.connections[0]!.id
    if (host.route !== AUTO_ROUTE && !host.connections.some((c) => c.id === host.route)) host.route = host.activeConnectionId
    host.sshTarget = hostTarget(host)
  }
  return state
}

type Listener = (state: AppState) => void

export class Store {
  private state: AppState = emptyState()
  private listeners = new Set<Listener>()
  private saveTimer: NodeJS.Timeout | undefined
  private saving: Promise<void> = Promise.resolve()
  readonly path: string

  constructor(path = join(app.getPath('userData'), 'state.json')) {
    this.path = path
  }

  async load(): Promise<void> {
    let text: string
    try {
      text = await readFile(this.path, 'utf8')
    } catch {
      return // First launch.
    }
    try {
      this.state = normalize(stateSchema.parse(migrate(JSON.parse(text))) as AppState)
    } catch (error) {
      const aside = `${this.path}.corrupt-${Date.now()}`
      console.error(`State file is invalid; moved to ${aside}:`, error)
      await rename(this.path, aside).catch(() => undefined)
      this.state = emptyState()
    }
  }

  get(): AppState {
    return this.state
  }

  /** Applies a change, notifies listeners, and schedules a save. */
  update(change: (draft: AppState) => void): AppState {
    const draft = structuredClone(this.state)
    change(draft)
    this.state = normalize(stateSchema.parse(draft) as AppState)
    for (const listener of this.listeners) listener(this.state)
    this.scheduleSave()
    return this.state
  }

  subscribe(listener: Listener): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  newId(): string {
    return randomUUID()
  }

  private scheduleSave(): void {
    clearTimeout(this.saveTimer)
    this.saveTimer = setTimeout(() => void this.flush(), 250)
  }

  /** Writes pending changes. Called on quit as well. */
  async flush(): Promise<void> {
    clearTimeout(this.saveTimer)
    this.saveTimer = undefined
    const snapshot = JSON.stringify(this.state, null, 2)
    this.saving = this.saving.then(async () => {
      await mkdir(dirname(this.path), { recursive: true })
      const temporary = `${this.path}.${process.pid}.tmp`
      await writeFile(temporary, snapshot, { encoding: 'utf8', mode: 0o600 })
      await rename(temporary, this.path)
    })
    await this.saving.catch((error) => console.error('Unable to save state:', error))
  }
}
