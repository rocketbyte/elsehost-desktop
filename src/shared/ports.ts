// Choosing free ports for a project's ports that are taken. The runtime
// checks and moves them ("offload ports"); this validates what the developer
// types before it's sent, so mistakes show next to the field.

import type { PortConflict, RuntimeForward } from './types'

/** The lowest port a port can be moved to; lower ones need privileges. */
export const MIN_MOVED_PORT = 1024

/**
 * Ports that browsers refuse to open ("bad ports" in the Fetch standard),
 * such as 6000 (X11): an app there answers tools like curl, but not a browser.
 */
const BROWSER_BLOCKED_PORTS = new Set([
  1, 7, 9, 11, 13, 15, 17, 19, 20, 21, 22, 23, 25, 37, 42, 43, 53, 69, 77, 79, 87, 95, 101, 102, 103, 104, 109, 110, 111, 113, 115, 117, 119,
  123, 135, 137, 139, 143, 161, 179, 389, 427, 465, 512, 513, 514, 515, 526, 530, 531, 532, 540, 548, 554, 556, 563, 587, 601, 636, 989, 990,
  993, 995, 1719, 1720, 1723, 2049, 3659, 4045, 4190, 5060, 5061, 6000, 6566, 6665, 6666, 6667, 6668, 6669, 6679, 6697, 10080
])

/** Whether browsers refuse to open a port. */
export function isBrowserBlockedPort(port: number): boolean {
  return BROWSER_BLOCKED_PORTS.has(port)
}

/** Names what listens at a forwarded port: its app's process, or its service. */
export function forwardLabel(forward: Pick<RuntimeForward, 'label' | 'service' | 'name'>): string {
  return forward.label || forward.service || forward.name
}

/**
 * Checks the ports chosen for taken ones. values are what was typed, by the
 * taken port; reserved are the project's other ports. Returns an error per
 * taken port, or nothing when every choice is fine.
 */
export function validatePortChoices(
  conflicts: PortConflict[],
  values: Record<number, string>,
  reserved: Iterable<number>
): Record<number, string> {
  const errors: Record<number, string> = {}
  const own = new Set(reserved)
  const taken = new Set(conflicts.map((conflict) => conflict.port))
  const chosen = new Map<number, number>()
  for (const conflict of conflicts) {
    const text = (values[conflict.port] ?? '').trim()
    if (!/^\d{1,5}$/.test(text)) {
      errors[conflict.port] = 'Enter a port number.'
      continue
    }
    const port = Number(text)
    if (port < MIN_MOVED_PORT || port > 65535) {
      errors[conflict.port] = `Use a port from ${MIN_MOVED_PORT} to 65535.`
    } else if (isBrowserBlockedPort(port)) {
      errors[conflict.port] = `Browsers refuse port ${port}; choose another.`
    } else if (taken.has(port)) {
      errors[conflict.port] = `Port ${port} is taken too.`
    } else if (own.has(port)) {
      errors[conflict.port] = `Port ${port} is another of this project’s ports.`
    } else if (chosen.has(port)) {
      errors[conflict.port] = `Port ${port} is chosen twice.`
    } else {
      chosen.set(port, conflict.port)
    }
  }
  return errors
}

/** Says what holds a taken port, such as “Used by DHC-Monorepo” or “Used on homelab”. */
export function describeHolder(conflict: PortConflict, hostName: string): string {
  const where: string[] = []
  if (conflict.local) where.push(conflict.heldBy ? conflict.heldBy.name : 'another app on this computer')
  if (conflict.server) where.push(conflict.serverProject ? `${conflict.serverProject} on ${hostName}` : `something on ${hostName}`)
  return `Used by ${where.join(' and by ')}`
}

/** Names a port's service, or sandbox process, as “dev › web”. */
export function portLabel(conflict: Pick<PortConflict, 'service' | 'process'>): string {
  return conflict.process ? `${conflict.service} › ${conflict.process}` : conflict.service
}
