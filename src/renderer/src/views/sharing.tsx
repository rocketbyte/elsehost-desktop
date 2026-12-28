// Sharing running apps on the internet ("Public access"): the dialog that
// shares one port or all of them, the address chips shown on shared ports,
// the project's Public access tab with Cloudflare's traffic metrics, and the
// Cloudflare accounts and tunnels in Settings.
//
// Two kinds of share: a quick link (a temporary trycloudflare.com address,
// one connector per port), and a custom domain (stable hostnames on the
// developer's domain, through one Cloudflare tunnel and connector per
// project). A custom domain is set up with a connected Cloudflare account
// (recommended: Offload creates the tunnel, routes, and DNS records), or with
// a tunnel made in the Cloudflare dashboard (its tunnel token).

import { useEffect, useMemo, useRef, useState } from 'react'
import { Activity, AlertTriangle, Check, Copy, ExternalLink, Globe, KeyRound, Link2, Plus, RefreshCw, Shield, Square, Trash2, Zap } from 'lucide-react'
import type { CloudflareCredential, CredentialKind, Project, RuntimeForward, RuntimeShare, ShareMetrics, ShareMetricsEntry, ShareMode, SharePort } from '@shared/types'
import {
  canStopAlone,
  connectorsOf,
  describeShare,
  errorRate,
  hostLabelProblem,
  hostnameOf,
  shareForPort,
  shareKind,
  sharePortsOf,
  statusClasses,
  unsharedPorts
} from '@shared/shares'
import { formatUptime } from '@shared/format'
import { forwardLabel, isBrowserBlockedPort } from '@shared/ports'
import { api, attempt, cleanError, loadSharingSupport, openDialog, toast, useStore } from '../lib/store'
import { openForward, openInBrowser } from '../lib/open'
import { useCopy } from '../lib/clipboard'

/** A forwarded port, named by its app: a link to it on this computer while the project runs. */
export function LocalLink({ forward, running, showPort = true }: { forward: RuntimeForward; running: boolean; showPort?: boolean }) {
  const name = forwardLabel(forward)
  const address = `localhost:${forward.localPort}`
  const blocked = isBrowserBlockedPort(forward.localPort)
  const content = (
    <>
      <span className="local-name">{name}</span>
      {showPort && <span className="local-port">:{forward.localPort}</span>}
      {blocked && <AlertTriangle size={11} className="local-warning" aria-label="Browsers don’t open this port" />}
    </>
  )
  if (!running || !forward.url) {
    return (
      <span className="port local-link" title={`${name} at ${address}`}>
        {content}
      </span>
    )
  }
  return (
    <button
      className={`port link local-link${blocked ? ' blocked' : ''}`}
      title={blocked ? `${name} at ${address}: browsers don’t open port ${forward.localPort}` : `Open ${name} at http://${address}`}
      onClick={(event) => {
        event.stopPropagation()
        openForward(forward)
      }}
    >
      {content}
    </button>
  )
}
import { Banner, EmptyState, Modal, RichText, Spinner } from '../components/ui'

const EMPTY_SHARES: RuntimeShare[] = []
const EMPTY_PORTS: SharePort[] = []

/** A project's shares, as last seen. */
export function useShares(projectId: string): { shares: RuntimeShare[]; pending: number[]; ports: SharePort[]; error?: string } {
  const entry = useStore((s) => s.shares[projectId])
  return useMemo(
    () => ({
      shares: entry?.shares ?? EMPTY_SHARES,
      pending: entry?.pending.map((p) => p.localPort) ?? [],
      ports: entry?.ports ?? EMPTY_PORTS,
      error: entry?.error
    }),
    [entry]
  )
}

/** Whether the runtime can share; sharing is hidden with older runtimes. */
export function useCanShare(): boolean {
  return useStore((s) => Boolean(s.sharing?.runtime))
}

/** The saved Cloudflare accounts and tunnels. */
function useCredentials(): [CloudflareCredential[] | null, (update: (list: CloudflareCredential[]) => CloudflareCredential[]) => void] {
  const [credentials, setCredentials] = useState<CloudflareCredential[] | null>(null)
  useEffect(() => {
    let current = true
    void api.tokens.list().then(
      (list) => current && setCredentials(list),
      () => current && setCredentials([])
    )
    return () => {
      current = false
    }
  }, [])
  return [credentials, (update) => setCredentials((list) => update(list ?? []))]
}

