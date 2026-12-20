// Small UI primitives used across views.

import { useEffect, useRef, type ReactNode } from 'react'
import { AlertTriangle, CheckCircle2, Info, Loader2, X, XCircle } from 'lucide-react'
import type { HostHealth, ProjectRunState, RuntimeCheck, RuntimeContainer } from '@shared/types'
import { formatPort } from '@shared/logic'
import { openLocalPort } from '../lib/open'

/** The app mark: a location pin holding a terminal prompt (see build/icon.svg). */
// The "else e" mark: a lowercase e whose open tail sweeps out to the right as
// an arrow. Same artwork as build/icon.svg, on a 100-unit grid.
export function Logo({ size = 22 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 100 100" aria-hidden="true">
      <defs>
        <linearGradient id="eh-tile" x1="0.1" y1="0" x2="0.9" y2="1">
          <stop offset="0" stopColor="#4f8cff" />
          <stop offset="0.55" stopColor="#5b5bf0" />
          <stop offset="1" stopColor="#7c3aed" />
        </linearGradient>
      </defs>
      <rect width="100" height="100" rx="23" fill="url(#eh-tile)" />
      {/* Heavier strokes when small, so the e stays open at title-bar size. */}
      <g fill="none" stroke="#fff" strokeWidth={size >= 48 ? 10 : 11.5} strokeLinecap="round" strokeLinejoin="round">
        <path d="M23 46H65" />
        <path d="M65 46A21 21 0 1 0 44 67H79" />
        <path d="M72 60L79 67L72 74" />
      </g>
    </svg>
  )
}

// The wordmark: lowercase Space Grotesk, "else" in the brand indigo.
export function Wordmark() {
  return (
    <span className="wordmark" aria-label="Elsehost">
      <span className="wordmark-else" aria-hidden="true">else</span>
      <span aria-hidden="true">host</span>
    </span>
  )
}

export function Spinner({ size = 14 }: { size?: number }) {
  return <Loader2 size={size} className="spin" />
}

const HEALTH: Record<HostHealth, { color: string; label: string }> = {
  healthy: { color: 'green', label: 'Connected' },
  degraded: { color: 'amber', label: 'Degraded' },
  offline: { color: 'red', label: 'Offline' },
  connecting: { color: 'gray', label: 'Connecting' },
  unknown: { color: 'gray', label: 'Unknown' }
}

export function healthLabel(health: HostHealth): string {
  return HEALTH[health].label
}

export function HealthDot({ health }: { health: HostHealth }) {
  const { color } = HEALTH[health]
  return <span className={`dot ${color} ${health === 'connecting' ? 'pulse' : ''}`} />
}

export function HealthPill({ health }: { health: HostHealth }) {
  const { color, label } = HEALTH[health]
  return (
    <span className={`pill ${color}`}>
      <span className={`dot ${health === 'connecting' ? 'pulse' : ''}`} />
      {label}
    </span>
  )
}

const STATE: Record<ProjectRunState, { color: string; label: string }> = {
  running: { color: 'green', label: 'Running' },
  starting: { color: 'blue', label: 'Starting' },
  stopping: { color: 'amber', label: 'Stopping' },
  stopped: { color: '', label: 'Stopped' },
  error: { color: 'red', label: 'Needs attention' }
}

/**
 * A project's state. A running project whose host can't be reached is
 * "Unreachable": its sync and port forwards are still set up on this
 * computer, retrying, but nothing answers on its ports until the host is back.
 */
export function StatePill({ state, hostOffline, hostName }: { state: ProjectRunState; hostOffline?: boolean; hostName?: string }) {
  if (state === 'running' && hostOffline) {
    return (
      <span className="pill amber" title={`Started, but ${hostName ?? 'its host'} can’t be reached. Sync and ports reconnect on their own when it’s back.`}>
        <span className="dot pulse" />
        Unreachable
      </span>
    )
  }
  const { color, label } = STATE[state]
  const busy = state === 'starting' || state === 'stopping'
  return (
    <span className={`pill ${color}`}>
      {busy ? <Spinner size={11} /> : <span className="dot" />}
      {label}
    </span>
  )
}

export function ContainerStatePill({ container }: { container: RuntimeContainer }) {
  const color =
    container.state === 'running' ? 'green' : container.state === 'restarting' || container.state === 'paused' ? 'amber' : container.state === 'dead' ? 'red' : ''
  return (
    <span className={`pill ${color}`} title={container.status}>
      <span className="dot" />
      {container.state[0]?.toUpperCase()}
      {container.state.slice(1)}
    </span>
  )
}

export function Meter({ label, value, percent, detail }: { label: string; value: string; percent: number; detail?: string }) {
  const level = percent >= 90 ? 'crit' : percent >= 75 ? 'warn' : ''
  return (
    <div className="meter" title={detail}>
      <div className="row">
        <span className="label">{label}</span>
        <span className="value">{value}</span>
      </div>
      <div className={`bar ${level}`}>
        <span style={{ width: `${Math.max(2, percent)}%` }} />
      </div>
    </div>
  )
}

