// A project's activity log, written by the runtime (.elsehost/activity.log):
// what up, down, start, stop, and remove printed, from the app or from a
// terminal, as JSON Lines. Pure and dependency-free.

import type { LogStream } from './types'

/** The log, relative to the project's state folder (.elsehost, or .offload before the rename). */
export const ACTIVITY_FILE = 'activity.log'

/** What the app sets OFFLOAD_CLIENT to, so its own runs can be told apart. */
export const ELSEHOST_CLIENT = 'Elsehost'

export interface ActivityEntry {
  at: string
  run: string
  command: string
  client?: string
  stream: LogStream
  text: string
  outcome?: 'succeeded' | 'failed' | (string & {})
}

function isEntry(value: unknown): value is ActivityEntry {
  const entry = value as ActivityEntry
  return (
    typeof entry === 'object' &&
    entry !== null &&
    typeof entry.run === 'string' &&
    typeof entry.text === 'string' &&
    typeof entry.command === 'string' &&
    (entry.stream === 'stdout' || entry.stream === 'stderr' || entry.stream === 'system')
  )
}

/**
 * Parses complete lines from text read from the log. The last line may be
 * cut off mid-write, so it's returned as the rest, to prepend to what's read
 * next. Lines that aren't entries are skipped.
 */
export function splitActivity(text: string): { entries: ActivityEntry[]; rest: string } {
  const end = text.lastIndexOf('\n')
  const rest = text.slice(end + 1)
  const entries: ActivityEntry[] = []
  for (const line of text.slice(0, end + 1).split('\n')) {
    if (!line.trim()) continue
    try {
      const value: unknown = JSON.parse(line)
      if (isEntry(value)) entries.push(value)
    } catch {
      // A torn or foreign line.
    }
  }
  return { entries, rest }
}

/** The CLI names a run's first line starts with: eh, or offload before the rename. */
const RUN_PREFIXES = ['eh ', 'elsehost ', 'offload ']

/** Whether an entry is a run's first: the command that started it. */
export function isRunStart(entry: ActivityEntry): boolean {
  return entry.stream === 'system' && !entry.outcome && RUN_PREFIXES.some((prefix) => entry.text.startsWith(prefix))
}

/** Whether an entry is a run's last: its outcome. */
export function isRunEnd(entry: ActivityEntry): boolean {
  return Boolean(entry.outcome)
}

/** The process that wrote a run ("<time>-<pid>"), to tell whether it's still going. */
export function processOfRun(run: string): number | undefined {
  const pid = Number(run.slice(run.lastIndexOf('-') + 1))
  return Number.isInteger(pid) && pid > 0 ? pid : undefined
}

/** The project state a run in progress puts the project in, if any. */
export function transitionOf(command: string): 'starting' | 'stopping' | undefined {
  if (command === 'up') return 'starting'
  if (command === 'down' || command === 'remove') return 'stopping'
  return undefined
}

/** How an entry reads in the app: a run's first line says where it came from. */
export function describeEntry(entry: ActivityEntry): { stream: LogStream; text: string; at: number } {
  const at = Date.parse(entry.at)
  let text = entry.text
  if (isRunStart(entry)) {
    const from = !entry.client ? 'a terminal' : entry.client === ELSEHOST_CLIENT ? 'Elsehost' : entry.client
    text = `$ ${entry.text}   (from ${from})`
  }
  return { stream: entry.stream, text, at: Number.isFinite(at) ? at : Date.now() }
}