export function CopyButton({ text, label = 'Copy link' }: { text: string; label?: string }) {
  const [copied, copy] = useCopy()
  return (
    <button
      className="icon-btn"
      title={copied ? 'Copied' : label}
      aria-label={label}
      onClick={(event) => {
        event.stopPropagation()
        copy(text)
      }}
    >
      {copied ? <Check size={14} /> : <Copy size={14} />}
    </button>
  )
}

/** Stops shares (all of the project's with null), and says what happened. */
export async function stopShares(project: Project, shares: RuntimeShare[] | null): Promise<boolean> {
  const result = await attempt('Couldn’t stop sharing', () => api.shares.stop(project.id, shares ? shares.map((s) => s.name) : null))
  if (!result) return false
  const title = shares?.length === 1 ? `Stopped sharing ${describeShare(shares[0]!)}` : `Stopped sharing ${project.name}`
  if (result.warnings.length) toast('info', title, result.warnings.join(' '))
  else toast('info', title, shares?.length === 1 ? 'Its link doesn’t open anymore.' : 'Its links don’t open anymore.')
  return true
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

/** Stops one share; a custom domain's dashboard route can only stop with the whole tunnel. */
function StopShareButton({ project, share }: { project: Project; share: RuntimeShare }) {
  const [stopping, setStopping] = useState(false)
  const alone = canStopAlone(share)
  return (
    <button
      className="icon-btn danger"
      title={alone ? 'Stop sharing' : 'This hostname is set in the Cloudflare dashboard: remove it there, or stop sharing all'}
      aria-label="Stop sharing"
      disabled={stopping || !alone}
      onClick={(event) => {
        event.stopPropagation()
        setStopping(true)
        void stopShares(project, [share]).finally(() => setStopping(false))
      }}
    >
      {stopping ? <Spinner size={13} /> : <Square size={12} />}
    </button>
  )
}

/**
 * A shared port's public address: its state, the address (which opens it),
 * and copy and stop.
 */
export function ShareLink({ project, share, compact }: { project: Project; share: RuntimeShare; compact?: boolean }) {
  const url = share.urls[0]
  return (
    <span className={`share-link ${share.state}`} title={share.detail ?? shareKind(share)}>
      <Globe size={13} className="globe" />
      {url ? (
        <button
          className="share-url"
          onClick={(event) => {
            event.stopPropagation()
            openInBrowser(url)
          }}
          title={`Open ${url}`}
        >
          {hostnameOf(url)}
        </button>
      ) : (
        <span className="muted">{share.state === 'starting' ? 'Getting its address…' : 'No address yet'}</span>
      )}
      {!compact && share.state !== 'live' && <ShareStatePill share={share} />}
      {url && <CopyButton text={url} />}
      <StopShareButton project={project} share={share} />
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

/**
 * "Share all": shares every port of a running project that isn't shared yet,
 * in one go. Hidden when there's nothing left to share.
 */
export function ShareAllButton({ project, forwards, compact }: { project: Project; forwards: RuntimeForward[]; compact?: boolean }) {
  const { shares, pending } = useShares(project.id)
  const left = unsharedPorts(forwards, shares)
  if (!left.length) return null
  const busy = left.every((forward) => pending.includes(forward.localPort))
  const open = (event: React.MouseEvent): void => {
    event.stopPropagation()
    openDialog({ kind: 'share', projectId: project.id })
  }
  if (compact) {
    return (
      <button className="icon-btn share" title={busy ? 'Sharing…' : 'Share all on the internet'} aria-label="Share all on the internet" disabled={busy} onClick={open}>
        {busy ? <Spinner size={14} /> : <Globe size={15} />}
      </button>
    )
  }
  return (
    <button className="btn" disabled={busy} title={`Give ${left.length === 1 ? 'its port' : `its ${left.length} ports`} public addresses`} onClick={open}>
      {busy ? <Spinner /> : <Globe size={15} />} {busy ? 'Sharing…' : shares.length ? 'Share the rest' : 'Share all'}
    </button>
  )
}

// ---------------------------------------------------------------------------

/** The share dialog: one port (localPort), or all of the project's ports ("Share all"). */
export function ShareDialog({ projectId, localPort, onClose }: { projectId: string; localPort?: number; onClose: () => void }) {
  const project = useStore((s) => s.app.projects.find((p) => p.id === projectId))
  const forwards = useStore((s) => s.projects[projectId]?.plan?.forwards)
  const running = useStore((s) => s.projects[projectId]?.state === 'running')
  const secureStorage = useStore((s) => s.sharing?.secureStorage ?? false)
  const { shares, pending, ports } = useShares(projectId)
  const all = localPort === undefined
  const forward = all ? undefined : forwards?.find((f) => f.localPort === localPort)
  const existing = all ? undefined : shareForPort(shares, localPort)
  const targets = useMemo(() => (all ? unsharedPorts(forwards ?? [], shares) : forward ? [forward] : []), [all, forwards, shares, forward])
  const [mode, setMode] = useState<ShareMode>('quick')
  const [keepHost, setKeepHost] = useState(false)
  const [credentials, updateCredentials] = useCredentials()
  const [credentialId, setCredentialId] = useState('')
  const [domain, setDomain] = useState('')
  const [hostLabel, setHostLabel] = useState<string | null>(null)
  const [connecting, setConnecting] = useState(false)
  const [sharing, setSharing] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const what = forward ? forwardLabel(forward) : `port ${localPort}`

  const credential = credentials?.find((c) => c.id === credentialId)
  const domains = credential?.kind === 'account' ? (credential.domains ?? []).filter((d) => d.tunnels) : []
  useEffect(() => {
    if (credentials && !credentials.some((c) => c.id === credentialId)) setCredentialId(credentials.find((c) => c.kind === 'account')?.id ?? credentials[0]?.id ?? '')
  }, [credentials, credentialId])
  useEffect(() => {
    if (!domains.some((d) => d.name === domain)) setDomain(domains[0]?.name ?? '')
  }, [domains, domain])

  /** The default hostname label of a port, as the runtime makes it. */
  const defaultLabel = (target: RuntimeForward): string | undefined => ports.find((p) => p.localPort === target.localPort)?.hostLabel
  const label = hostLabel ?? (forward ? (defaultLabel(forward) ?? '') : '')
  const labelProblem = !all && mode === 'domain' && credential?.kind === 'account' ? hostLabelProblem(label) : undefined

  if (!project) return null

  if (existing) return <ExistingShareDialog project={project} share={existing} what={what} localPort={localPort!} onClose={onClose} />

  const share = async (): Promise<void> => {
    setSharing(true)
    setError(null)
    try {
      const account = mode === 'domain' && credential?.kind === 'account'
      const result = await api.shares.start(projectId, {
        localPorts: targets.map((t) => t.localPort),
        all,
        mode,
        credentialId: mode === 'domain' ? credentialId : undefined,
        domain: account ? domain : undefined,
        hostname: account && !all ? label : undefined,
        keepHost
      })
      if (result.problems.length) {
        if (result.shares.length) toast('success', `Shared ${result.shares.length} of ${result.shares.length + result.problems.length}`, result.shares.map((s) => s.urls[0]).filter(Boolean).join('\n'))
        toast('error', `Couldn’t share ${result.problems.map((p) => p.label).join(', ')}`, result.problems.map((p) => `${p.label}: ${p.error}`).join('\n'))
      } else if (all) {
        toast('success', `${project.name} is on the internet`, result.shares.map((s) => s.urls[0]).filter(Boolean).join('\n'))
      } else {
        const first = result.shares[0]
        toast('success', first?.existing ? `${what} was already shared` : `${what} is on the internet`, first?.urls[0])
      }
      onClose()
    } catch (e) {
      setError(cleanError(e))
    } finally {
      setSharing(false)
    }
  }
  const busy = sharing || targets.some((t) => pending.includes(t.localPort))
  const domainReady = credential?.kind === 'tunnel' || (credential?.kind === 'account' && Boolean(domain) && !labelProblem)
  const ready = running && !busy && targets.length > 0 && (mode === 'quick' || domainReady)
  const count = targets.length

  return (
    <Modal
      title={all ? `Share ${project.name} on the internet` : `Share ${what} on the internet`}
      subtitle={
        all
          ? `${count === 1 ? 'Its port gets' : `Its ${count} ports get`} public HTTPS addresses, through Cloudflare. They keep working on localhost too.`
          : `What opens at localhost:${localPort} gets a public HTTPS address, through Cloudflare.`
      }
      onClose={onClose}
      footer={
        <>
          <span className="grow muted" style={{ fontSize: 12 }}>
            {busy
              ? mode === 'quick'
                ? 'Starting Cloudflare connectors next to the apps. It takes a few seconds.'
                : 'Setting up the project’s tunnel and its hostnames. It takes a few seconds.'
              : 'Stop sharing any time; stopping the project stops it too.'}
          </span>
          <button className="btn" onClick={onClose}>
            {busy ? 'Close' : 'Cancel'}
          </button>
          <button className="btn primary" disabled={!ready} onClick={() => void share()}>
            {busy ? <Spinner /> : <Globe size={14} />} {busy ? 'Sharing…' : all ? `Share ${count === 1 ? '1 port' : `${count} ports`}` : 'Share'}
          </button>
        </>
      }
    >
      {!running && <Banner kind="warning">Start the project first: only running apps can be shared.</Banner>}
      {running && all && !count && <Banner kind="info">Every port of {project.name} is shared already.</Banner>}

      <div className="share-modes" role="radiogroup" aria-label="Kind of address">
        <button role="radio" aria-checked={mode === 'quick'} className={`share-mode ${mode === 'quick' ? 'selected' : ''}`} onClick={() => setMode('quick')}>
          <Zap size={18} />
          <span>
            <strong>Quick link</strong>
            <span>A random trycloudflare.com address, in seconds, with no account. Temporary: best for demos and trying it on a phone.</span>
          </span>
        </button>
        <button role="radio" aria-checked={mode === 'domain'} className={`share-mode ${mode === 'domain' ? 'selected' : ''}`} onClick={() => setMode('domain')}>
          <Globe size={18} />
          <span>
            <strong>Custom domain</strong>
            <span>Stable addresses on your domain, through one Cloudflare tunnel for the project. Best for APIs, webhooks, and longer demos.</span>
          </span>
        </button>
      </div>

      {mode === 'domain' && (
        <div className="field">
          <label htmlFor="share-credential">Cloudflare</label>
          {credentials === null ? (
            <div className="muted">
              <Spinner /> Loading…
            </div>
          ) : connecting || credentials.length === 0 ? (
            secureStorage ? (
              <ConnectCloudflareForm
                onSaved={(saved) => {
                  updateCredentials((list) => [...list, saved])
                  setCredentialId(saved.id)
                  setConnecting(false)
                }}
                onCancel={credentials.length ? () => setConnecting(false) : undefined}
              />
            ) : (
              <Banner kind="warning">
                This computer can’t keep secrets encrypted, so Cloudflare tokens can’t be saved. Use a quick link, or share from a terminal with “eh share --domain”.
              </Banner>
            )
          ) : (
            <>
              <div className="input-row">
                <select id="share-credential" className="select grow" value={credentialId} onChange={(e) => setCredentialId(e.target.value)}>
                  <CredentialOptions credentials={credentials} />
                </select>
                <button className="btn" onClick={() => setConnecting(true)}>
                  <Plus size={14} /> Connect
                </button>
              </div>
              {credential?.kind === 'account' &&
                (domains.length ? (
                  <div className="share-domain">
                    <div className="field">
                      <label htmlFor="share-domain">Domain</label>
                      <select id="share-domain" className="select" value={domain} onChange={(e) => setDomain(e.target.value)}>
                        {domains.map((d) => (
                          <option key={`${d.accountId}:${d.name}`} value={d.name}>
                            {d.name}
                          </option>
                        ))}
                      </select>
                    </div>
                    {!all ? (
                      <div className="field">
                        <label htmlFor="share-hostname">Address</label>
                        <div className="hostname-input">
                          <span className="scheme">https://</span>
                          <input
                            id="share-hostname"
                            className="input mono"
                            value={label}
                            maxLength={63}
                            spellCheck={false}
                            autoCapitalize="off"
                            onChange={(e) => setHostLabel(e.target.value.toLowerCase())}
                          />
                          <span className="zone">.{domain}</span>
                        </div>
                        {labelProblem && <span className="hint error-text">{labelProblem}</span>}
                      </div>
                    ) : (
                      <ul className="hostname-preview">
                        {targets.map((target) => {
                          const name = defaultLabel(target)
                          return (
                            <li key={target.localPort}>
                              <span className="mono">localhost:{target.localPort}</span>
                              <span className="arrow">→</span>
                              <span className="mono">{name ? `https://${name}.${domain}` : `a hostname on ${domain}`}</span>
                            </li>
                          )
                        })}
                      </ul>
                    )}
                  </div>
                ) : (
                  <Banner kind="warning">
                    This account’s API token can’t share on any domain. In Settings → Cloudflare, check it again after giving it Account · Cloudflare Tunnel · Edit and Zone · DNS · Edit for your domain.
                  </Banner>
                ))}
              {credential?.kind === 'tunnel' && (
                <span className="hint">
                  This tunnel’s public hostnames are set in the Cloudflare dashboard. Route them to{' '}
                  {targets.map((t, i) => (
                    <span key={t.localPort}>
                      {i ? ', ' : ''}
                      <code>{routeHint(t, ports)}</code>
                    </span>
                  ))}
                  ; Elsehost tells you if one is missing.
                </span>
              )}
            </>
          )}
        </div>
      )}

      <label className="toggle share-option">
        <input type="checkbox" checked={keepHost} onChange={(e) => setKeepHost(e.target.checked)} />
        <span>
          Pass the public address to the app
          <span className="hint">
            By default the app sees the localhost address it sees on this computer, so dev servers that check it answer. Turn this on if the app builds links or redirects from the address
            it’s opened at.
          </span>
        </span>
      </label>

      <div className="share-warning">
        <AlertTriangle size={15} />
        <span>
          <strong>Anyone with the link can open {all ? 'these apps' : 'this app'}.</strong> Share only what’s safe to show, and don’t use real secrets or customer data in it.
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

/** Accounts first (recommended), then tunnels. */
function CredentialOptions({ credentials }: { credentials: CloudflareCredential[] }) {
  const accounts = credentials.filter((c) => c.kind === 'account')
  const tunnels = credentials.filter((c) => c.kind === 'tunnel')
  return (
    <>
      {accounts.length > 0 && (
        <optgroup label="Accounts">
          {accounts.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </optgroup>
      )}
      {tunnels.length > 0 && (
        <optgroup label="Tunnels">
          {tunnels.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </optgroup>
      )}
    </>
  )
}

function ExistingShareDialog({ project, share, what, localPort, onClose }: { project: Project; share: RuntimeShare; what: string; localPort: number; onClose: () => void }) {
  const url = share.urls[0]
  const alone = canStopAlone(share)
  return (
    <Modal
      title={`${what} is shared`}
      subtitle={`localhost:${localPort} is on the internet too.`}
      onClose={onClose}
      footer={
        <>
          <span className="grow" />
          <button
            className="btn danger"
            disabled={!alone}
            title={alone ? undefined : 'This hostname is set in the Cloudflare dashboard: remove it there, or stop sharing all'}
            onClick={() => void stopShares(project, [share]).then((ok) => ok && onClose())}
          >
            <Square size={13} /> Stop sharing
          </button>
          {url && (
            <button className="btn primary" onClick={() => openInBrowser(url)}>
              <ExternalLink size={14} /> Open
            </button>
          )}
        </>
      }
    >
      <div className="share-result">
        <div className="share-result-head">
          <ShareStatePill share={share} />
          <span className="muted">{shareKind(share)}</span>
        </div>
        {share.urls.length ? (
          share.urls.map((u) => (
            <div className="share-address" key={u}>
              <Link2 size={15} />
              <code className="selectable">{u}</code>
              <CopyButton text={u} />
            </div>
          ))
        ) : (
          <div className="muted">{share.state === 'starting' ? 'Connecting to Cloudflare… its address appears in a moment.' : 'Its address isn’t known yet.'}</div>
        )}
        {share.detail && <Banner kind={share.state === 'error' ? 'error' : 'warning'}>{share.detail}</Banner>}
        <p className="muted share-note">
          <Shield size={13} /> Anyone with the link can open it.{' '}
          {share.mode === 'quick'
            ? 'Quick links are temporary: the address changes if the share restarts.'
            : 'It’s served by the project’s Cloudflare tunnel, with its other custom-domain shares.'}
        </p>
      </div>
    </Modal>
  )
}

/** The service a dashboard route must point at: http://<service>:<container port>. */
function routeHint(forward: RuntimeForward, ports: SharePort[]): string {
  const port = ports.find((p) => p.localPort === forward.localPort)
  return port ? `http://${port.service}:${port.port}` : `http://${forward.service ?? forward.name}:<container port>`
}

const API_TOKENS_URL = 'https://dash.cloudflare.com/profile/api-tokens'
const TUNNELS_URL = 'https://one.dash.cloudflare.com/'

/** Connects a Cloudflare account (an API token) or a tunnel (its tunnel token). */
function ConnectCloudflareForm({ onSaved, onCancel, initialKind = 'account' }: { onSaved: (credential: CloudflareCredential) => void; onCancel?: () => void; initialKind?: CredentialKind }) {
  const [kind, setKind] = useState<CredentialKind>(initialKind)
  const [name, setName] = useState('')
  const [token, setToken] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const save = async (): Promise<void> => {
    setSaving(true)
    setError(null)
    try {
      const saved = await api.tokens.save({ kind, name, token })
      setToken('')
      toast(
        'success',
        kind === 'account' ? `Connected “${saved.name}”` : `Tunnel “${saved.name}” saved`,
        kind === 'account'
          ? `You can share on ${(saved.domains ?? []).filter((d) => d.tunnels).map((d) => d.name).join(', ')}. Its token is encrypted on this computer.`
          : 'Its token is encrypted on this computer.'
      )
      onSaved(saved)
    } catch (e) {
      setError(cleanError(e))
    } finally {
      setSaving(false)
    }
  }
  return (
    <div className="tunnel-form">
      <div className="segmented" role="radiogroup" aria-label="What to connect">
        <button role="radio" aria-checked={kind === 'account'} className={kind === 'account' ? 'active' : ''} onClick={() => setKind('account')}>
          Cloudflare account <span className="pill violet tiny">Recommended</span>
        </button>
        <button role="radio" aria-checked={kind === 'tunnel'} className={kind === 'tunnel' ? 'active' : ''} onClick={() => setKind('tunnel')}>
          Tunnel token
        </button>
      </div>
      {kind === 'account' ? (
        <ol className="tunnel-steps">
          <li>
            In Cloudflare, open <a onClick={() => openInBrowser(API_TOKENS_URL)}>My Profile → API Tokens</a> and create a custom token.
          </li>
          <li>
            Give it these permissions, for your account and the domains to share on:
            <span className="permission-list">
              <code>Account · Cloudflare Tunnel · Edit</code>
              <code>Zone · DNS · Edit</code>
              <code>Zone · Zone · Read</code>
            </span>
          </li>
          <li>Paste it below. Elsehost checks it with Cloudflare, keeps it encrypted, and creates each project’s tunnel and hostnames for you. It never changes DNS records it didn’t create.</li>
        </ol>
      ) : (
        <ol className="tunnel-steps">
          <li>
            In the <a onClick={() => openInBrowser(TUNNELS_URL)}>Cloudflare dashboard</a>, open Networks → Tunnels, and create a Cloudflared tunnel.
          </li>
          <li>Copy the command it shows to install a connector, and paste it below. Elsehost keeps only the token, encrypted.</li>
          <li>Add the tunnel’s public hostnames there, pointing at the project’s services (such as http://web:3000).</li>
        </ol>
      )}
      <div className="input-row">
        <input
          className="input"
          placeholder={kind === 'account' ? 'Name, such as Work account' : 'Name, such as Staging'}
          value={name}
          maxLength={64}
          onChange={(e) => setName(e.target.value)}
        />
      </div>
      <textarea
        className="input mono token-input"
        placeholder={kind === 'account' ? 'API token' : 'cloudflared service install eyJhIjoi…'}
        value={token}
        rows={kind === 'account' ? 2 : 3}
        spellCheck={false}
        autoComplete="off"
        autoCapitalize="off"
        onChange={(e) => setToken(e.target.value)}
      />
      {error && (
        <Banner kind="error">
          <RichText text={error} />
        </Banner>
      )}
      <div className="input-row" style={{ justifyContent: 'flex-end' }}>
        {onCancel && (
          <button className="btn ghost" onClick={onCancel}>
            Cancel
          </button>
        )}
        <button className="btn" disabled={saving || !name.trim() || !token.trim()} onClick={() => void save()}>
          {saving ? <Spinner /> : <KeyRound size={14} />} {saving && kind === 'account' ? 'Checking with Cloudflare…' : kind === 'account' ? 'Connect account' : 'Save tunnel'}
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
      if (document.hidden) {
        timer = setTimeout(() => void read(), METRICS_INTERVAL_MS)
        return
      }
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

/** The project's Public access tab: every forwarded port, its public address, and each connector's traffic. */
export function SharingTab({ project, forwards, running }: { project: Project; forwards: RuntimeForward[]; running: boolean }) {
  const { shares, pending, error } = useShares(project.id)
  const { entries, history, error: metricsError } = useShareMetrics(project.id, running && shares.length > 0)
  useEffect(() => void api.shares.refresh(project.id).catch(() => undefined), [project.id])
  const sorted = sharePortsOf(forwards, shares)
  const connectors = connectorsOf(shares)
  const [stoppingAll, setStoppingAll] = useState(false)

  if (!running) {
    return (
      <div className="card">
        <EmptyState icon={<Globe size={28} />} title="Give your apps public addresses">
          Start the project, then share any of its ports, or all of them at once, over HTTPS through Cloudflare: for demos, teammates, phones, APIs, and webhooks.
        </EmptyState>
      </div>
    )
  }
  if (!sorted.length) {
    return (
      <div className="card">
        <EmptyState icon={<Globe size={28} />} title="Nothing to share">
          This project doesn’t publish any ports. Add ports to its apps in the project file (elsehost.yaml) to share them.
        </EmptyState>
      </div>
    )
  }

  return (
    <>
      {error && <Banner kind="warning" title="Couldn’t read the shares">{error}</Banner>}
      <div className="section-head">
        <h2>
          <Globe size={15} /> Public addresses
        </h2>
        <span className="muted">
          {shares.length ? `${shares.length} of ${sorted.length} shared.` : 'Nothing is shared yet.'} Anyone with a link can open it.
        </span>
        <span className="grow" />
        {shares.length > 0 && (
          <button
            className="btn sm danger"
            disabled={stoppingAll}
            onClick={() => {
              setStoppingAll(true)
              void stopShares(project, null).finally(() => setStoppingAll(false))
            }}
          >
            {stoppingAll ? <Spinner size={12} /> : <Square size={12} />} Stop sharing all
          </button>
        )}
        <ShareAllButton project={project} forwards={forwards} />
      </div>
      <div className="table-wrap" style={{ marginBottom: 20 }}>
        <table className="share-table">
          <thead>
            <tr>
              <th>App</th>
              <th>This computer</th>
              <th>On the internet</th>
              <th className="narrow">Type</th>
              <th className="narrow">Status</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {sorted.map(({ forward, share }) => (
              <tr key={forward.localPort}>
                <td className="primary-text">{forward.label || share?.label || forwardLabel(forward)}</td>
                <td>
                  <LocalLink forward={{ ...forward, label: `localhost:${forward.localPort}` }} running={running} showPort={false} />
                </td>
                <td>{share ? <ShareLink project={project} share={share} compact /> : <span className="muted">Not shared</span>}</td>
                <td className="narrow muted">{share ? shareKind(share) : '–'}</td>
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

      {connectors.length > 0 && (
        <>
          <div className="section-head">
            <h2>
              <Activity size={15} /> Traffic
            </h2>
            <span className="muted">From each Cloudflare connector, every few seconds while this tab is open.</span>
          </div>
          {metricsError && <Banner kind="warning">{metricsError}</Banner>}
          <div className="grid cols-2">
            {connectors.map((group) => (
              <ConnectorMetricsCard key={group.connector} shares={group.shares} entry={entries.find((e) => e.name === group.connector)} samples={history[group.connector] ?? []} />
            ))}
          </div>
        </>
      )}
    </>
  )
}

/** One connector's traffic: a quick link's, or the project tunnel's for all of its hostnames. */
function ConnectorMetricsCard({ shares, entry, samples }: { shares: RuntimeShare[]; entry?: ShareMetricsEntry; samples: Sample[] }) {
  const metrics = entry?.metrics
  const first = shares[0]!
  const tunnel = first.mode === 'domain'
  const hostnames = shares.flatMap((s) => s.urls.map(hostnameOf))
  const state = shares.find((s) => s.state === 'error') ?? shares.find((s) => s.state === 'starting') ?? first
  return (
    <div className="card share-metrics">
      <div className="card-header">
        <Globe size={15} />
        <h2 className="truncate">{tunnel ? 'Project tunnel' : describeShare(first)}</h2>
        <span className="muted mono truncate" title={hostnames.join(', ')}>
          {tunnel ? `${hostnames.length} hostname${hostnames.length === 1 ? '' : 's'}` : (hostnames[0] ?? '')}
        </span>
        <span className="grow" />
        <ShareStatePill share={state} />
      </div>
      <div className="card-body">
        {tunnel && hostnames.length > 0 && (
          <div className="tunnel-hosts">
            {shares
              .filter((s) => s.urls.length)
              .map((s) => (
                <span key={s.name} className="tag mono" title={s.urls[0]}>
                  {describeShare(s)} · {hostnameOf(s.urls[0]!)}
                </span>
              ))}
          </div>
        )}
        {!metrics ? (
          <div className="muted">
            {state.state === 'starting'
              ? 'Traffic shows here once the share is live.'
              : state.state === 'app-stopped'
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

/** Settings: the Cloudflare accounts and tunnels used for custom domains. */
export function CloudflareCard() {
  const sharing = useStore((s) => s.sharing)
  const [credentials, updateCredentials] = useCredentials()
  const [adding, setAdding] = useState(false)
  const [checking, setChecking] = useState<string | null>(null)
  useEffect(() => {
    void loadSharingSupport()
  }, [])
  if (sharing && !sharing.runtime) return null
  const accounts = credentials?.filter((c) => c.kind === 'account') ?? []
  const tunnels = credentials?.filter((c) => c.kind === 'tunnel') ?? []
  const remove = async (credential: CloudflareCredential): Promise<void> => {
    const message =
      credential.kind === 'account'
        ? `Disconnect “${credential.name}”?\n\nIts API token is deleted from this computer. Shares made with it keep running; stopping them one by one will need the account again. The token stays valid in Cloudflare until you delete it there.`
        : `Remove the tunnel “${credential.name}”?\n\nIts token is deleted from this computer. Shares using it keep running until they stop. The tunnel itself stays in your Cloudflare account.`
    if (!window.confirm(message)) return
    await attempt('Couldn’t remove it', async () => {
      await api.tokens.remove(credential.id)
      updateCredentials((list) => list.filter((c) => c.id !== credential.id))
    })
  }
  const check = async (credential: CloudflareCredential): Promise<void> => {
    setChecking(credential.id)
    await attempt('Couldn’t check the account', async () => {
      const updated = await api.tokens.refresh(credential.id)
      updateCredentials((list) => list.map((c) => (c.id === updated.id ? updated : c)))
      toast('info', `Checked “${updated.name}”`, `${(updated.domains ?? []).filter((d) => d.tunnels).length} domains can be shared on.`)
    })
    setChecking(null)
  }
  return (
    <div className="card" style={{ marginBottom: 20 }}>
      <div className="card-header">
        <Globe size={15} />
        <h2>Cloudflare</h2>
        <span className="grow" />
        {sharing?.secureStorage && !adding && (
          <button className="btn sm" onClick={() => setAdding(true)}>
            <Plus size={13} /> Connect
          </button>
        )}
      </div>
      <div className="setting-row">
        <div className="grow">
          <div className="title">Custom domains</div>
          <div className="desc">
            Quick links need nothing here. To share on your own domain, connect a Cloudflare account: each project gets one tunnel, with a hostname per port, created and removed for
            you. Tokens are encrypted by your operating system and never shown again.
          </div>
        </div>
      </div>
      {sharing && !sharing.secureStorage && (
        <div className="card-body">
          <Banner kind="warning">This computer can’t keep secrets encrypted, so Cloudflare tokens can’t be saved here.</Banner>
        </div>
      )}
      {adding && (
        <div className="card-body">
          <ConnectCloudflareForm
            onSaved={(saved) => {
              updateCredentials((list) => [...list, saved])
              setAdding(false)
            }}
            onCancel={() => setAdding(false)}
          />
        </div>
      )}
      {accounts.length > 0 && <div className="setting-group">Accounts</div>}
      {accounts.map((credential) => {
        const usable = (credential.domains ?? []).filter((d) => d.tunnels)
        const blocked = (credential.domains ?? []).filter((d) => !d.tunnels)
        return (
          <div className="setting-row" key={credential.id}>
            <KeyRound size={15} className="muted" />
            <div className="grow">
              <div className="title">{credential.name}</div>
              <div className="desc">
                {usable.length ? usable.map((d) => d.name).join(', ') : 'No domain can be shared on.'}
                {blocked.length > 0 && <span className="warning-text"> · {blocked.length} more without tunnel access</span>}
              </div>
            </div>
            <span className="muted">Added {new Date(credential.addedAt).toLocaleDateString()}</span>
            <button className="icon-btn" title="Check its domains again" aria-label={`Check ${credential.name} again`} disabled={checking === credential.id} onClick={() => void check(credential)}>
              {checking === credential.id ? <Spinner size={13} /> : <RefreshCw size={14} />}
            </button>
            <button className="icon-btn danger" title="Disconnect" aria-label={`Disconnect ${credential.name}`} onClick={() => void remove(credential)}>
              <Trash2 size={14} />
            </button>
          </div>
        )
      })}
      {tunnels.length > 0 && <div className="setting-group">Tunnels</div>}
      {tunnels.map((credential) => (
        <div className="setting-row" key={credential.id}>
          <KeyRound size={15} className="muted" />
          <div className="grow">
            <div className="title">{credential.name}</div>
            <div className="desc mono selectable">Tunnel {credential.tunnelId}</div>
          </div>
          <span className="muted">Added {new Date(credential.addedAt).toLocaleDateString()}</span>
          <button className="icon-btn danger" title="Remove" aria-label={`Remove ${credential.name}`} onClick={() => void remove(credential)}>
            <Trash2 size={14} />
          </button>
        </div>
      ))}
    </div>
  )
}
