// App chrome: title bar, sidebar, status bar, toasts, and the log viewer.

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  Boxes,
  CheckCircle2,
  ChevronUp,
  Cpu,
  FolderGit2,
  HardDrive,
  Info,
  MemoryStick,
  Plus,
  RefreshCw,
  Search,
  Server,
  Settings as SettingsIcon,
  XCircle
} from 'lucide-react'
import type { LogLine } from '@shared/types'
import { formatBytes, formatPercent, percentOf } from '@shared/format'
import { api, dismissToast, navigate, openDialog, setQuery, useStore, type Route } from '../lib/store'
import { HealthDot, healthLabel, Logo, Wordmark } from './ui'

export function TitleBar() {
  const query = useStore((s) => s.query)
  const route = useStore((s) => s.route)
  const input = useRef<HTMLInputElement>(null)
  const placeholder =
    route.view === 'hosts' ? 'Search hosts' : route.view === 'containers' || route.view === 'host' ? 'Search containers, images, ports' : 'Search projects'

  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault()
        input.current?.focus()
        input.current?.select()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  return (
    <header className="titlebar">
      <div className="brand">
        <Logo />
        <Wordmark />
      </div>
      <div className="search">
        <Search size={14} />
        <input
          ref={input}
          value={query}
          placeholder={placeholder}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={(event) => event.key === 'Escape' && setQuery('')}
          aria-label="Search"
        />
        {!query && <kbd>{api.platform === 'darwin' ? '⌘K' : 'Ctrl K'}</kbd>}
      </div>
      <div className="actions">
        <button className="btn sm primary" onClick={() => openDialog({ kind: 'add-project' })}>
          <Plus size={14} /> New project
        </button>
      </div>
    </header>
  )
}

function isActive(route: Route, view: string): boolean {
  if (view === 'projects') return route.view === 'projects' || route.view === 'project'
  if (view === 'hosts') return route.view === 'hosts' || route.view === 'host'
  return route.view === view
}

export function Sidebar() {
  const route = useStore((s) => s.route)
  const app = useStore((s) => s.app)
  const hosts = useStore((s) => s.hosts)
  const projects = useStore((s) => s.projects)
  const running = Object.values(projects).filter((p) => p.state === 'running').length
  const containerCount = Object.values(hosts).reduce(
    (sum, h) => sum + (h.info?.containers.filter((c) => c.state === 'running').length ?? 0),
    0
  )

  const items = [
    { view: 'projects', label: 'Projects', icon: <FolderGit2 size={16} />, count: running ? `${running} running` : String(app.projects.length) },
    { view: 'hosts', label: 'Hosts', icon: <Server size={16} />, count: String(app.hosts.length) },
    { view: 'containers', label: 'Containers', icon: <Boxes size={16} />, count: String(containerCount) }
  ] as const

  return (
    <nav className="sidebar" aria-label="Main">
      {items.map((item) => (
        <button key={item.view} className={`nav-item ${isActive(route, item.view) ? 'active' : ''}`} onClick={() => navigate({ view: item.view })}>
          {item.icon}
          {item.label}
          <span className="count">{item.count}</span>
        </button>
      ))}

      {app.hosts.length > 0 && <div className="section">Your hosts</div>}
      {app.hosts.map((host) => (
        <button
          key={host.id}
          className={`nav-item host-link ${route.view === 'host' && route.id === host.id ? 'active' : ''}`}
          onClick={() => navigate({ view: 'host', id: host.id })}
          title={`${host.name} · ${healthLabel(hosts[host.id]?.health ?? 'unknown')}`}
        >
          <HealthDot health={hosts[host.id]?.health ?? 'unknown'} />
          <span className="truncate">{host.name}</span>
        </button>
      ))}
      <button className="nav-item host-link" onClick={() => openDialog({ kind: 'add-host' })}>
        <Plus size={14} /> Add host
      </button>

      <div className="spacer" />
      <button className={`nav-item ${route.view === 'settings' ? 'active' : ''}`} onClick={() => navigate({ view: 'settings' })}>
        <SettingsIcon size={16} /> Settings
      </button>
    </nav>
  )
}

