// IPC handlers. Every handler verifies the sender and validates arguments
// before touching the store, the runtime, or the shell.

import { stat } from 'node:fs/promises'
import { basename, isAbsolute, join } from 'node:path'
import { app, BrowserWindow, clipboard, dialog, ipcMain, nativeTheme, shell } from 'electron'
import { z } from 'zod'
import { Channels, type AppState, type Host, type Project, type RuntimeInfo, type RuntimeRemoval, type RuntimeSelection, type RuntimeStatus } from '@shared/types'
import { ALIAS_PREFIX, AUTO_ROUTE, CONNECTION_ID_PATTERN, LOCAL_TARGET, aliasFor, canBeLocalHost, connectionInUse, hostInputProblem, isLocalHost, isValidSshTarget } from '@shared/logic'
import { MIN_MOVED_PORT } from '@shared/ports'
import { WEEK_DAYS } from '@shared/power'
import { parseAnthropicKey, type AnthropicKeyStore } from './anthropic-key'
import type { Configure } from './configure'
import { checkHost, preview, type Live } from './live'
import { addToPath, cliStatus, useBundled } from './cli'
import { readNotices } from './notices'
import { forgetPower, movePower, readPower, savePower, turnOff, turnOn } from './power'
import { findProjectFile } from './project-file'
import { currentRuntime, run, runJson, setRuntimeOverride } from './runtime'
import { assertTrustedSender, isSafeExternalUrl } from './security'
import { readSshConfigHosts } from './sshconfig'
import type { Routing } from './routing'
import type { Shares } from './shares'
import type { Store } from './store'
import type { TokenStore } from './tokens'

const id = z.string().uuid()
const sshTarget = z.string().refine(isValidSshTarget, 'Enter an SSH host alias or user@host.')
/** What can be checked: an SSH host, or this computer. */
const checkTarget = z.union([sshTarget, z.literal(LOCAL_TARGET)])
const displayName = z.string().trim().min(1).max(80)
const route = z.string().regex(CONNECTION_ID_PATTERN)
const hostInput = z
  .object({
    name: z.string().max(200),
    connections: z.array(z.object({ id: z.string(), name: z.string().max(200), sshTarget: z.string().max(300) }).strict()).max(20),
    route
  })
  .strict()
const folder = z.string().min(1).max(4096).refine(isAbsolute, 'Path must be absolute.')
const port = z.number().int().min(1).max(65535)
/** Share names, as the runtime makes them: a quick link's connector (offload-share-<project>-<service>-<port>), or a hostname. */
const shareName = z.string().regex(/^[a-z0-9][a-z0-9_.-]{0,252}$/, 'Invalid share name.')
/** A domain, such as example.com. */
const domainName = z.string().max(253).regex(/^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/, 'Invalid domain.')
/** One name under a domain, such as "demo". */
const hostLabel = z.string().regex(/^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/, 'Use letters, digits, and dashes for the hostname.')
const shareInput = z
  .object({
    localPorts: z.array(port).min(1).max(64),
    all: z.boolean(),
    mode: z.enum(['quick', 'domain']),
    credentialId: id.optional(),
    domain: domainName.optional(),
    hostname: hostLabel.optional(),
    keepHost: z.boolean().optional()
  })
  .strict()
  .refine((input) => input.mode === 'quick' || input.credentialId, 'Choose a Cloudflare account or tunnel.')
  .refine((input) => input.all || input.localPorts.length === 1, 'Choose one port to share.')
/** One line of shell; longer commands belong in a script. */
const powerCommand = z.string().max(4096).regex(/^\P{Cc}*$/u, 'Write each command on one line.')
const powerSettings = z
  .object({
    on: powerCommand,
    off: powerCommand,
    autoOn: z.boolean(),
    autoOff: z.boolean(),
    waitSeconds: z.number().int().min(10).max(600).optional(),
    schedule: z
      .object({ days: z.array(z.enum(WEEK_DAYS)).min(1).max(7), time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Invalid time.') })
      .strict()
      .optional()
  })
  .strict()
const credentialInput = z.object({ kind: z.enum(['account', 'tunnel']), name: z.string().max(200), token: z.string().min(1).max(8192) }).strict()
const hostToAdd = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('ssh'), sshTarget, name: displayName.optional() }).strict(),
  z.object({ kind: z.literal('local'), sshTarget: z.literal(LOCAL_TARGET), name: displayName.optional() }).strict()
])
/** Ports to move: each port once, each to its own port, none privileged. */
const portMoves = z
  .array(z.object({ port, to: port.min(MIN_MOVED_PORT, `Use a port from ${MIN_MOVED_PORT} to 65535.`) }).strict())
  .min(1)
  .max(64)
  .refine((moves) => new Set(moves.map((move) => move.port)).size === moves.length, 'A port is listed twice.')
  .refine((moves) => new Set(moves.map((move) => move.to)).size === moves.length, 'Two ports can’t open at the same port.')

