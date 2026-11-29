// IPC handlers. Every handler verifies the sender and validates arguments
// before touching the store, the runtime, or the shell.

import { stat } from 'node:fs/promises'
import { basename, isAbsolute } from 'node:path'
import { app, BrowserWindow, dialog, ipcMain, nativeTheme, shell } from 'electron'
import { z } from 'zod'
import { Channels, type AppState, type Host, type Project, type RuntimeDetectResult, type RuntimeInfo } from '@shared/types'
import { isValidSshTarget } from '@shared/logic'
import { checkHost, preview, type Live } from './live'
import { locateRuntime, run, runJson, runtimeVersion, setRuntimeOverride } from './runtime'
import { assertTrustedSender, isSafeExternalUrl } from './security'
import { readSshConfigHosts } from './sshconfig'
import type { Store } from './store'

const id = z.string().uuid()
const sshTarget = z.string().refine(isValidSshTarget, 'Enter an SSH host alias or user@host.')
const displayName = z.string().trim().min(1).max(80)
const folder = z.string().min(1).max(4096).refine(isAbsolute, 'Path must be absolute.')

function handle<A extends z.ZodTuple>(channel: string, args: A, handler: (...input: z.infer<A>) => unknown): void {
  ipcMain.handle(channel, async (event, ...raw) => {
    assertTrustedSender(event)
    const parsed = args.safeParse(raw)
    if (!parsed.success) throw new Error(parsed.error.issues[0]?.message ?? 'Invalid input.')
    return handler(...(parsed.data as z.infer<A>))
  })
}

// offload.config.yml, as sent by the renderer. The runtime validates it again
// before writing; this keeps malformed or oversized input out of the process.
const serviceName = z.string().regex(/^[a-z0-9][a-z0-9_-]{0,62}$/, 'Names use lowercase letters, digits, dashes, and underscores.')
const relativePath = z
  .string()
  .max(1024)
  .refine((p) => !/^[\\/]/.test(p) && !p.includes(':') && !p.includes('\0') && !p.split(/[\\/]/).includes('..'), 'Use a path inside the project.')
const command = z.string().max(4096).refine((c) => !c.includes('\0'), 'Commands can’t contain NUL characters.')
const port = z.number().int().min(0).max(65535)
const appConfig = z
  .object({
    enabled: z.boolean(),
    path: relativePath,
    image: z.string().max(512),
    dockerfile: relativePath,
    workingDir: relativePath,
    install: command,
    command,
    port,
    localPort: port,
    env: z.record(z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/).max(256), z.string().max(8192)),
    uses: z.array(serviceName).max(32)
  })
  .partial()
  .strict()
const serviceConfig = z
  .object({ enabled: z.boolean(), kind: z.enum(['postgres', 'mysql', 'redis', 'mongo']), image: z.string().max(512), localPort: port })
  .partial()
  .strict()
const projectConfig = z
  .object({
    version: z.literal(1),
    source: z.enum(['auto', 'compose', 'detect']).optional(),
    detect: z.boolean().optional(),
    apps: z.record(serviceName, appConfig).optional(),
    services: z.record(serviceName, serviceConfig).optional(),
    ignore: z.array(z.string().min(1).max(1024)).max(200).optional()
  })
  .strict()

async function assertDirectory(path: string): Promise<void> {
  const info = await stat(path).catch(() => undefined)
  if (!info?.isDirectory()) throw new Error('That folder doesn’t exist.')
}

