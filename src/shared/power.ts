// Turning hosts on and off. The runtime ("eh power") keeps the settings and
// runs the commands; this describes them.

export const WEEK_DAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'] as const
export type WeekDay = (typeof WEEK_DAYS)[number]

const DAY_LABELS: Record<WeekDay, string> = { mon: 'Mon', tue: 'Tue', wed: 'Wed', thu: 'Thu', fri: 'Fri', sat: 'Sat', sun: 'Sun' }

export function dayLabel(day: WeekDay): string {
  return DAY_LABELS[day]
}

/** How and when a host turns on and off, as "eh power" keeps it. */
export interface PowerSettings {
  /** Shell commands that run on this computer. Empty when not set. */
  on: string
  off: string
  /** Turn on when a project starts there. */
  autoOn: boolean
  /** Turn off when the last project there stops. */
  autoOff: boolean
  /** How long the host may take to turn on; the runtime's default without it. */
  waitSeconds?: number
  schedule?: { days: WeekDay[]; time: string }
}

export interface HostPower {
  settings: PowerSettings
  /** What last happened with the settings. */
  last?: { at: string; action: 'on' | 'off'; trigger: 'command' | 'project' | 'schedule'; error?: string }
  /** When the schedule turns the host on next. */
  nextOn?: string
}

/** The outcome of turning a host on or off. */
export interface PowerResult {
  state: 'on' | 'off'
  changed: boolean
  /** What uses a host that was left on because of it. */
  inUse?: string[]
}

export const NO_POWER: PowerSettings = { on: '', off: '', autoOn: false, autoOff: false }

/** Settings without what can't work, such as a schedule without a command to run. */
export function cleanPower(settings: PowerSettings): PowerSettings {
  const on = settings.on.trim()
  const off = settings.off.trim()
  const { schedule } = settings
  return {
    ...settings,
    on,
    off,
    autoOn: settings.autoOn && on !== '',
    autoOff: settings.autoOff && off !== '',
    schedule: on && schedule?.days.length ? { days: WEEK_DAYS.filter((day) => schedule.days.includes(day)), time: schedule.time } : undefined
  }
}

/** When a host turns on and off by itself, in a few words. */
export function describePower(settings: PowerSettings): string {
  const parts: string[] = []
  if (settings.autoOn) parts.push('on when a project starts')
  if (settings.autoOff) parts.push('off when the last project stops')
  if (settings.schedule) {
    const { days, time } = settings.schedule
    const sorted = WEEK_DAYS.filter((day) => days.includes(day))
    const text = sorted.length === 7 ? 'every day' : sorted.join() === 'mon,tue,wed,thu,fri' ? 'Mon–Fri' : sorted.map(dayLabel).join(', ')
    parts.push(`on at ${time}, ${text}`)
  }
  return parts.length ? `Turns ${parts.join(' · ')}` : 'Turns on and off only when you choose'
}
