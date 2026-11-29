import { useEffect, useState } from 'react'
import { Monitor, Moon, Sun } from 'lucide-react'
import type { RuntimeInfo, ThemePreference } from '@shared/types'
import { api, attempt, toast, useStore } from '../lib/store'

const THEMES: { id: ThemePreference; label: string; icon: React.ReactNode }[] = [
  { id: 'system', label: 'System', icon: <Monitor size={14} /> },
  { id: 'light', label: 'Light', icon: <Sun size={14} /> },
  { id: 'dark', label: 'Dark', icon: <Moon size={14} /> }
]

const INTERVALS = [5, 10, 30, 60, 300]

export function SettingsView() {
  const settings = useStore((s) => s.app.settings)
  const [runtime, setRuntime] = useState<RuntimeInfo | null>(null)
  const [version, setVersion] = useState('')
  const [runtimePath, setRuntimePath] = useState(settings.runtimePath ?? '')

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
            <div className="desc mono selectable">{runtime?.path ?? runtime?.error ?? 'Looking…'}</div>
          </div>
        </div>
        <div className="setting-row">
          <div className="grow">
            <div className="title">Custom runtime path</div>
            <div className="desc">For development. Leave empty to use the runtime bundled with the app.</div>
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
          <p className="muted" style={{ marginBottom: 0 }}>
            © {new Date().getFullYear()} RocketByte. Elsehost includes open-source software; see the runtime’s legal notices with “offload legal”.
          </p>
        </div>
      </div>
    </div>
  )
}
