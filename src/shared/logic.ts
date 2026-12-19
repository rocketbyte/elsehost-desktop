// Pure helpers shared by the main process and renderer. This module must not
// import Electron or Node APIs so that it can be unit tested directly.

import type { Host, HostConnection, HostHealth, RuntimeContainer, RuntimeHostInfo, RuntimePlan, UpdateHostInput } from './types'

/** Connections slower than this to first response are shown as degraded. */
export const SLOW_CONNECTION_MS = 2500

/** Accepts SSH aliases and user@host[:port]-style targets, never options. */
export const SSH_TARGET_PATTERN = /^[A-Za-z0-9_][A-Za-z0-9._@:-]{0,252}$/

/** Matches Docker container names. */
export const CONTAINER_NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,254}$/

export function isValidSshTarget(target: string): boolean {
  return SSH_TARGET_PATTERN.test(target) && target !== LOCAL_TARGET
}

/**
 * The runtime's name for this computer as a server. It's reserved: an SSH
 * alias of the same name can't be a host's connection.
 */
export const LOCAL_TARGET = 'local'

/** Whether a host is this computer, which runs projects with its own Docker. */
export function isLocalHost(host: Pick<Host, 'kind'> | undefined): boolean {
  return host?.kind === 'local'
}

/** The platforms where this computer can be a host. */
export function canBeLocalHost(platform: string): boolean {
  return platform === 'darwin' || platform === 'linux'
}

/** A host route that uses the first connection that answers, in the host's order. */
export const AUTO_ROUTE = 'auto'

/** Starts the SSH aliases that Elsehost defines. */
export const ALIAS_PREFIX = 'elsehost-'

/** The most connections a host can have. */
export const MAX_CONNECTIONS = 6

/** Matches ids of connections, including ones made by the edit form. */
export const CONNECTION_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/

/** Makes an SSH alias for a host from its name, unlike the taken ones. */
export function aliasFor(name: string, taken: ReadonlySet<string>): string {
  const slug =
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 40) || 'host'
  let alias = ALIAS_PREFIX + slug
  for (let n = 2; taken.has(alias); n++) alias = `${ALIAS_PREFIX}${slug}-${n}`
  return alias
}

/** The connection a host uses now. */
export function connectionInUse(host: Pick<Host, 'connections' | 'activeConnectionId'>): HostConnection {
  return host.connections.find((c) => c.id === host.activeConnectionId) ?? host.connections[0]!
}

/** What ssh and offload are given for a host: its alias, or its only connection's target. */
export function hostTarget(host: Pick<Host, 'alias' | 'connections' | 'activeConnectionId'>): string {
  return host.alias ?? connectionInUse(host).sshTarget
}

/**
 * Chooses the connection for a route: the chosen one, or (automatically) the
 * first one, in order, that answers. Without any that answer, it keeps the
 * current one.
 */
export function chooseConnection(
  connections: readonly HostConnection[],
  route: string,
  current: string,
  answers: (connection: HostConnection) => boolean
): string {
  if (route !== AUTO_ROUTE) return connections.some((c) => c.id === route) ? route : connections[0]!.id
  return connections.find(answers)?.id ?? (connections.some((c) => c.id === current) ? current : connections[0]!.id)
}

