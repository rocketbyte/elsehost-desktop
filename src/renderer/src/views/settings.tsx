import { useEffect, useState } from 'react'
import { Check, Copy, Monitor, Moon, Sun, Terminal } from 'lucide-react'
import type { CliStatus, Notices, RuntimeInfo, ThemePreference } from '@shared/types'
import { api, attempt, toast, useStore } from '../lib/store'
import { Banner, Modal, Spinner } from '../components/ui'
import { CloudflareCard } from './sharing'

const THEMES: { id: ThemePreference; label: string; icon: React.ReactNode }[] = [
  { id: 'system', label: 'System', icon: <Monitor size={14} /> },
  { id: 'light', label: 'Light', icon: <Sun size={14} /> },
  { id: 'dark', label: 'Dark', icon: <Moon size={14} /> }
]

const INTERVALS = [5, 10, 30, 60, 300]

function describeSource(runtime: RuntimeInfo): string {
  if (runtime.source === 'custom') return 'Custom path.'
  if (runtime.source === 'bundled') return 'Included with Elsehost.'
  if (runtime.bundledVersion && runtime.version !== runtime.bundledVersion) {
    return `Your terminal’s offload, which is newer than the one included with Elsehost (v${runtime.bundledVersion}).`
  }
  return 'Your terminal’s offload, the same version as the one included with Elsehost, so the app and the terminal share one background service.'
}

export function SettingsView() {
  const settings = useStore((s) => s.app.settings)
  const [runtime, setRuntime] = useState<RuntimeInfo | null>(null)
  const [version, setVersion] = useState('')
  const [runtimePath, setRuntimePath] = useState(settings.runtimePath ?? '')
  const [showNotices, setShowNotices] = useState(false)

  const loadRuntime = (): void => void api.getRuntimeInfo().then(setRuntime)
  useEffect(() => {
    loadRuntime()
    void api.getAppVersion().then(setVersion)
  }, [])

  const update = (patch: Parameters<typeof api.settings.update>[0]): void => void attempt('Couldn’t save the setting', () => api.settings.update(patch))

  return (
    <div className="page" style={{ maxWidth: 880 }}>
      <div className="page-header">
        <div className="grow">
          <h1>Settings</h1>
          <p>Preferences are saved on this computer.</p>
        </div>
      </div>

      <div className="card" style={{ marginBottom: 20 }}>
        <div className="card-header">
          <h2>General</h2>
        </div>
        <div className="setting-row">
          <div className="grow">
            <div className="title">Appearance</div>
            <div className="desc">Follow your system, or always use light or dark.</div>
          </div>
          <div className="segmented" role="radiogroup">
            {THEMES.map((theme) => (
              <button key={theme.id} role="radio" aria-checked={settings.theme === theme.id} className={settings.theme === theme.id ? 'active' : ''} onClick={() => update({ theme: theme.id })}>
                {theme.icon} {theme.label}
              </button>
            ))}
          </div>
        </div>
        <div className="setting-row">
          <div className="grow">
            <div className="title">Refresh hosts every</div>
            <div className="desc">How often specs, containers, and health are updated while Elsehost is open. Paused when the window is hidden.</div>
          </div>
          <select className="select" style={{ width: 140 }} value={settings.pollIntervalSeconds} onChange={(e) => update({ pollIntervalSeconds: Number(e.target.value) })}>
            {INTERVALS.map((seconds) => (
              <option key={seconds} value={seconds}>
                {seconds < 60 ? `${seconds} seconds` : `${seconds / 60} minute${seconds > 60 ? 's' : ''}`}
              </option>
            ))}
          </select>
        </div>
      </div>

      <CommandLineCard onChanged={loadRuntime} />

      <CloudflareCard />

      <div className="card" style={{ marginBottom: 20 }}>
        <div className="card-header">
          <h2>Runtime</h2>
          <span className="grow" />
          {runtime?.version && <span className="pill green">v{runtime.version}</span>}
          {runtime?.error && <span className="pill red">Not found</span>}
        </div>
        <div className="setting-row">
          <div className="grow">
            <div className="title">Elsehost runtime</div>
            {runtime?.source && <div className="desc">{describeSource(runtime)}</div>}
            <div className="desc mono selectable">{runtime?.path ?? runtime?.error ?? 'Looking…'}</div>
          </div>
        </div>
        <div className="setting-row">
          <div className="grow">
            <div className="title">Custom runtime path</div>
            <div className="desc">For development. Leave empty to use the newest runtime: the one included with Elsehost, or your terminal’s if it’s newer.</div>
            <div className="input-row" style={{ marginTop: 10 }}>
              <input className="input mono" value={runtimePath} placeholder="/path/to/offload" onChange={(e) => setRuntimePath(e.target.value)} />
              <button
                className="btn"
                onClick={() =>
                  void attempt('Couldn’t save the path', async () => {
                    await api.settings.update({ runtimePath: runtimePath.trim() })
                    loadRuntime()
                    toast('success', 'Runtime path saved')
                  })
                }
              >
                Save
              </button>
            </div>
          </div>
        </div>
      </div>

      <div className="card">
        <div className="card-header">
          <h2>About</h2>
        </div>
        <div className="card-body">
          <dl className="specs selectable">
            <dt>Elsehost</dt>
            <dd>v{version}</dd>
            <dt>Runtime</dt>
            <dd>{runtime?.version ?? '–'}</dd>
            <dt>Updates</dt>
            <dd>Installed automatically when you quit.</dd>
          </dl>
          <div className="about-footer">
            <span className="muted">© {new Date().getFullYear()} RocketByte</span>
            <button className="btn sm ghost" onClick={() => setShowNotices(true)}>
              Open-source licenses
            </button>
          </div>
        </div>
      </div>
      {showNotices && <NoticesDialog onClose={() => setShowNotices(false)} />}
    </div>
  )
}

