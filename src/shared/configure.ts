// Configure events from the runtime (`offload configure --json`).

import type { ConfigureEvent } from './types'

/** Parses an event line, ignoring anything that isn't a v1 event. */
export function parseConfigureEvent(line: string): ConfigureEvent | undefined {
  let value: unknown
  try {
    value = JSON.parse(line)
  } catch {
    return undefined
  }
  if (!value || typeof value !== 'object') return undefined
  const event = value as Partial<ConfigureEvent>
  if (event.v !== 1 || typeof event.kind !== 'string' || typeof event.title !== 'string') return undefined
  return {
    v: 1,
    kind: event.kind,
    title: event.title.slice(0, 2000),
    detail: typeof event.detail === 'string' ? event.detail.slice(0, 4000) : undefined,
    failed: event.failed === true
  }
}
