// Pure helpers for sharing on the internet, used by the renderer and tested
// directly.

import type { ProjectShares, RuntimeForward, RuntimeShare, ShareMetrics } from './types'

/** How often a project's shares are read while one is being started. */
const FAST_READ_MS = 3_000
/** How often they're read otherwise: they rarely change on their own. */
const SLOW_READ_MS = 60_000

/** Whether a share is starting or has a problem, or the shares couldn't be read. */
export function isUnsettled({ shares, error }: Pick<ProjectShares, 'shares' | 'error'>): boolean {
  return !!error || shares.some((share) => share.state === 'starting' || share.state === 'error')
}

/** When to read shares again. One that stays unsettled, after that many reads, is read less and less often. */
export function nextReadMs(shares: Pick<ProjectShares, 'shares' | 'error' | 'pending'>, unsettledReads: number): number {
  if (shares.pending.length) return FAST_READ_MS
  if (!isUnsettled(shares)) return SLOW_READ_MS
  return Math.min(FAST_READ_MS * 2 ** Math.max(0, unsettledReads - 1), SLOW_READ_MS)
}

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

/** What kind of share it is, for people. */
export function shareKind(share: Pick<RuntimeShare, 'mode' | 'managed'>): string {
  if (share.mode === 'quick') return 'Quick link'
  return share.managed ? 'Custom domain' : 'Custom domain · tunnel'
}

/**
 * Whether a share can be stopped alone. A custom domain's share whose route
 * was set in the Cloudflare dashboard stops only with the project's tunnel.
 */
export function canStopAlone(share: Pick<RuntimeShare, 'mode' | 'managed'>): boolean {
  return share.mode === 'quick' || Boolean(share.managed)
}

/** Shares grouped by the connector that serves them, in the order they're listed. */
export function connectorsOf(shares: readonly RuntimeShare[]): { connector: string; mode: RuntimeShare['mode']; shares: RuntimeShare[] }[] {
  const groups = new Map<string, { connector: string; mode: RuntimeShare['mode']; shares: RuntimeShare[] }>()
  for (const share of shares) {
    const key = share.connector || share.name
    const group = groups.get(key) ?? { connector: key, mode: share.mode, shares: [] }
    group.shares.push(share)
    groups.set(key, group)
  }
  return [...groups.values()]
}

/** The forwarded ports that aren't shared yet. */
export function unsharedPorts(forwards: readonly RuntimeForward[], shares: readonly RuntimeShare[]): RuntimeForward[] {
  return forwards.filter((forward) => !shareForPort(shares, forward.localPort))
}

/** Checks one name under a domain, such as "demo"; returns why it can't be used, if it can't. */
export function hostLabelProblem(label: string): string | undefined {
  if (!label) return 'Enter a name.'
  if (label.length > 63) return 'Use up to 63 characters.'
  if (!/^[a-z0-9]([a-z0-9-]*[a-z0-9])?$/.test(label)) return 'Use lowercase letters, digits, and dashes, without a dash at either end.'
  return undefined
}