export function EmptyState({ icon, title, children, action }: { icon: ReactNode; title: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className="empty">
      <div className="art">{icon}</div>
      <h3>{title}</h3>
      {children && <p>{children}</p>}
      {action}
    </div>
  )
}

export function Banner({ kind, title, children }: { kind: 'error' | 'warning' | 'info'; title?: string; children?: ReactNode }) {
  const Icon = kind === 'error' ? XCircle : kind === 'warning' ? AlertTriangle : Info
  return (
    <div className={`banner ${kind}`} role={kind === 'error' ? 'alert' : 'status'}>
      <Icon size={16} />
      <div className="text selectable">
        {title && <strong>{title}</strong>}
        {children}
      </div>
    </div>
  )
}

/** Renders `code`-quoted spans in runtime messages as inline code. */
export function RichText({ text }: { text: string }) {
  const parts = text.split(/"([^"]+)"/g)
  return (
    <>
      {parts.map((part, index) => (index % 2 ? <code key={index}>{part}</code> : <span key={index}>{part}</span>))}
    </>
  )
}

export function CheckList({ checks }: { checks: RuntimeCheck[] }) {
  return (
    <div className="checks">
      {checks.map((check) => {
        const Icon = check.status === 'ok' ? CheckCircle2 : check.status === 'warning' ? AlertTriangle : XCircle
        return (
          <div className="check" key={check.name}>
            <Icon size={16} className={`icon ${check.status}`} />
            <div className="selectable">
              <div className="name">{check.name}</div>
              <div className="detail">{check.detail}</div>
              {check.fix && (
                <div className="fix">
                  <RichText text={check.fix} />
                </div>
              )}
            </div>
          </div>
        )
      })}
    </div>
  )
}

const MAX_INLINE_PORTS = 2

/** Port chips; published ports that the project forwards become links. */
export function Ports({ container, forwarded }: { container: RuntimeContainer; forwarded?: Map<number, number> }) {
  if (!container.ports.length) return <span className="muted">–</span>
  // Show a few ports inline and summarize the rest, so rows stay one line tall.
  const visible = container.ports.slice(0, MAX_INLINE_PORTS)
  const hidden = container.ports.slice(MAX_INLINE_PORTS)
  return (
    <span className="ports">
      {visible.map((port) => {
        const local = port.hostPort ? forwarded?.get(port.hostPort) : undefined
        const key = `${port.hostIp}-${port.hostPort}-${port.containerPort}-${port.protocol}`
        if (local) {
          return (
            <button
              key={key}
              className="port link"
              title={`Forwarded to this computer at localhost:${local}`}
              onClick={(event) => {
                event.stopPropagation()
                openLocalPort(local)
              }}
            >
              localhost:{local}
            </button>
          )
        }
        const where = port.hostIp === '127.0.0.1' || port.hostIp === '::1' ? 'Published on the host’s loopback only' : port.hostPort ? 'Published on the host' : 'Not published'
        return (
          <span key={key} className="port" title={where}>
            {formatPort(port)}
          </span>
        )
      })}
      {hidden.length > 0 && (
        <span className="port more" title={hidden.map(formatPort).join(', ')}>
          +{hidden.length}
        </span>
      )}
    </span>
  )
}

export function Modal({
  title,
  subtitle,
  children,
  footer,
  onClose,
  wide
}: {
  title: string
  subtitle?: string
  children: ReactNode
  footer: ReactNode
  onClose: () => void
  wide?: boolean
}) {
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      // Only the topmost dialog closes, when dialogs are stacked.
      const overlays = document.querySelectorAll('.overlay')
      if (event.key === 'Escape' && ref.current?.parentElement === overlays[overlays.length - 1]) onClose()
    }
    window.addEventListener('keydown', onKey)
    ref.current?.querySelector<HTMLElement>('input, select, button.primary')?.focus()
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])
  return (
    <div className="overlay" onMouseDown={(event) => event.target === event.currentTarget && onClose()}>
      <div className={`modal ${wide ? 'wide' : ''}`} role="dialog" aria-modal="true" aria-label={title} ref={ref}>
        <div className="modal-header">
          <div style={{ flex: 1 }}>
            <h2>{title}</h2>
            {subtitle && <p>{subtitle}</p>}
          </div>
          <button className="icon-btn" onClick={onClose} aria-label="Close">
            <X size={16} />
          </button>
        </div>
        <div className="modal-body">{children}</div>
        <div className="modal-footer">{footer}</div>
      </div>
    </div>
  )
}

export function Tabs<T extends string>({
  tabs,
  active,
  onChange
}: {
  tabs: { id: T; label: string; count?: number; icon?: ReactNode }[]
  active: T
  onChange: (id: T) => void
}) {
  return (
    <div className="tabs" role="tablist">
      {tabs.map((tab) => (
        <button key={tab.id} role="tab" aria-selected={tab.id === active} className={`tab ${tab.id === active ? 'active' : ''}`} onClick={() => onChange(tab.id)}>
          {tab.icon}
          {tab.label}
          {tab.count !== undefined && <span className="count">{tab.count}</span>}
        </button>
      ))}
    </div>
  )
}
