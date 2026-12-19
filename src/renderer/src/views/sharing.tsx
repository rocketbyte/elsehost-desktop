// Sharing running apps on the internet: the dialog that shares a port, the
// address chips shown on shared ports, the project's Sharing tab with its
// Cloudflare metrics, and the saved tunnels in Settings.

import { useEffect, useMemo, useRef, useState } from 'react'
import { Activity, AlertTriangle, Check, Copy, ExternalLink, Globe, KeyRound, Link2, Plus, Shield, Square, Trash2, Zap } from 'lucide-react'
import type { Project, RuntimeForward, RuntimeShare, ShareMetrics, ShareMetricsEntry, ShareMode, TunnelToken } from '@shared/types'
import { describeShare, errorRate, hostnameOf, statusClasses, shareForPort, sharePortsOf } from '@shared/shares'
import { formatUptime } from '@shared/format'
import { api, attempt, cleanError, loadSharingSupport, openDialog, toast, useStore } from '../lib/store'
import { Banner, EmptyState, Modal, RichText, Spinner } from '../components/ui'

const EMPTY_SHARES: RuntimeShare[] = []

/** A project's shares, as last seen. */
export function useShares(projectId: string): { shares: RuntimeShare[]; pending: number[]; error?: string } {
  const entry = useStore((s) => s.shares[projectId])
  return useMemo(
    () => ({ shares: entry?.shares ?? EMPTY_SHARES, pending: entry?.pending.map((p) => p.localPort) ?? [], error: entry?.error }),
    [entry]
  )
}

/** Whether the runtime can share; sharing is hidden with older runtimes. */
export function useCanShare(): boolean {
  return useStore((s) => Boolean(s.sharing?.runtime))
}

export function CopyButton({ text, label = 'Copy link' }: { text: string; label?: string }) {
  const [copied, setCopied] = useState(false)
  return (
    <button
      className="icon-btn"
      title={copied ? 'Copied' : label}
      aria-label={label}
      onClick={(event) => {
        event.stopPropagation()
        void navigator.clipboard.writeText(text).then(() => {
          setCopied(true)
          setTimeout(() => setCopied(false), 1500)
        })
      }}
    >
      {copied ? <Check size={14} /> : <Copy size={14} />}
    </button>
  )
}

async function stopShares(project: Project, shares: RuntimeShare[] | null): Promise<void> {
  const ok = await attempt('Couldn’t stop sharing', async () => {
    await api.shares.stop(project.id, shares ? shares.map((s) => s.name) : null)
    return true
  })
  if (ok) toast('info', shares?.length === 1 ? `Stopped sharing ${describeShare(shares[0]!)}` : 'Stopped sharing', 'Its links don’t open anymore.')
}

const STATE_LABEL: Record<RuntimeShare['state'], { color: string; label: string }> = {
  live: { color: 'green', label: 'Live' },
  starting: { color: 'blue', label: 'Connecting' },
  'app-stopped': { color: 'amber', label: 'App stopped' },
  error: { color: 'red', label: 'Problem' }
}

export function ShareStatePill({ share }: { share: RuntimeShare }) {
  const { color, label } = STATE_LABEL[share.state]
  return (
    <span className={`pill ${color}`} title={share.detail}>
      {share.state === 'starting' ? <Spinner size={11} /> : <span className={`dot ${share.state === 'live' ? 'pulse-live' : ''}`} />}
      {label}
    </span>
  )
}

/**
 * A shared port's public address: its state, the address (which opens it),
 * and copy and stop.
 */