// ---------------------------------------------------------------------------

function CommandLineCard({ onChanged }: { onChanged: () => void }) {
  const [status, setStatus] = useState<CliStatus | null>(null)
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    void api.cli.status().then(setStatus)
  }, [])

  const install = (): void => {
    setBusy(true)
    void attempt('Couldn’t install the offload command', async () => {
      setStatus(await api.cli.install())
      onChanged()
      toast('success', 'offload is ready', 'Open a new terminal to use it.')
    }).finally(() => setBusy(false))
  }
  const addToPath = (): void => {
    void attempt('Couldn’t change your PATH', async () => {
      const file = await api.cli.addToPath()
      setStatus(await api.cli.status())
      toast('success', 'Added to your PATH', `In ${file}. Open a new terminal to use offload.`)
    })
  }

  const command = status?.command
  const bundled = status?.bundledVersion ? `v${status.bundledVersion}` : 'Elsehost’s version'
  const pill = !status ? null : status.state === 'installed' || status.state === 'newer' ? (
    <span className="pill green">
      <Check size={12} /> Ready
    </span>
  ) : status.state === 'unavailable' ? (
    <span className="pill">Development build</span>
  ) : (
    <span className="pill amber">Needs attention</span>
  )

  let message: React.ReactNode = null
  let action: React.ReactNode = null
  switch (status?.state) {
    case 'installed':
      message = <>Run <code>offload</code> in a terminal to start, stop, and inspect projects. Changes show up here right away.</>
      break
    case 'newer':
      message = <>Your terminal has a newer offload (v{command?.version}), so Elsehost uses it too.</>
      break
    case 'missing':
    case 'outdated':
    case 'broken':
      message = status.state === 'missing' ? 'offload isn’t installed for your terminal yet.' : `The terminal’s offload ${status.state === 'broken' ? 'doesn’t run' : `is older (v${command?.version})`}.`
      action = (
        <button className="btn primary" disabled={busy} onClick={install}>
          {busy ? <Spinner /> : <Terminal size={14} />} Install {bundled}
        </button>
      )
      break
    case 'unmanaged':
    case 'other-channel':
      message =
        status.state === 'other-channel' ? (
          <>
            The terminal’s offload (v{command?.version}) is a {command?.version?.endsWith('-dev') ? 'development build' : 'release'}, and Elsehost’s ({bundled}) isn’t. They
            use separate background services, so projects you start in the terminal don’t appear here.
          </>
        ) : (
          <>The terminal’s offload (v{command?.version}) is older than Elsehost’s and was copied there by hand. A runtime only works with its own version of the background service.</>
        )
      action = (
        <button className="btn" disabled={busy} onClick={install}>
          {busy ? <Spinner /> : <Terminal size={14} />} Use {bundled} in the terminal
        </button>
      )
      break
    case 'unavailable':
      message = 'Installed builds of Elsehost put offload on your PATH. In development, use the runtime you build.'
      break
  }

  return (
    <div className="card" style={{ marginBottom: 20 }}>
      <div className="card-header">
        <h2>Command line</h2>
        <span className="grow" />
        {pill}
      </div>
      <div className="setting-row">
        <div className="grow">
          <div className="title">
            <code>offload</code> command
          </div>
          <div className="desc">{status ? message : 'Checking…'}</div>
          {command && (
            <div className="desc mono selectable" title={command.target}>
              {command.path}
              {command.target ? ` → ${command.target}` : ''}
            </div>
          )}
        </div>
        {action}
      </div>
      {status && !status.onPath && command && (status.state === 'installed' || status.state === 'newer') && (
        <div className="setting-row">
          <div className="grow">
            <div className="title">Add to your PATH</div>
            <div className="desc">
              New terminals don’t look in <code>{status.binDir}</code> yet.
              {status.pathHint && <CopyLine text={status.pathHint} />}
            </div>
          </div>
          <button className="btn" onClick={addToPath}>
            Add for me
          </button>
        </div>
      )}
    </div>
  )
}

