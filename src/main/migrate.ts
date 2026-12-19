// Upgrades state files written by older releases. Kept apart from the store
// (which needs Electron) so that it can be tested directly.

import { randomUUID } from 'node:crypto'

/** The version of the state file this release writes. */
export const STATE_VERSION = 3

/**
 * Upgrades older files, one version at a time:
 * version 2 gave hosts a list of connections (a version 1 host becomes a host
 * with its target as its only connection), and version 3 gave hosts a kind
 * (hosts saved before are SSH hosts).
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
  if (state?.version === 2) {
    state.version = 3
    for (const host of state.hosts ?? []) host.kind = 'ssh'
  }
  return state
}
