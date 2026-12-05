// Choosing free ports for a project's ports that are taken. The runtime
// checks and moves them ("offload ports"); this validates what the developer
// types before it's sent, so mistakes show next to the field.

import type { PortConflict } from './types'

/** The lowest port a port can be moved to; lower ones need privileges. */
export const MIN_MOVED_PORT = 1024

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