export function registerIpc(store: Store, live: Live): void {
  // Folders the user picked in this session. Only these and saved projects
  // can be written to, so the renderer can't write files anywhere else.
  const chosenFolders = new Set<string>()
  const assertWritableProject = async (path: string): Promise<void> => {
    await assertDirectory(path)
    if (!chosenFolders.has(path) && !store.get().projects.some((p) => p.path === path)) {
      throw new Error('Choose this folder first.')
    }
  }
  const refreshProjectAt = (path: string): void => {
    const project = store.get().projects.find((p) => p.path === path)
    if (project) void live.refreshProject(project.id)
  }

  const findHost = (hostId: string): Host => {
    const host = store.get().hosts.find((h) => h.id === hostId)
    if (!host) throw new Error('Unknown host.')
    return host
  }
  const findProject = (projectId: string): Project => {
    const project = store.get().projects.find((p) => p.id === projectId)
    if (!project) throw new Error('Unknown project.')
    return project
  }

  handle(Channels.getState, z.tuple([]), (): AppState => store.get())
  handle(Channels.getLive, z.tuple([]), () => live.snapshot())
  handle(Channels.getAppVersion, z.tuple([]), () => app.getVersion())
  handle(Channels.getRuntimeInfo, z.tuple([]), async (): Promise<RuntimeInfo> => {
    try {
      const path = await locateRuntime()
      return { path, version: await runtimeVersion() }
    } catch (error) {
      return { error: error instanceof Error ? error.message : String(error) }
    }
  })

  // Hosts ------------------------------------------------------------------

  handle(Channels.hostsSshConfig, z.tuple([]), () => readSshConfigHosts())
  handle(Channels.hostsCheck, z.tuple([sshTarget]), (target) => checkHost(target))
  handle(Channels.hostsAdd, z.tuple([z.object({ sshTarget, name: displayName.optional() })]), (input) => {
    if (store.get().hosts.some((h) => h.sshTarget === input.sshTarget)) {
      throw new Error(`${input.sshTarget} is already saved.`)
    }
    const host: Host = {
      id: store.newId(),
      name: input.name || input.sshTarget,
      sshTarget: input.sshTarget,
      addedAt: new Date().toISOString()
    }
    store.update((draft) => {
      draft.hosts.push(host)
      draft.settings.statusBarHostId ??= host.id
    })
    live.reconcile()
    return host
  })
  handle(Channels.hostsRename, z.tuple([id, displayName]), (hostId, name) => {
    findHost(hostId)
    store.update((draft) => {
      const host = draft.hosts.find((h) => h.id === hostId)
      if (host) host.name = name
    })
  })
  handle(Channels.hostsRemove, z.tuple([id]), (hostId) => {
    findHost(hostId)
    if (store.get().projects.some((p) => p.hostId === hostId)) {
      throw new Error('Move or remove the projects on this host first.')
    }
    store.update((draft) => {
      draft.hosts = draft.hosts.filter((h) => h.id !== hostId)
      if (draft.settings.statusBarHostId === hostId) draft.settings.statusBarHostId = draft.hosts[0]?.id
    })
    live.reconcile()
  })
  handle(Channels.hostsRefresh, z.tuple([id]), (hostId) => live.refreshHost(findHost(hostId).id))

  // Projects ---------------------------------------------------------------

  handle(Channels.projectsChooseFolder, z.tuple([]), async (): Promise<string | null> => {
    const window = BrowserWindow.getFocusedWindow()
    const options = { title: 'Choose a project folder', properties: ['openDirectory' as const] }
    const result = window ? await dialog.showOpenDialog(window, options) : await dialog.showOpenDialog(options)
    const chosen = result.canceled ? null : (result.filePaths[0] ?? null)
    if (chosen) chosenFolders.add(chosen)
    return chosen
  })
  handle(Channels.projectsPreview, z.tuple([folder, id]), async (path, hostId) => {
    await assertDirectory(path)
    return preview(path, findHost(hostId).sshTarget, false)
  })
  handle(Channels.projectsAdd, z.tuple([z.object({ path: folder, hostId: id, name: displayName.optional() })]), async (input) => {
    await assertDirectory(input.path)
    findHost(input.hostId)
    if (store.get().projects.some((p) => p.path === input.path)) throw new Error('This folder is already a project.')
    const project: Project = {
      id: store.newId(),
      name: input.name || basename(input.path),
      path: input.path,
      hostId: input.hostId,
      addedAt: new Date().toISOString()
    }
    store.update((draft) => void draft.projects.push(project))
    live.reconcile()
    return project
  })
  handle(Channels.projectsRemove, z.tuple([id]), (projectId) => {
    findProject(projectId)
    store.update((draft) => {
      draft.projects = draft.projects.filter((p) => p.id !== projectId)
    })
    live.reconcile()
  })
  handle(Channels.projectsStart, z.tuple([id]), (projectId) => live.startProject(findProject(projectId).id))
  handle(Channels.projectsStop, z.tuple([id]), (projectId) => live.stopProject(findProject(projectId).id))
  handle(Channels.projectsDetect, z.tuple([folder]), async (path): Promise<RuntimeDetectResult> => {
    await assertDirectory(path)
    return runJson<RuntimeDetectResult>(['detect', '--json'], { cwd: path, timeoutMs: 30_000 })
  })
  handle(Channels.projectsSaveConfig, z.tuple([folder, projectConfig]), async (path, config) => {
    await assertWritableProject(path)
    const result = await run(['init', '--stdin'], { cwd: path, input: JSON.stringify(config), timeoutMs: 30_000 })
    if (result.code !== 0) throw new Error(lastLine(result.stderr) || 'Couldn’t save offload.config.yml.')
    refreshProjectAt(path)
  })
  handle(Channels.projectsEject, z.tuple([folder]), async (path): Promise<string> => {
    await assertWritableProject(path)
    const result = await run(['eject'], { cwd: path, timeoutMs: 30_000 })
    if (result.code !== 0) throw new Error(lastLine(result.stderr) || 'Couldn’t write compose.yaml.')
    refreshProjectAt(path)
    return lastLine(result.stdout.split('\n')[0] ?? '')
  })
  handle(Channels.projectsReveal, z.tuple([id]), async (projectId) => {
    const error = await shell.openPath(findProject(projectId).path)
    if (error) throw new Error(error)
  })

  // Logs -------------------------------------------------------------------

  handle(Channels.logsFollow, z.tuple([id, z.string().max(255)]), (hostId, name) => live.followContainer(hostId, name))
  handle(Channels.logsStop, z.tuple([z.string().max(400)]), (source) => live.stopFollowing(source))
  handle(Channels.logsActivity, z.tuple([id]), (projectId) => live.activityFor(projectId))

  // Settings and shell -----------------------------------------------------

  handle(
    Channels.settingsUpdate,
    z.tuple([
      z
        .object({
          theme: z.enum(['system', 'light', 'dark']),
          pollIntervalSeconds: z.number().int().min(5).max(600),
          runtimePath: z.string().max(4096).refine((p) => p === '' || isAbsolute(p), 'Path must be absolute.'),
          statusBarHostId: id
        })
        .partial()
        .strict()
    ]),
    (patch) => {
      store.update((draft) => {
        Object.assign(draft.settings, patch)
        if (draft.settings.runtimePath === '') delete draft.settings.runtimePath
      })
      const settings = store.get().settings
      nativeTheme.themeSource = settings.theme
      if ('runtimePath' in patch) setRuntimeOverride(settings.runtimePath)
      if ('pollIntervalSeconds' in patch) live.reschedule()
    }
  )
  handle(Channels.openUrl, z.tuple([z.string().max(2048)]), async (url) => {
    if (!isSafeExternalUrl(url)) throw new Error('Only web links can be opened.')
    await shell.openExternal(url)
  })
}

/** Returns the last non-empty line of command output, without "Error: " or colors. */
function lastLine(text: string): string {
  // eslint-disable-next-line no-control-regex
  const plain = text.replace(/\x1b\[[0-9;]*m/g, '')
  const line = plain.trim().split('\n').filter(Boolean).pop() ?? ''
  return line.replace(/^Error:\s*/, '')
}