function CopyLine({ text }: { text: string }) {
  const [copied, setCopied] = useState(false)
  return (
    <span className="copy-line">
      <code className="selectable">{text}</code>
      <button
        className="icon-btn"
        title="Copy"
        aria-label="Copy"
        onClick={() =>
          void navigator.clipboard.writeText(text).then(() => {
            setCopied(true)
            setTimeout(() => setCopied(false), 1500)
          })
        }
      >
        {copied ? <Check size={14} /> : <Copy size={14} />}
      </button>
    </span>
  )
}

// ---------------------------------------------------------------------------

type NoticeTab = 'app' | 'runtime'

function NoticesDialog({ onClose }: { onClose: () => void }) {
  const [notices, setNotices] = useState<Notices | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [tab, setTab] = useState<NoticeTab>('app')
  useEffect(() => {
    api.getNotices().then(setNotices, (e: unknown) => setError(String(e)))
  }, [])
  return (
    <Modal
      wide
      title="Open-source licenses"
      subtitle="Elsehost is built with open-source software. These are its authors’ copyright and license notices."
      onClose={onClose}
      footer={
        <>
          <button className="btn ghost" onClick={() => void attempt('Couldn’t open the licenses', () => api.openChromiumLicenses())}>
            Electron and Chromium licenses
          </button>
          <span className="grow" />
          <button className="btn primary" onClick={onClose}>
            Done
          </button>
        </>
      }
    >
      <div className="segmented" role="tablist" style={{ marginBottom: 12 }}>
        <button role="tab" aria-selected={tab === 'app'} className={tab === 'app' ? 'active' : ''} onClick={() => setTab('app')}>
          App
        </button>
        <button role="tab" aria-selected={tab === 'runtime'} className={tab === 'runtime' ? 'active' : ''} onClick={() => setTab('runtime')}>
          Runtime
        </button>
      </div>
      {error ? <Banner kind="error">{error}</Banner> : notices ? <pre className="notices selectable">{notices[tab]}</pre> : <Spinner />}
    </Modal>
  )
}