/** Bottom bar: the selected host's health and specs, like Docker Desktop's engine bar. */
export function StatusBar() {
  const app = useStore((s) => s.app)
  const hosts = useStore((s) => s.hosts)
  const [menu, setMenu] = useState(false)
  const [version, setVersion] = useState('')
  useEffect(() => void api.getAppVersion().then(setVersion), [])

  const host = app.hosts.find((h) => h.id === app.settings.statusBarHostId) ?? app.hosts[0]
  const status = host ? hosts[host.id] : undefined
  const info = status?.info
  const health = status?.health ?? 'unknown'
  const running = info?.containers.filter((c) => c.state === 'running').length ?? 0

  if (!host) {
    return (
      <footer className="statusbar">
        <button className="item" onClick={() => openDialog({ kind: 'add-host' })}>
          <span className="dot gray" /> No host yet — <strong>add one</strong>
        </button>
        <span className="grow" />
        <span className="item">v{version}</span>
      </footer>
    )
  }

  return (
    <footer className="statusbar">
      <button className="item" onClick={() => setMenu((open) => !open)} title="Choose the host shown here">
        <HealthDot health={health} />
        <strong>{host.name}</strong>
        <span>{healthLabel(health)}</span>
        <ChevronUp size={12} />
      </button>
      {info && status?.health !== 'offline' && (
        <>
          <span className="sep" />
          <span className="item" title="Time for the host to respond over SSH">
            {info.connectMs} ms
          </span>
          <span className="sep" />
          <span className="item" title={`${info.cpu.model} · load ${info.cpu.load1.toFixed(2)}`}>
            <Cpu size={13} /> CPU {formatPercent(info.cpu.usagePercent)}
            <span className="mini-bar">
              <span style={{ width: `${info.cpu.usagePercent}%` }} />
            </span>
          </span>
          <span className="item" title="Memory in use">
            <MemoryStick size={13} /> RAM {formatBytes(info.memory.usedBytes)} / {formatBytes(info.memory.totalBytes)}
            <span className="mini-bar">
              <span style={{ width: `${percentOf(info.memory.usedBytes, info.memory.totalBytes)}%` }} />
            </span>
          </span>
          <span className="item" title="Free space in the host’s home directory">
            <HardDrive size={13} /> Disk {formatBytes(info.disk.availableBytes)} free
          </span>
          <span className="sep" />
          <button className="item" onClick={() => navigate({ view: 'host', id: host.id })}>
            <Boxes size={13} /> {running} of {info.containers.length} containers running
          </button>
        </>
      )}
      {status?.health === 'offline' && (
        <span className="item truncate" title={status.error}>
          {status.error}
        </span>
      )}
      <span className="grow" />
      <button className="item" onClick={() => void api.hosts.refresh(host.id)} title="Refresh now">
        <RefreshCw size={12} className={status?.refreshing ? 'spin' : ''} />
      </button>
      <span className="item">v{version}</span>

      {menu && (
        <>
          <div style={{ position: 'fixed', inset: 0, zIndex: 39 }} onClick={() => setMenu(false)} />
          <div className="host-menu" role="menu">
            {app.hosts.map((h) => (
              <button
                key={h.id}
                role="menuitem"
                onClick={() => {
                  setMenu(false)
                  void api.settings.update({ statusBarHostId: h.id })
                }}
              >
                <HealthDot health={hosts[h.id]?.health ?? 'unknown'} />
                {h.name}
                <span className="sub">{h.id === host.id ? 'Shown' : healthLabel(hosts[h.id]?.health ?? 'unknown')}</span>
              </button>
            ))}
          </div>
        </>
      )}
    </footer>
  )
}

export function Toasts() {
  const toasts = useStore((s) => s.toasts)
  return (
    <div className="toasts" aria-live="polite">
      {toasts.map((t) => {
        const Icon = t.kind === 'success' ? CheckCircle2 : t.kind === 'error' ? XCircle : Info
        return (
          <div key={t.id} className="toast" onClick={() => dismissToast(t.id)}>
            <Icon size={18} className={`icon ${t.kind}`} />
            <div className="msg">
              <strong>{t.title}</strong>
              {t.message && <span>{t.message}</span>}
            </div>
          </div>
        )
      })}
    </div>
  )
}

const EMPTY: LogLine[] = []

/** A terminal-style log view that sticks to the bottom unless scrolled up. */
/** A line's time, with the date for lines from another day (history survives restarts). */
function formatLogTime(at: number): string {
  const date = new Date(at)
  const time = date.toLocaleTimeString([], { hour12: false })
  return date.toDateString() === new Date().toDateString() ? time : `${date.toLocaleDateString([], { month: 'short', day: 'numeric' })} ${time}`
}

export function LogViewer({ source, tall, placeholder }: { source: string; tall?: boolean; placeholder?: string }) {
  const lines = useStore((s) => s.logs[source] ?? EMPTY)
  const query = useStore((s) => s.query.toLowerCase())
  const ref = useRef<HTMLDivElement>(null)
  const stick = useRef(true)
  const visible = useMemo(() => (query ? lines.filter((l) => l.text.toLowerCase().includes(query)) : lines), [lines, query])

  useLayoutEffect(() => {
    const element = ref.current
    if (element && stick.current) element.scrollTop = element.scrollHeight
  }, [visible])

  return (
    <div
      ref={ref}
      className={`logs ${tall ? 'tall' : ''}`}
      onScroll={(event) => {
        const element = event.currentTarget
        stick.current = element.scrollHeight - element.scrollTop - element.clientHeight < 24
      }}
    >
      {visible.length === 0 && <div className="empty-log">{placeholder ?? 'No output yet.'}</div>}
      {visible.map((line, index) => (
        <div className={`line ${line.stream}`} key={index}>
          <span className="time">{formatLogTime(line.at)}</span>
          <span>{line.text}</span>
        </div>
      ))}
    </div>
  )
}
