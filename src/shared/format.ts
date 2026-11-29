// Display formatting. Pure and dependency-free.

const UNITS = ['B', 'KB', 'MB', 'GB', 'TB', 'PB']

/** Formats bytes using binary multiples with familiar labels ("1.5 GB"). */
export function formatBytes(bytes: number | undefined, digits = 1): string {
  if (!bytes || bytes < 0 || !Number.isFinite(bytes)) return '0 B'
  let value = bytes
  let unit = 0
  while (value >= 1024 && unit < UNITS.length - 1) {
    value /= 1024
    unit++
  }
  const fixed = unit === 0 || value >= 100 ? value.toFixed(0) : value.toFixed(digits)
  return `${fixed.replace(/\.0+$/, '')} ${UNITS[unit]}`
}

export function formatPercent(value: number | undefined): string {
  if (value === undefined || !Number.isFinite(value)) return '–'
  return `${value < 10 ? value.toFixed(1).replace(/\.0$/, '') : Math.round(value)}%`
}

export function percentOf(used: number, total: number): number {
  return total > 0 ? Math.min(100, Math.max(0, (used / total) * 100)) : 0
}

/** Formats a duration in seconds as "3d 4h", "2h 5m", or "42s". */
export function formatUptime(seconds: number | undefined): string {
  if (!seconds || seconds < 0) return '–'
  const d = Math.floor(seconds / 86400)
  const h = Math.floor((seconds % 86400) / 3600)
  const m = Math.floor((seconds % 3600) / 60)
  if (d > 0) return `${d}d ${h}h`
  if (h > 0) return `${h}h ${m}m`
  if (m > 0) return `${m}m`
  return `${Math.floor(seconds)}s`
}

/** Formats a timestamp relative to now ("just now", "5 min ago"). */
export function formatRelative(iso: string | number | undefined, now = Date.now()): string {
  if (iso === undefined) return 'never'
  const time = typeof iso === 'number' ? iso : Date.parse(iso)
  if (!Number.isFinite(time)) return 'never'
  const seconds = Math.round((now - time) / 1000)
  if (seconds < 10) return 'just now'
  if (seconds < 60) return `${seconds}s ago`
  if (seconds < 3600) return `${Math.floor(seconds / 60)} min ago`
  if (seconds < 86400) return `${Math.floor(seconds / 3600)} h ago`
  return `${Math.floor(seconds / 86400)} d ago`
}
