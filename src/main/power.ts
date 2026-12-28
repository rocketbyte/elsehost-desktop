// Hosts' power settings, which the runtime keeps by server name, so that
// terminals and the app share them ("eh power").

import type { HostPower, PowerResult, PowerSettings } from '@shared/power'
import { runJson } from './runtime'

/** Turning on waits for the host, for as long as its settings say (at most 10 minutes). */
const TURN_ON_TIMEOUT_MS = 12 * 60_000
const TURN_OFF_TIMEOUT_MS = 5 * 60_000

/** Reads a host's settings, or null if it has none. */
export async function readPower(server: string): Promise<HostPower | null> {
  const { servers } = await runJson<{ servers: (HostPower & { server: string })[] }>(['power', 'list', '--json'])
  return servers.find((entry) => entry.server === server) ?? null
}

export async function savePower(server: string, settings: PowerSettings): Promise<void> {
  if (!settings.on && !settings.off) return forgetPower(server)
  // Commands go through standard input, so they don't show in process lists.
  await runJson(['power', 'set', server, '--settings-stdin', '--json'], { input: JSON.stringify(settings) })
}

export async function forgetPower(server: string): Promise<void> {
  await runJson(['power', 'unset', server, '--json'])
}

/** Keeps a host's settings when the name it's reached by changes. */
export async function movePower(from: string, to: string): Promise<void> {
  const power = await readPower(from)
  if (!power) return
  await savePower(to, power.settings)
  await forgetPower(from)
}

export function turnOn(server: string): Promise<PowerResult> {
  return runJson(['power', 'on', server, '--json'], { timeoutMs: TURN_ON_TIMEOUT_MS })
}

export function turnOff(server: string, force: boolean): Promise<PowerResult> {
  return runJson(['power', 'off', server, '--json', ...(force ? ['--force'] : [])], { timeoutMs: TURN_OFF_TIMEOUT_MS })
}