export function ShareLink({ project, share, compact }: { project: Project; share: RuntimeShare; compact?: boolean }) {
  const url = share.urls[0]
  const [stopping, setStopping] = useState(false)
  return (
    <span className={`share-link ${share.state}`} title={share.detail}>
      <Globe size={13} className="globe" />
      {url ? (
        <button className="share-url" onClick={() => void api.openUrl(url)} title={`Open ${url}`}>
          {hostnameOf(url)}
        </button>
      ) : (
        <span className="muted">{share.state === 'starting' ? 'Getting its address…' : 'No address yet'}</span>
      )}
      {!compact && share.state !== 'live' && <ShareStatePill share={share} />}
      {url && <CopyButton text={url} />}
      <button
        className="icon-btn danger"
        title="Stop sharing"
        aria-label="Stop sharing"
        disabled={stopping}
        onClick={(event) => {
          event.stopPropagation()
          setStopping(true)
          void stopShares(project, [share]).finally(() => setStopping(false))
        }}
      >
        {stopping ? <Spinner size={13} /> : <Square size={12} />}
      </button>
    </span>
  )
}

/** The button that shares a forwarded port. */
export function ShareButton({ projectId, localPort, pending }: { projectId: string; localPort: number; pending?: boolean }) {
  return (
    <button
      className="btn sm share-btn"
      disabled={pending}
      title="Share on the internet"
      onClick={(event) => {
        event.stopPropagation()
        openDialog({ kind: 'share', projectId, localPort })
      }}
    >
      {pending ? <Spinner size={13} /> : <Globe size={13} />} {pending ? 'Sharing…' : 'Share'}
    </button>
  )
}

// ---------------------------------------------------------------------------

