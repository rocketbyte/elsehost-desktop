// Pure helpers shared by the main process and renderer. This module must not
// import Electron or Node APIs so that it can be unit tested directly.

import type { HostHealth, RuntimeContainer, RuntimeHostInfo, RuntimePlan } from './types'

/** Connections slower than this to first response are shown as degraded. */
export const SLOW_CONNECTION_MS = 2500

/** Accepts SSH aliases and user@host[:port]-style targets, never options. */
export const SSH_TARGET_PATTERN = /^[A-Za-z0-9_][A-Za-z0-9._@:-]{0,252}$/

/** Matches Docker container names. */
export const CONTAINER_NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,254}$/

export function isValidSshTarget(target: string): boolean {
  return SSH_TARGET_PATTERN.test(target)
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