function handle<A extends z.ZodTuple>(channel: string, args: A, handler: (...input: z.infer<A>) => unknown): void {
  ipcMain.handle(channel, async (event, ...raw) => {
    assertTrustedSender(event)
    const parsed = args.safeParse(raw)
    if (!parsed.success) throw new Error(parsed.error.issues[0]?.message ?? 'Invalid input.')
    return handler(...(parsed.data as z.infer<A>))
  })
}

async function assertDirectory(path: string): Promise<void> {
  const info = await stat(path).catch(() => undefined)
  if (!info?.isDirectory()) throw new Error('That folder doesn’t exist.')
}

export function registerIpc(store: Store, live: Live, configure: Configure, routing: Routing, shares: Shares, tokens: TokenStore, anthropicKey: AnthropicKeyStore): void {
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
      const { path, version, source, bundledVersion } = await currentRuntime()
      return { path, version, source, bundledVersion }
    } catch (error) {
      return { error: error instanceof Error ? error.message : String(error) }
    }
  })
  handle(Channels.getNotices, z.tuple([]), () => readNotices())
  handle(Channels.openChromiumLicenses, z.tuple([]), async () => {
    // Electron ships them next to the app's resources.
    const file = app.isPackaged ? join(process.resourcesPath, 'LICENSES.chromium.html') : join(app.getAppPath(), 'node_modules', 'electron', 'dist', 'LICENSES.chromium.html')
    const error = await shell.openPath(file)
    if (error) throw new Error(error)
  })

  // Command line ------------------------------------------------------------

  handle(Channels.cliStatus, z.tuple([]), () => cliStatus())
  handle(Channels.cliInstall, z.tuple([]), async () => {
    await useBundled()
    shares.runtimeChanged()
    // The terminal's offload may be the runtime the app uses now.
    for (const project of store.get().projects) void live.refreshProject(project.id)
    return cliStatus()
  })
  handle(Channels.cliAddToPath, z.tuple([]), () => addToPath())

  // Hosts ------------------------------------------------------------------

  // Elsehost's own aliases stand for hosts that are already saved.
  handle(Channels.hostsSshConfig, z.tuple([]), async () => (await readSshConfigHosts()).filter((h) => !h.alias.startsWith(ALIAS_PREFIX)))
  handle(Channels.hostsCheck, z.tuple([checkTarget]), (target) => checkHost(target))
  handle(Channels.hostsAdd, z.tuple([hostToAdd]), (input) => {
    if (input.kind === 'local') {
      if (!canBeLocalHost(process.platform)) throw new Error('Projects can run on this computer on macOS and Linux.')
      if (store.get().hosts.some(isLocalHost)) throw new Error('This computer is already a host.')
    } else if (store.get().hosts.some((h) => h.connections.some((c) => c.sshTarget === input.sshTarget))) {
      throw new Error(`${input.sshTarget} is already saved.`)
    }
    const local = input.kind === 'local'
    const connectionId = store.newId()
    const host: Host = {
      id: store.newId(),
      kind: input.kind,
      name: input.name || (local ? 'This computer' : input.sshTarget),
      addedAt: new Date().toISOString(),
      connections: [{ id: connectionId, name: local ? 'This computer' : input.sshTarget, sshTarget: input.sshTarget }],
      route: connectionId,
      activeConnectionId: connectionId,
      sshTarget: input.sshTarget
    }
    store.update((draft) => {
      draft.hosts.push(host)
      draft.settings.statusBarHostId ??= host.id
    })
    live.reconcile()
    return host
  })
  handle(Channels.hostsUpdate, z.tuple([id, hostInput]), async (hostId, input) => {
    const before = findHost(hostId)
    if (isLocalHost(before)) {
      // This computer has no connections to edit: only its name.
      const name = input.name.trim()
      if (!name || name.length > 64) throw new Error('Enter a name of up to 64 characters.')
      store.update((draft) => {
        const host = draft.hosts.find((h) => h.id === hostId)
        if (host) host.name = name
      })
      return
    }
    const problem = hostInputProblem(input, store.get().hosts.filter((h) => h.id !== hostId))
    if (problem) throw new Error(problem)
    store.update((draft) => {
      const host = draft.hosts.find((h) => h.id === hostId)
      if (!host) return
      host.name = input.name.trim()
      host.connections = input.connections.map((c) => ({ id: c.id, name: c.name.trim(), sshTarget: c.sshTarget }))
      host.route = input.route
      // A host with several connections gets an alias, which it keeps, so
      // projects started through it keep working.
      if (!host.alias && host.connections.length > 1) {
        host.alias = aliasFor(host.name, new Set(draft.hosts.flatMap((h) => (h.alias ? [h.alias] : []))))
      }
    })
    // Projects started through the alias follow a change to where the
    // connection in use goes (such as an edited address).
    const after = findHost(hostId)
    const moved = Boolean(before.alias) && connectionInUse(before).sshTarget !== connectionInUse(after).sshTarget
    await routing.apply(hostId, moved)
    live.reconcile()
    // Power settings are kept by the name the host is reached by.
    if (before.sshTarget !== after.sshTarget) await movePower(before.sshTarget, after.sshTarget)
  })
  handle(Channels.hostsSetRoute, z.tuple([id, route]), async (hostId, chosen) => {
    const host = findHost(hostId)
    if (isLocalHost(host)) throw new Error('This computer has no connections to choose from.')
    if (chosen !== AUTO_ROUTE && !host.connections.some((c) => c.id === chosen)) throw new Error('That connection doesn’t exist.')
    store.update((draft) => {
      const target = draft.hosts.find((h) => h.id === hostId)
      if (target) target.route = chosen
    })
    await routing.apply(hostId)
  })
  handle(Channels.hostsRemove, z.tuple([id]), async (hostId) => {
    const host = findHost(hostId)
    if (store.get().projects.some((p) => p.hostId === hostId)) {
      throw new Error('Move or remove the projects on this host first.')
    }
    // A schedule must not keep turning on a host that's gone from here.
    if (!isLocalHost(host) && (await readPower(host.sshTarget).catch(() => null))) await forgetPower(host.sshTarget)
    store.update((draft) => {
      draft.hosts = draft.hosts.filter((h) => h.id !== hostId)
      if (draft.settings.statusBarHostId === hostId) draft.settings.statusBarHostId = draft.hosts[0]?.id
    })
    void routing.refresh()
    live.reconcile()
  })
  handle(Channels.hostsRefresh, z.tuple([id]), (hostId) => live.refreshHost(findHost(hostId).id))
  handle(Channels.hostsPower, z.tuple([id]), (hostId) => readPower(findHost(hostId).sshTarget))
  handle(Channels.hostsSetPower, z.tuple([id, powerSettings]), async (hostId, settings) => {
    const host = findHost(hostId)
    // The page can't make commands run on this computer by itself: the user
    // allows new ones in a dialog of the operating system's.
    const current = (await readPower(host.sshTarget))?.settings
    const added = (['on', 'off'] as const).filter((action) => settings[action] && settings[action] !== current?.[action])
    if (added.length) {
      const { response } = await dialog.showMessageBox({
        type: 'question',
        message: `Let Elsehost run ${added.length === 1 ? 'this command' : 'these commands'} on this computer?`,
        detail: added.map((action) => `To turn ${host.name} ${action}:\n${settings[action]}`).join('\n\n'),
        buttons: ['Allow', 'Cancel'],
        defaultId: 0,
        cancelId: 1
      })
      if (response !== 0) return false
    }
    await savePower(host.sshTarget, settings)
    return true
  })
  handle(Channels.hostsTurnOn, z.tuple([id]), async (hostId) => {
    const result = await turnOn(findHost(hostId).sshTarget)
    void live.refreshHost(hostId)
    return result
  })
  handle(Channels.hostsTurnOff, z.tuple([id, z.boolean()]), async (hostId, force) => {
    const result = await turnOff(findHost(hostId).sshTarget, force)
    if (result.state === 'off') live.markOff(hostId)
    return result
  })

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
  handle(Channels.projectsRemove, z.tuple([id, z.object({ keepOnHost: z.boolean().optional() }).strict().optional()]), async (projectId, options) => {
    const project = findProject(projectId)
    if (!options?.keepOnHost) {
      // Everything the project created on its host goes first, so that
      // nothing is left behind once it's gone from Elsehost.
      await runJson<RuntimeRemoval>(['remove', '--yes', '--json', findHost(project.hostId).sshTarget], {
        cwd: project.path,
        // Large folders (such as dependencies) take a while to delete.
        timeoutMs: 30 * 60_000
      })
    }
    store.update((draft) => {
      draft.projects = draft.projects.filter((p) => p.id !== projectId)
    })
    live.reconcile()
  })
  handle(Channels.projectsStart, z.tuple([id]), (projectId) => live.startProject(findProject(projectId).id))
  handle(Channels.projectsStop, z.tuple([id]), (projectId) => live.stopProject(findProject(projectId).id))
  handle(Channels.projectsCheckPorts, z.tuple([id]), (projectId) => live.checkPorts(findProject(projectId).id))
  handle(Channels.projectsMovePorts, z.tuple([id, portMoves]), (projectId, moves) => live.movePorts(findProject(projectId).id, moves))
  handle(Channels.projectsResetPorts, z.tuple([id]), (projectId) => live.resetPorts(findProject(projectId).id))
  handle(Channels.projectsCreateManifest, z.tuple([folder]), async (path) => {
    await assertWritableProject(path)
    const result = await run(['init'], { cwd: path, timeoutMs: 60_000 })
    if (result.code !== 0) throw new Error(lastLine(result.stderr) || 'Couldn’t create elsehost.yaml.')
    refreshProjectAt(path)
  })
  handle(Channels.projectsOpenManifest, z.tuple([folder]), async (path) => {
    await assertWritableProject(path)
    const file = await findProjectFile(path)
    if (!file) throw new Error('This project doesn’t have an elsehost.yaml yet.')
    const error = await shell.openPath(file)
    if (error) throw new Error(error)
  })
  handle(Channels.projectsEject, z.tuple([folder]), async (path): Promise<string> => {
    await assertWritableProject(path)
    const result = await run(['eject'], { cwd: path, timeoutMs: 30_000 })
    if (result.code !== 0) throw new Error(lastLine(result.stderr) || 'Couldn’t eject to compose.yaml.')
    refreshProjectAt(path)
    return lastLine(result.stdout.split('\n')[0] ?? '')
  })
  handle(Channels.projectsRefresh, z.tuple([id]), (projectId) => live.refreshProject(findProject(projectId).id))

  // Choosing what runs on this computer, and starting and stopping apps.
  // Names are checked against the runtime's own rules before they're passed.
  const appName = z.string().regex(/^[a-z0-9][a-z0-9_-]{0,62}$/, 'Invalid app name.')
  const environment = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,62}$/, 'Invalid environment.')
  handle(
    Channels.projectsSelect,
    z.tuple([folder, z.object({ only: z.array(appName).max(256).nullable().optional(), environment: environment.optional() })]),
    async (path, choice): Promise<RuntimeSelection> => {
      await assertWritableProject(path)
      const args = ['select', '--json']
      if (choice.only === null) args.push('--all')
      else if (choice.only?.length === 0) args.push('--none')
      else if (choice.only) args.push('--only', choice.only.join(','))
      if (choice.environment) args.push('--env', choice.environment)
      return runJson<RuntimeSelection>(args, { cwd: path, timeoutMs: 30_000 })
    }
  )
  handle(Channels.projectsStatus, z.tuple([folder]), async (path): Promise<RuntimeStatus> => {
    await assertWritableProject(path)
    return runJson<RuntimeStatus>(['status', '--json'], { cwd: path, timeoutMs: 60_000 })
  })
  handle(Channels.projectsControl, z.tuple([folder, appName, z.boolean()]), async (path, name, start) => {
    await assertWritableProject(path)
    const result = await run([start ? 'start' : 'stop', name], { cwd: path, timeoutMs: 5 * 60_000 })
    if (result.code !== 0) throw new Error(lastLine(result.stderr) || `Couldn’t ${start ? 'start' : 'stop'} ${name}.`)
  })

  // Configuring with the developer's Claude Code. Runs only write
  // .offload/proposal.*, and applying only writes offload.yml.
  handle(Channels.configureCheck, z.tuple([]), () => configure.check())
  handle(Channels.configureKeyStatus, z.tuple([]), () => anthropicKey.status())
  handle(Channels.configureForgetKey, z.tuple([]), () => anthropicKey.forget())
  handle(
    Channels.configureStart,
    z.tuple([folder, z.array(z.string().trim().min(1).max(2000)).max(20), z.object({ value: z.string().max(1024), remember: z.boolean() }).optional()]),
    async (path, answers, key) => {
      await assertWritableProject(path)
      let apiKey: string | undefined
      if (key) {
        apiKey = parseAnthropicKey(key.value)
        if (key.remember) await anthropicKey.save(apiKey)
      } else {
        apiKey = await anthropicKey.reveal()
      }
      if (!apiKey) throw new Error('Enter your Anthropic API key to configure with Claude Code.')
      await configure.start(path, answers, apiKey)
    }
  )
  handle(Channels.configureCancel, z.tuple([folder]), (path) => configure.cancel(path))
  handle(Channels.configureShow, z.tuple([folder]), async (path) => {
    await assertWritableProject(path)
    return configure.show(path)
  })
  handle(Channels.configureApply, z.tuple([folder]), async (path) => {
    await assertWritableProject(path)
    if (configure.running(path)) throw new Error('Wait for Claude Code to finish first.')
    await configure.apply(path)
    refreshProjectAt(path)
  })
  handle(Channels.configureDiscard, z.tuple([folder]), async (path) => {
    await assertWritableProject(path)
    await configure.discard(path)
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
      if ('runtimePath' in patch) {
        setRuntimeOverride(settings.runtimePath)
        shares.runtimeChanged()
      }
      if ('pollIntervalSeconds' in patch) live.reschedule()
    }
  )
  // Sharing on the internet ------------------------------------------------

  handle(Channels.sharesSupport, z.tuple([]), () => shares.support())
  handle(Channels.sharesGet, z.tuple([id]), (projectId) => shares.get(findProject(projectId).id))
  handle(Channels.sharesRefresh, z.tuple([id]), (projectId) => shares.refresh(findProject(projectId).id))
  handle(Channels.sharesStart, z.tuple([id, shareInput]), (projectId, input) => shares.start(findProject(projectId).id, input))
  handle(Channels.sharesStop, z.tuple([id, z.array(shareName).min(1).max(64).nullable()]), (projectId, names) =>
    shares.stop(findProject(projectId).id, names)
  )
  handle(Channels.sharesMetrics, z.tuple([id]), (projectId) => shares.metrics(findProject(projectId).id))
  handle(Channels.tokensList, z.tuple([]), () => tokens.list())
  // A token is accepted, and never given back. An account's token is checked
  // with Cloudflare (through the runtime) before it's saved.
  handle(Channels.tokensSave, z.tuple([credentialInput]), async (input) => {
    if (input.kind === 'tunnel') return tokens.save(input)
    const token = await tokens.check(input)
    const domains = await shares.domains(token)
    if (!domains.length) throw new Error('This API token can’t use any active domain. Give it Zone · DNS · Edit and Zone · Zone · Read for your domain.')
    if (!domains.some((domain) => domain.tunnels)) {
      throw new Error(`This API token can’t manage tunnels: give it Account · Cloudflare Tunnel · Edit. (${domains[0]!.problem ?? 'Cloudflare refused.'})`)
    }
    return tokens.save(input, domains)
  })
  handle(Channels.tokensRefresh, z.tuple([id]), async (credentialId) => {
    const credential = await tokens.reveal(credentialId)
    if (credential.kind !== 'account') throw new Error('Only accounts have domains.')
    return tokens.setDomains(credentialId, await shares.domains(credential.token))
  })
  handle(Channels.tokensRemove, z.tuple([id]), (tokenId) => tokens.remove(tokenId))

  handle(Channels.openUrl, z.tuple([z.string().max(2048)]), async (url) => {
    if (!isSafeExternalUrl(url)) throw new Error('Only web links can be opened.')
    await shell.openExternal(url)
  })
  // The page has no clipboard permission (see hardenSessions): it asks for
  // plain text to be copied, such as a link or a command.
  handle(Channels.copyText, z.tuple([z.string().min(1).max(8192)]), (text) => {
    clipboard.writeText(text)
  })
}

/** Returns the last non-empty line of command output, without "Error: " or colors. */
function lastLine(text: string): string {
  // eslint-disable-next-line no-control-regex
  const plain = text.replace(/\x1b\[[0-9;]*m/g, '')
  const line = plain.trim().split('\n').filter(Boolean).pop() ?? ''
  return line.replace(/^Error:\s*/, '')
}