export function ShareDialog({ projectId, localPort, onClose }: { projectId: string; localPort: number; onClose: () => void }) {
  const project = useStore((s) => s.app.projects.find((p) => p.id === projectId))
  const forward = useStore((s) => s.projects[projectId]?.plan?.forwards.find((f) => f.localPort === localPort))
  const running = useStore((s) => s.projects[projectId]?.state === 'running')
  const secureStorage = useStore((s) => s.sharing?.secureStorage ?? false)
  const { shares, pending } = useShares(projectId)
  const existing = shareForPort(shares, localPort)
  const [mode, setMode] = useState<ShareMode>('quick')
  const [keepHost, setKeepHost] = useState(false)
  const [tokens, setTokens] = useState<TunnelToken[] | null>(null)
  const [tokenId, setTokenId] = useState('')
  const [adding, setAdding] = useState(false)
  const [sharing, setSharing] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const what = forward?.service ?? forward?.name ?? `port ${localPort}`

  useEffect(() => {
    void api.tokens.list().then((list) => {
      setTokens(list)
      setTokenId((current) => current || list[0]?.id || '')
    })
  }, [])

  if (!project) return null
  const share = async (): Promise<void> => {
    setSharing(true)
    setError(null)
    try {
      const result = await api.shares.start(projectId, { localPort, mode, tokenId: mode === 'domain' ? tokenId : undefined, keepHost: mode === 'quick' && keepHost })
      toast('success', result.existing ? `${what} was already shared` : `${what} is on the internet`, result.urls[0])
    } catch (e) {
      setError(cleanError(e))
    } finally {
      setSharing(false)
    }
  }
  const busy = sharing || pending.includes(localPort)
  const ready = running && !busy && (mode === 'quick' || Boolean(tokenId))

  if (existing) {
    const url = existing.urls[0]
    return (
      <Modal
        title={`${what} is shared`}
        subtitle={`localhost:${localPort} is on the internet too.`}
        onClose={onClose}
        footer={
          <>
            <span className="grow" />
            <button className="btn danger" onClick={() => void stopShares(project, [existing]).then(onClose)}>
              <Square size={13} /> Stop sharing
            </button>
            {url && (
              <button className="btn primary" onClick={() => void api.openUrl(url)}>
                <ExternalLink size={14} /> Open
              </button>
            )}
          </>
        }
      >
        <div className="share-result">
          <div className="share-result-head">
            <ShareStatePill share={existing} />
            <span className="muted">{existing.mode === 'quick' ? 'Quick link' : 'Your domain'}</span>
          </div>
          {existing.urls.length ? (
            existing.urls.map((u) => (
              <div className="share-address" key={u}>
                <Link2 size={15} />
                <code className="selectable">{u}</code>
                <CopyButton text={u} />
              </div>
            ))
          ) : (
            <div className="muted">{existing.state === 'starting' ? 'Connecting to Cloudflare… its address appears in a moment.' : 'Its address isn’t known yet.'}</div>
          )}
          {existing.detail && <Banner kind={existing.state === 'error' ? 'error' : 'warning'}>{existing.detail}</Banner>}
          <p className="muted share-note">
            <Shield size={13} /> Anyone with the link can open it.{' '}
            {existing.mode === 'quick' && 'Quick links are temporary: the address changes if the share restarts.'}
          </p>
        </div>
      </Modal>
    )
  }

  return (
    <Modal
      title={`Share ${what} on the internet`}
      subtitle={`What opens at localhost:${localPort} gets a public HTTPS address, through Cloudflare.`}
      onClose={onClose}
      footer={
        <>
          <span className="grow muted" style={{ fontSize: 12 }}>
            {busy ? 'Starting a Cloudflare connector next to the app. It takes a few seconds.' : 'Stop sharing any time; stopping the project stops it too.'}
          </span>
          <button className="btn" onClick={onClose}>
            {busy ? 'Close' : 'Cancel'}
          </button>
          <button className="btn primary" disabled={!ready} onClick={() => void share()}>
            {busy ? <Spinner /> : <Globe size={14} />} {busy ? 'Sharing…' : 'Share'}
          </button>
        </>
      }
    >
      {!running && <Banner kind="warning">Start the project first: only running apps can be shared.</Banner>}
      <div className="share-modes" role="radiogroup" aria-label="Address">
        <button role="radio" aria-checked={mode === 'quick'} className={`share-mode ${mode === 'quick' ? 'selected' : ''}`} onClick={() => setMode('quick')}>
          <Zap size={18} />
          <span>
            <strong>Quick link</strong>
            <span>A random trycloudflare.com address, in seconds. No account needed. Best for demos and testing on a phone.</span>
          </span>
        </button>
        <button role="radio" aria-checked={mode === 'domain'} className={`share-mode ${mode === 'domain' ? 'selected' : ''}`} onClick={() => setMode('domain')}>
          <Globe size={18} />
          <span>
            <strong>Your domain</strong>
            <span>A stable address on your own domain, through a tunnel in your Cloudflare account. Best for webhooks and APIs.</span>
          </span>
        </button>
      </div>

      {mode === 'quick' && (
        <label className="toggle share-option">
          <input type="checkbox" checked={keepHost} onChange={(e) => setKeepHost(e.target.checked)} />
          <span>
            Pass the public address to the app
            <span className="hint">
              By default the app sees localhost:{localPort}, as on this computer, so dev servers that check it answer. Turn this on if the app builds links or
              redirects from the address it’s opened at.
            </span>
          </span>
        </label>
      )}

      {mode === 'domain' && (
        <div className="field">
          <label htmlFor="share-tunnel">Cloudflare tunnel</label>
          {tokens === null ? (
            <div className="muted">
              <Spinner /> Loading…
            </div>
          ) : adding || tokens.length === 0 ? (
            secureStorage ? (
              <AddTunnelForm
                onSaved={(token) => {
                  setTokens((list) => [...(list ?? []), token])
                  setTokenId(token.id)
                  setAdding(false)
                }}
                onCancel={tokens.length ? () => setAdding(false) : undefined}
                route={forward ? routeHint(forward) : undefined}
              />
            ) : (
              <Banner kind="warning">This computer can’t keep secrets encrypted, so tunnel tokens can’t be saved. Use a quick link, or share from a terminal with “offload share --token-file”.</Banner>
            )
          ) : (
            <div className="input-row">
              <select id="share-tunnel" className="select grow" value={tokenId} onChange={(e) => setTokenId(e.target.value)}>
                {tokens.map((token) => (
                  <option key={token.id} value={token.id}>
                    {token.name}
                  </option>
                ))}
              </select>
              <button className="btn" onClick={() => setAdding(true)}>
                <Plus size={14} /> Add
              </button>
            </div>
          )}
          {forward && tokens?.length && !adding ? (
            <span className="hint">
              The tunnel needs a public hostname whose service is <code>{routeHint(forward)}</code>. If it’s missing, Elsehost tells you what to add.
            </span>
          ) : null}
        </div>
      )}

      <div className="share-warning">
        <AlertTriangle size={15} />
        <span>
          <strong>Anyone with the link can open this app.</strong> Share only what’s safe to show, and don’t use real secrets or customer data in it.
          {mode === 'quick' && ' Quick links are temporary and change when the share restarts.'}
        </span>
      </div>
      {error && (
        <Banner kind="error" title="Couldn’t share it">
          <RichText text={error} />
        </Banner>
      )}
    </Modal>
  )
}

