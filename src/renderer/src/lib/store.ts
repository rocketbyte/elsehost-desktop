// Renderer state: a single external store fed by main-process push events.
// Components subscribe with narrow selectors via useSyncExternalStore, so a
// host stats update re-renders only the components that read it.

import { useSyncExternalStore } from 'react'
import type { AppState, HostStatus, LogLine, PortCheck, ProjectShares, ProjectStatus, SharingSupport } from '@shared/types'

export type Route =
  | { view: 'projects' }
  | { view: 'project'; id: string }
  | { view: 'hosts' }
  | { view: 'host'; id: string }
  | { view: 'containers' }
  | { view: 'settings' }

export interface Toast {
  id: number
  kind: 'success' | 'error' | 'info'
  title: string
  message?: string
}

export type Dialog =
  | { kind: 'add-host' }
  | { kind: 'add-project'; hostId?: string }
  | { kind: 'taken-ports'; projectId: string; check: PortCheck }
  /** Shares one port, or all of the project's without localPort ("Share all"). */
  | { kind: 'share'; projectId: string; localPort?: number }
  | null

export interface UiState {
  app: AppState
  hosts: Record<string, HostStatus>
  projects: Record<string, ProjectStatus>
  logs: Record<string, LogLine[]>
  route: Route
  query: string
  dialog: Dialog
  toasts: Toast[]
  /** Projects whose ports are being checked before they start. */
  checkingPorts: Record<string, boolean>
  /** Each project's shares on the internet. */
  shares: Record<string, ProjectShares>
  /** Whether sharing is possible; unknown until the runtime answers. */
  sharing?: SharingSupport
}

const MAX_LOG_LINES = 3000

let state: UiState
const listeners = new Set<() => void>()

function set(update: (current: UiState) => Partial<UiState>): void {
  state = { ...state, ...update(state) }
  for (const listener of listeners) listener()
}

export function getState(): UiState {
  return state
}

export function useStore<T>(selector: (state: UiState) => T): T {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    () => selector(state)
  )
}

export const api = window.elsehost

export async function initStore(): Promise<void> {
  const [app, live] = await Promise.all([api.getState(), api.getLive()])
  state = {
    app,
    hosts: Object.fromEntries(live.hosts.map((h) => [h.hostId, h])),
    projects: Object.fromEntries(live.projects.map((p) => [p.projectId, p])),
    logs: {},
    route: { view: app.projects.length || !app.hosts.length ? 'projects' : 'hosts' },
    query: '',
    dialog: null,
    toasts: [],
    checkingPorts: {},
    shares: {}
  }
  api.onShares((shares) => set((s) => ({ shares: { ...s.shares, [shares.projectId]: shares } })))
  void loadSharingSupport()
  api.onState((next) => {
    const runtimeChanged = next.settings.runtimePath !== state.app.settings.runtimePath
    set(() => ({ app: next }))
    // Another runtime may share differently (or not at all).
    if (runtimeChanged) void loadSharingSupport()
  })
  api.onHostStatus((status) => set((s) => ({ hosts: { ...s.hosts, [status.hostId]: status } })))
  api.onProjectStatus((status) => set((s) => ({ projects: { ...s.projects, [status.projectId]: status } })))
  api.onActivity(({ source, lines }) => seedLogs(source, lines))
  api.onNotice((notice) => toast(notice.kind, notice.title, notice.message))
  api.onLog((lines) =>
    set((s) => {
      const logs = { ...s.logs }
      const copied = new Set<string>()
      for (const line of lines) {
        if (!copied.has(line.source)) {
          logs[line.source] = [...(s.logs[line.source] ?? [])]
          copied.add(line.source)
        }
        const list = logs[line.source]!
        // Numbered lines that a snapshot already brought aren't added twice.
        const last = list[list.length - 1]?.seq
        if (line.seq !== undefined && last !== undefined && line.seq <= last) continue
        list.push(line)
      }
      for (const source of copied) {
        const list = logs[source]!
        if (list.length > MAX_LOG_LINES) logs[source] = list.slice(-MAX_LOG_LINES)
      }
      return { logs }
    })
  )
}

/**
 * Replaces a source's lines with a snapshot from the main process, which
 * holds the whole history. Lines that arrived after the snapshot was taken
 * are kept.
 */
export function seedLogs(source: string, lines: LogLine[]): void {
  set((s) => {
    const last = lines[lines.length - 1]?.seq ?? 0
    const newer = (s.logs[source] ?? []).filter((line) => line.seq !== undefined && line.seq > last)
    return { logs: { ...s.logs, [source]: [...lines, ...newer] } }
  })
}

export function clearLogs(source: string): void {
  set((s) => ({ logs: { ...s.logs, [source]: [] } }))
}

/** Asks the runtime whether it can share (again, after it may have changed). */
export async function loadSharingSupport(): Promise<SharingSupport | undefined> {
  const sharing = await api.shares.support().catch(() => undefined)
  if (sharing) set(() => ({ sharing }))
  return sharing
}

export function navigate(route: Route): void {
  set(() => ({ route, query: '' }))
}

export function setQuery(query: string): void {
  set(() => ({ query }))
}

export function setCheckingPorts(projectId: string, checking: boolean): void {
  set((s) => {
    const checkingPorts = { ...s.checkingPorts }
    if (checking) checkingPorts[projectId] = true
    else delete checkingPorts[projectId]
    return { checkingPorts }
  })
}

export function openDialog(dialog: Dialog): void {
  set(() => ({ dialog }))
}

let toastId = 0
export function toast(kind: Toast['kind'], title: string, message?: string): void {
  const id = ++toastId
  set((s) => ({ toasts: [...s.toasts, { id, kind, title, message }] }))
  setTimeout(() => dismissToast(id), kind === 'error' ? 8000 : 4000)
}

export function dismissToast(id: number): void {
  set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) }))
}

/** Runs an action, turning failures into an error toast. */
export async function attempt<T>(title: string, action: () => Promise<T>): Promise<T | undefined> {
  try {
    return await action()
  } catch (error) {
    toast('error', title, cleanError(error))
    return undefined
  }
}

/** Strips Electron's "Error invoking remote method" prefix. */
export function cleanError(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error)
  return message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '').replace(/^ZodError: /, '')
}
