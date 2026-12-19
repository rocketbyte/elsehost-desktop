// Pure helpers for sharing on the internet, used by the renderer and tested
// directly.

import type { RuntimeForward, RuntimeShare, ShareMetrics } from './types'

/** The share of the port that opens at localPort on this computer. */
export function shareForPort(shares: readonly RuntimeShare[], localPort: number): RuntimeShare | undefined {
  return shares.find((share) => share.localPort === localPort)
}

/** Each forwarded port (in port order) with its share, if it has one. */
export function sharePortsOf(forwards: readonly RuntimeForward[], shares: readonly RuntimeShare[]): { forward: RuntimeForward; share?: RuntimeShare }[] {
  return [...forwards].sort((a, b) => a.localPort - b.localPort).map((forward) => ({ forward, share: shareForPort(shares, forward.localPort) }))
}

/** Names a share: its app, such as "web", or its service and port. */
export function describeShare(share: Pick<RuntimeShare, 'label' | 'service' | 'port'>): string {
  return share.label || `${share.service}:${share.port}`
}

/** The hostname of a public address, for showing it compactly. */
export function hostnameOf(url: string): string {
  try {
    return new URL(url).hostname
  } catch {
    return url
  }
}

/** The share of requests that failed to reach the app, or undefined without requests. */
export function errorRate(metrics: Pick<ShareMetrics, 'requests' | 'errors'>): number | undefined {
  if (!metrics.requests) return undefined
  return Math.min(1, metrics.errors / metrics.requests)
}

export type StatusTone = 'good' | 'info' | 'warning' | 'critical'

/** Responses grouped by status class (2xx to 5xx), in order, with a tone for each. */
export function statusClasses(responses: Record<string, number> | undefined): { total: number; items: { label: string; tone: StatusTone; count: number }[] } {
  const items: { label: string; tone: StatusTone; count: number }[] = [
    { label: '2xx', tone: 'good', count: 0 },
    { label: '3xx', tone: 'info', count: 0 },
    { label: '4xx', tone: 'warning', count: 0 },
    { label: '5xx', tone: 'critical', count: 0 }
  ]
  let total = 0
  for (const [code, count] of Object.entries(responses ?? {})) {
    const item = items[Math.floor(Number(code) / 100) - 2]
    if (!item || !Number.isFinite(count)) continue
    item.count += count
    total += count
  }
  return { total, items }
}