/** The service a tunnel's public hostname must route to (a guess: the runtime says for sure). */
function routeHint(forward: RuntimeForward): string {
  return `http://${forward.service ?? forward.name}:${forward.remotePort}`
}

function AddTunnelForm({ onSaved, onCancel, route }: { onSaved: (token: TunnelToken) => void; onCancel?: () => void; route?: string }) {
  const [name, setName] = useState('')
  const [token, setToken] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const save = async (): Promise<void> => {
    setSaving(true)
    setError(null)
    try {
      const saved = await api.tokens.save({ name, token })
      setToken('')
      toast('success', `Tunnel “${saved.name}” saved`, 'Its token is encrypted on this computer.')
      onSaved(saved)
    } catch (e) {
      setError(cleanError(e))
    } finally {
      setSaving(false)
    }
  }
  return (
    <div className="tunnel-form">
      <ol className="tunnel-steps">
        <li>
          In the{' '}
          <a onClick={() => void api.openUrl('https://one.dash.cloudflare.com/')}>Cloudflare dashboard</a>, open Networks → Tunnels, and create a
          Cloudflared tunnel.
        </li>
        <li>Copy the command it shows to install a connector, and paste it below. Elsehost keeps only the token, encrypted.</li>
        <li>
          Add a public hostname to the tunnel{route ? (
            <>
              {' '}
              whose service is <code>{route}</code>
            </>
          ) : null}
          .
        </li>
      </ol>
      <div className="input-row">
        <input className="input" placeholder="Name, such as Staging" value={name} maxLength={64} onChange={(e) => setName(e.target.value)} />
      </div>
      <textarea
        className="input mono token-input"
        placeholder="cloudflared service install eyJhIjoi…"
        value={token}
        rows={3}
        spellCheck={false}
        autoComplete="off"
        autoCapitalize="off"
        onChange={(e) => setToken(e.target.value)}
      />
      {error && <Banner kind="error">{error}</Banner>}
      <div className="input-row" style={{ justifyContent: 'flex-end' }}>
        {onCancel && (
          <button className="btn ghost" onClick={onCancel}>
            Cancel
          </button>
        )}
        <button className="btn" disabled={saving || !name.trim() || !token.trim()} onClick={() => void save()}>
          {saving ? <Spinner /> : <KeyRound size={14} />} Save tunnel
        </button>
      </div>
    </div>
  )
}

// ---------------------------------------------------------------------------

/** How often metrics are read while the Sharing tab is open. */
const METRICS_INTERVAL_MS = 5_000
/** Points kept for each share's request chart (five minutes). */
const HISTORY_POINTS = 60

interface Sample {
  at: number
  requests: number
}