/** Checks a host's edit form, returning what's wrong, if anything. */
export function hostInputProblem(input: UpdateHostInput, otherHosts: readonly Host[]): string | undefined {
  const name = input.name.trim()
  if (!name || name.length > 64) return 'Enter a name of up to 64 characters.'
  if (input.connections.length === 0) return 'Add a connection.'
  if (input.connections.length > MAX_CONNECTIONS) return `A host can have up to ${MAX_CONNECTIONS} connections.`
  const names = new Set<string>()
  const targets = new Set<string>()
  for (const connection of input.connections) {
    const label = connection.name.trim()
    if (!CONNECTION_ID_PATTERN.test(connection.id)) return 'A connection is invalid.'
    if (!label || label.length > 32) return 'Give each connection a name of up to 32 characters.'
    if (names.has(label.toLowerCase())) return `Two connections are named “${label}”.`
    names.add(label.toLowerCase())
    if (connection.sshTarget === LOCAL_TARGET) return `“${LOCAL_TARGET}” stands for this computer; add it as This computer instead.`
    if (!isValidSshTarget(connection.sshTarget)) return `“${connection.sshTarget}” isn’t an SSH host alias or user@host.`
    if (connection.sshTarget.startsWith(ALIAS_PREFIX)) return `“${connection.sshTarget}” is an alias Elsehost defines; use the host’s own SSH alias or address.`
    if (targets.has(connection.sshTarget)) return `“${connection.sshTarget}” is listed twice.`
    targets.add(connection.sshTarget)
    const owner = otherHosts.find((h) => h.connections.some((c) => c.sshTarget === connection.sshTarget))
    if (owner) return `“${connection.sshTarget}” is already a connection of ${owner.name}.`
  }
  if (input.route !== AUTO_ROUTE && !input.connections.some((c) => c.id === input.route)) return 'Choose which connection to use.'
  return undefined
}

export function isValidContainerName(name: string): boolean {
  return CONTAINER_NAME_PATTERN.test(name)
}

/** Derives a host's health from its latest inspection. */
export function computeHealth(
  info: RuntimeHostInfo | undefined,
  error: string | undefined
): { health: HostHealth; notice?: string } {
  if (error) return { health: 'offline' }
  if (!info) return { health: 'unknown' }
  if (!info.docker.available) {
    return { health: 'degraded', notice: info.docker.error || 'Docker is not available.' }
  }
  if (info.connectMs > SLOW_CONNECTION_MS) {
    return { health: 'degraded', notice: `Slow connection (${info.connectMs} ms to respond).` }
  }
  return { health: 'healthy' }
}

/** Mirrors the runtime's autoconfig.SanitizeProjectName. */
export function sanitizeProjectName(name: string): string {
  let result = ''
  for (const ch of name.toLowerCase()) {
    result += /[a-z0-9_-]/.test(ch) ? ch : '-'
  }
  result = result.replace(/^[_-]+/, '').replace(/-+$/, '')
  return result || 'project'
}

/** The Compose project name a project's containers carry on the host. */
export function composeProjectName(folderPath: string, plan?: RuntimePlan): string {
  const remote = plan?.remoteDirectory?.replace(/\/+$/, '')
  if (remote) {
    const base = remote.slice(remote.lastIndexOf('/') + 1)
    if (base && base !== '~') return base
  }
  const folder = folderPath.replace(/[\\/]+$/, '')
  return sanitizeProjectName(folder.slice(Math.max(folder.lastIndexOf('/'), folder.lastIndexOf('\\')) + 1))
}

/** Returns the containers belonging to a Compose project. */
export function containersForProject(
  containers: RuntimeContainer[] | undefined,
  composeName: string
): RuntimeContainer[] {
  return (containers ?? []).filter((container) => container.project === composeName)
}

/** A short port label such as "3000→3000/tcp" or "5432/tcp". */
export function formatPort(port: { hostPort?: number; containerPort: number; protocol: string }): string {
  return port.hostPort
    ? `${port.hostPort}→${port.containerPort}/${port.protocol}`
    : `${port.containerPort}/${port.protocol}`
}

/**
 * Whether a URL belongs to the app's own page. In development the page is
 * served over http, so origins are compared. Packaged builds use a custom
 * scheme, whose origin is opaque ("null") in the WHATWG URL parser, so scheme
 * and host are compared instead.
 */
export function isAppPageUrl(raw: string | undefined, scheme: string, host: string, devUrl?: string): boolean {
  if (!raw) return false
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    return false
  }
  if (devUrl) return url.origin === new URL(devUrl).origin
  return url.protocol === `${scheme}:` && url.host === host
}