/** Reads the project's metrics while mounted, keeping a short history for charts. */
function useShareMetrics(projectId: string, active: boolean) {
  const [entries, setEntries] = useState<ShareMetricsEntry[]>([])
  const [history, setHistory] = useState<Record<string, Sample[]>>({})
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    if (!active) return
    let stopped = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const read = async (): Promise<void> => {
      try {
        const next = await api.shares.metrics(projectId)
        if (stopped) return
        setEntries(next)
        setError(null)
        const at = Date.now()
        setHistory((previous) => {
          const updated: Record<string, Sample[]> = {}
          for (const entry of next) {
            if (!entry.metrics) continue
            const samples = previous[entry.name] ?? []
            // A restarted connector starts counting again.
            const kept = samples.length && samples[samples.length - 1]!.requests > entry.metrics.requests ? [] : samples
            updated[entry.name] = [...kept, { at, requests: entry.metrics.requests }].slice(-HISTORY_POINTS)
          }
          return updated
        })
      } catch (e) {
        if (!stopped) setError(cleanError(e))
      }
      if (!stopped) timer = setTimeout(() => void read(), METRICS_INTERVAL_MS)
    }
    void read()
    return () => {
      stopped = true
      clearTimeout(timer)
    }
  }, [projectId, active])
  return { entries, history, error }
}

/** The project's Sharing tab: every forwarded port, its address, and how much it's used. */
export function SharingTab({ project, forwards, running }: { project: Project; forwards: RuntimeForward[]; running: boolean }) {
  const { shares, pending, error } = useShares(project.id)
  const { entries, history, error: metricsError } = useShareMetrics(project.id, running && shares.length > 0)
  const sorted = sharePortsOf(forwards, shares)

  if (!running) {
    return (
      <div className="card">
        <EmptyState icon={<Globe size={28} />} title="Share your app on the internet">
          Start the project, then give any of its ports a public HTTPS address through Cloudflare, for demos, teammates, phones, and webhooks.
        </EmptyState>
      </div>
    )
  }
  if (!sorted.length) {
    return (
      <div className="card">
        <EmptyState icon={<Globe size={28} />} title="Nothing to share">
          This project doesn’t publish any ports. Add ports to its apps in offload.yml to share them.
        </EmptyState>
      </div>
    )
  }

  return (
    <>
      {error && <Banner kind="warning" title="Couldn’t read the shares">{error}</Banner>}
      <div className="table-wrap" style={{ marginBottom: 20 }}>
        <table className="share-table">
          <thead>
            <tr>
              <th>App</th>
              <th>This computer</th>
              <th>On the internet</th>
              <th className="narrow">Status</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {sorted.map(({ forward, share }) => (
              <tr key={forward.localPort}>
                <td className="primary-text">{forward.service ?? forward.name}</td>
                <td className="mono text-2">localhost:{forward.localPort}</td>
                <td>{share ? <ShareLink project={project} share={share} compact /> : <span className="muted">Not shared</span>}</td>
                <td className="narrow">{share ? <ShareStatePill share={share} /> : <span className="muted">–</span>}</td>
                <td className="actions">
                  {!share && <ShareButton projectId={project.id} localPort={forward.localPort} pending={pending.includes(forward.localPort)} />}
                  {share && (
                    <button className="btn sm ghost" onClick={() => openDialog({ kind: 'share', projectId: project.id, localPort: forward.localPort })}>
                      Details
                    </button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {shares.length > 0 && (
        <>
          <div className="section-head">
            <h2>
              <Activity size={15} /> Traffic
            </h2>
            <span className="muted">From Cloudflare’s connector, every few seconds while this tab is open.</span>
            <span className="grow" />
            <button className="btn sm danger" onClick={() => void stopShares(project, null)}>
              <Square size={12} /> Stop sharing all
            </button>
          </div>
          {metricsError && <Banner kind="warning">{metricsError}</Banner>}
          <div className="grid cols-2">
            {shares.map((share) => (
              <ShareMetricsCard key={share.name} share={share} entry={entries.find((e) => e.name === share.name)} samples={history[share.name] ?? []} />
            ))}
          </div>
        </>
      )}
    </>
  )
}

function ShareMetricsCard({ share, entry, samples }: { share: RuntimeShare; entry?: ShareMetricsEntry; samples: Sample[] }) {
  const metrics = entry?.metrics
  return (
    <div className="card share-metrics">
      <div className="card-header">
        <Globe size={15} />
        <h2 className="truncate">{share.label ?? share.service}</h2>
        <span className="muted mono truncate">{share.urls[0] ? hostnameOf(share.urls[0]) : ''}</span>
        <span className="grow" />
        <ShareStatePill share={share} />
      </div>
      <div className="card-body">
        {!metrics ? (
          <div className="muted">
            {share.state === 'starting'
              ? 'Traffic shows here once the share is live.'
              : share.state === 'app-stopped'
                ? 'The app is stopped, so nothing is served.'
                : (entry?.error ?? (entry ? 'No traffic yet.' : 'Reading metrics…'))}
          </div>
        ) : (
          <MetricsBody metrics={metrics} samples={samples} />
        )}
      </div>
    </div>
  )
}

function MetricsBody({ metrics, samples }: { metrics: ShareMetrics; samples: Sample[] }) {
  const rate = errorRate(metrics)
  const classes = statusClasses(metrics.responses)
  return (
    <>
      <div className="metric-tiles">
        <div className="metric-tile">
          <span className="label">Requests</span>
          <span className="value">{metrics.requests.toLocaleString()}</span>
        </div>
        <div className="metric-tile" title="Requests that couldn’t reach the app, such as when it doesn’t answer">
          <span className="label">Unreachable</span>
          <span className="value">{rate === undefined ? '–' : `${(rate * 100).toFixed(rate > 0 && rate < 0.01 ? 2 : 1)}%`}</span>
        </div>
        <div className="metric-tile">
          <span className="label">In flight</span>
          <span className="value">{metrics.inFlight.toLocaleString()}</span>
        </div>
        <div className="metric-tile">
          <span className="label">Up for</span>
          <span className="value">{formatUptime(metrics.uptimeSeconds)}</span>
        </div>
      </div>
      <RequestChart samples={samples} />
      {classes.total > 0 && (
        <div className="status-breakdown" aria-label="Responses by status">
          <div className="status-bar">
            {classes.items.map((item) =>
              item.count ? <span key={item.label} className={`seg ${item.tone}`} style={{ flexGrow: item.count }} title={`${item.label}: ${item.count.toLocaleString()}`} /> : null
            )}
          </div>
          <div className="status-legend">
            {classes.items.map((item) => (
              <span key={item.label}>
                <span className={`swatch ${item.tone}`} /> {item.label} <strong>{item.count.toLocaleString()}</strong>
              </span>
            ))}
          </div>
        </div>
      )}
      <div className="metric-foot muted">
        {metrics.connections} connection{metrics.connections === 1 ? '' : 's'} to Cloudflare
        {metrics.locations.length ? ` · ${metrics.locations.map((l) => l.toUpperCase()).join(', ')}` : ''}
      </div>
    </>
  )
}

/** Requests per minute over the last few minutes: a single 2px line, with a hover readout. */
function RequestChart({ samples }: { samples: Sample[] }) {
  const [hover, setHover] = useState<number | null>(null)
  const ref = useRef<SVGSVGElement>(null)
  const points = useMemo(() => {
    const result: { at: number; perMinute: number }[] = []
    for (let i = 1; i < samples.length; i++) {
      const seconds = (samples[i]!.at - samples[i - 1]!.at) / 1000
      result.push({ at: samples[i]!.at, perMinute: seconds > 0 ? ((samples[i]!.requests - samples[i - 1]!.requests) * 60) / seconds : 0 })
    }
    return result
  }, [samples])
  const width = 320
  const height = 64
  if (points.length < 2) {
    return <div className="request-chart empty muted">The chart fills in as requests come in.</div>
  }
  const max = Math.max(1, ...points.map((p) => p.perMinute))
  const x = (i: number): number => (i / (points.length - 1)) * width
  const y = (v: number): number => height - 2 - (v / max) * (height - 6)
  const line = points.map((p, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(p.perMinute).toFixed(1)}`).join('')
  const shown = hover ?? points.length - 1
  const current = points[shown]!
  return (
    <div className="request-chart">
      <div className="request-chart-head">
        <span className="label">Requests per minute</span>
        <span className="value">
          {Math.round(current.perMinute).toLocaleString()}
          <span className="muted"> {hover === null ? 'now' : new Date(current.at).toLocaleTimeString()}</span>
        </span>
      </div>
      <svg
        ref={ref}
        viewBox={`0 0 ${width} ${height}`}
        preserveAspectRatio="none"
        role="img"
        aria-label={`Requests per minute, now ${Math.round(points[points.length - 1]!.perMinute)}`}
        onMouseMove={(event) => {
          const box = ref.current?.getBoundingClientRect()
          if (!box) return
          setHover(Math.max(0, Math.min(points.length - 1, Math.round(((event.clientX - box.left) / box.width) * (points.length - 1)))))
        }}
        onMouseLeave={() => setHover(null)}
      >
        <line x1="0" x2={width} y1={height - 2} y2={height - 2} className="baseline" />
        <path d={`${line}L${width},${height - 2}L0,${height - 2}Z`} className="area" />
        <path d={line} className="trend" vectorEffect="non-scaling-stroke" />
        {hover !== null && <line x1={x(hover)} x2={x(hover)} y1="0" y2={height} className="crosshair" vectorEffect="non-scaling-stroke" />}
      </svg>
    </div>
  )
}

// ---------------------------------------------------------------------------

/** Settings: the Cloudflare tunnels saved for sharing at your own domain. */
export function TunnelsCard() {
  const sharing = useStore((s) => s.sharing)
  const [tokens, setTokens] = useState<TunnelToken[] | null>(null)
  const [adding, setAdding] = useState(false)
  useEffect(() => {
    void loadSharingSupport()
    void api.tokens.list().then(setTokens)
  }, [])
  if (sharing && !sharing.runtime) return null
  const remove = async (token: TunnelToken): Promise<void> => {
    if (!window.confirm(`Remove the tunnel “${token.name}”?\n\nIts token is deleted from this computer. Shares using it keep running until they stop. The tunnel itself stays in your Cloudflare account.`)) return
    await attempt('Couldn’t remove the tunnel', async () => {
      await api.tokens.remove(token.id)
      setTokens((list) => list?.filter((t) => t.id !== token.id) ?? null)
    })
  }
  return (
    <div className="card" style={{ marginBottom: 20 }}>
      <div className="card-header">
        <Globe size={15} />
        <h2>Sharing on the internet</h2>
        <span className="grow" />
        {sharing?.secureStorage && !adding && (
          <button className="btn sm" onClick={() => setAdding(true)}>
            <Plus size={13} /> Add tunnel
          </button>
        )}
      </div>
      <div className="setting-row">
        <div className="grow">
          <div className="title">Cloudflare tunnels</div>
          <div className="desc">
            Quick links need nothing here. To share at your own domain, save a tunnel from your Cloudflare account. Tokens are encrypted by your operating system and never shown again.
          </div>
        </div>
      </div>
      {sharing && !sharing.secureStorage && (
        <div className="card-body">
          <Banner kind="warning">This computer can’t keep secrets encrypted, so tunnels can’t be saved here.</Banner>
        </div>
      )}
      {adding && (
        <div className="card-body">
          <AddTunnelForm
            onSaved={(token) => {
              setTokens((list) => [...(list ?? []), token])
              setAdding(false)
            }}
            onCancel={() => setAdding(false)}
          />
        </div>
      )}
      {tokens?.map((token) => (
        <div className="setting-row" key={token.id}>
          <KeyRound size={15} className="muted" />
          <div className="grow">
            <div className="title">{token.name}</div>
            <div className="desc mono selectable">Tunnel {token.tunnelId}</div>
          </div>
          <span className="muted">Added {new Date(token.addedAt).toLocaleDateString()}</span>
          <button className="icon-btn danger" title="Remove" aria-label={`Remove ${token.name}`} onClick={() => void remove(token)}>
            <Trash2 size={14} />
          </button>
        </div>
      ))}
    </div>
  )
}
