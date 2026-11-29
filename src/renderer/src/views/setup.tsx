// The "How it runs" card: what the runtime detected in a project, why, and
// controls to adjust it. Changes are saved to offload.config.yml, which the
// runtime reads on every start, so the same setup works from the CLI too.

import { useEffect, useMemo, useState } from 'react'
import {
  ChevronRight,
  CircleCheck,
  CircleMinus,
  Database,
  FileCode2,
  FileOutput,
  Info,
  Layers,
  Save,
  Sparkles,
  TriangleAlert,
  Undo2
} from 'lucide-react'
import type { RuntimeDetectedApp, RuntimeDetection, RuntimePlan, RuntimeStep } from '@shared/types'
import {
  SERVICE_PORTS,
  SERVICE_TITLES,
  WORKSPACE_TITLES,
  describeStack,
  disabledApps,
  disabledServices,
  hasEdits,
  mergeConfig,
  noEdits,
  type AppEdit,
  type ServiceEdit,
  type SetupEdits
} from '@shared/setup'
import { api, cleanError, toast } from '../lib/store'
import { Banner, Spinner } from '../components/ui'

interface SetupCardProps {
  /** The project folder. */
  path: string
  plan: RuntimePlan
  /** Whether the project is running (changes apply on the next start). */
  running?: boolean
  /** Called after the configuration changed, to preview again. */
  onChanged: () => void
}

/** Shows how a project runs and lets the user adjust detected projects. */
export function SetupCard({ path, plan, running, onChanged }: SetupCardProps) {
  if (plan.detection && plan.strategy === 'detect') {
    return <DetectedSetup path={path} detection={plan.detection} running={running} onChanged={onChanged} />
  }
  if (!plan.strategy) return null
  return (
    <div className="card setup">
      <div className="card-header">
        <FileCode2 size={15} />
        <h2>How it runs</h2>
        <span className="tag">{plan.strategy === 'compose' ? `Docker Compose · ${plan.composeFile}` : 'Custom offload.yml'}</span>
      </div>
      <div className="card-body text-2">
        {plan.strategy === 'compose'
          ? `Elsehost runs ${plan.composeFile} as it is. Every service it publishes opens on this computer.`
          : 'Elsehost uses the offload.yml in this folder as you wrote it.'}
      </div>
    </div>
  )
}

function DetectedSetup({ path, detection, running, onChanged }: { path: string; detection: RuntimeDetection; running?: boolean; onChanged: () => void }) {
  const [edits, setEdits] = useState<SetupEdits>(noEdits)
  const [saving, setSaving] = useState(false)
  const [confirmEject, setConfirmEject] = useState(false)
  const [error, setError] = useState<string | null>(null)

  // A new detection result replaces any unsaved edits.
  useEffect(() => setEdits(noEdits()), [detection])

  const editApp = (name: string, patch: AppEdit): void =>
    setEdits((current) => ({ ...current, apps: { ...current.apps, [name]: { ...current.apps[name], ...patch } } }))
  const editService = (name: string, patch: ServiceEdit): void =>
    setEdits((current) => ({ ...current, services: { ...current.services, [name]: { ...current.services[name], ...patch } } }))

  const dirty = hasEdits(edits)
  const offApps = useMemo(() => disabledApps(detection), [detection])
  const offServices = useMemo(() => disabledServices(detection), [detection])
  const warnings = detection.steps.filter((step) => step.level === 'warn')

  const save = async (): Promise<void> => {
    setSaving(true)
    setError(null)
    try {
      await api.projects.saveConfig(path, mergeConfig(detection, edits))
      toast('success', 'Saved to offload.config.yml', running ? 'Restart the project to apply the changes.' : 'Commit it so your team runs the project the same way.')
      onChanged()
    } catch (e) {
      setError(cleanError(e))
    } finally {
      setSaving(false)
    }
  }

  const eject = async (): Promise<void> => {
    setSaving(true)
    setError(null)
    try {
      await api.projects.eject(path)
      toast('success', 'Created compose.yaml', 'It’s yours to edit. Elsehost uses it from now on.')
      setConfirmEject(false)
      onChanged()
    } catch (e) {
      setError(cleanError(e))
    } finally {
      setSaving(false)
    }
  }

  const workspace = detection.workspace
  const title = workspace ? `${WORKSPACE_TITLES[workspace.tool] ?? workspace.tool} · ${workspace.packageManager}` : 'Detected automatically'

  return (
    <div className="card setup">
      <div className="card-header">
        <Sparkles size={15} />
        <h2>How it runs</h2>
        <span className="tag accent">{title}</span>
        {detection.configFile && <span className="tag">offload.config.yml</span>}
      </div>
      <div className="card-body" style={{ paddingBottom: 6 }}>
        <p className="text-2" style={{ margin: '0 0 12px' }}>
          No Compose file, so Elsehost runs each app in its own container on the host, with dependencies installed there. Adjust anything below.
        </p>
        {warnings.length > 0 && (
          <Banner kind="warning" title={warnings.length === 1 ? 'Check one setting' : `Check ${warnings.length} settings`}>
            {warnings.map((step) => (
              <div key={step.message}>{step.message}</div>
            ))}
          </Banner>
        )}
        {detection.notes.map((note) => (
          <Banner key={note} kind="info">
            {note}
          </Banner>
        ))}
        {error && <Banner kind="error">{error}</Banner>}
      </div>

      <div className="setup-section">
        <Layers size={13} /> Apps
      </div>
      {detection.apps.map((app) => (
        <AppRow key={app.name} app={app} published={detection.ports[app.name]} edit={edits.apps[app.name]} onEdit={(patch) => editApp(app.name, patch)} />
      ))}
      {offApps.map((name) => (
        <div key={name} className={`setup-row ${edits.apps[name]?.enabled ? '' : 'off'}`}>
          <Switch checked={edits.apps[name]?.enabled ?? false} onChange={(enabled) => editApp(name, { enabled })} label={`Run ${name}`} />
          <div className="setup-main">
            <div className="setup-title">{name}</div>
            <div className="muted">Turned off{edits.apps[name]?.enabled ? '; turns back on when you save' : ''}</div>
          </div>
        </div>
      ))}

      {(detection.services.length > 0 || offServices.length > 0) && (
        <div className="setup-section">
          <Database size={13} /> Services
        </div>
      )}
      {detection.services.map((service) => {
        const edit = edits.services[service.name]
        const enabled = edit?.enabled ?? true
        const localPort = edit?.localPort === null ? undefined : (edit?.localPort ?? service.localPort)
        const defaultPort = SERVICE_PORTS[service.kind] ?? 0
        return (
          <div key={service.name} className={`setup-row ${enabled ? '' : 'off'}`}>
            <Switch checked={enabled} onChange={(value) => editService(service.name, { enabled: value })} label={`Run ${service.name}`} />
            <div className="setup-main">
              <div className="setup-title">
                {service.name} <span className="tag">{SERVICE_TITLES[service.kind] ?? service.kind}</span>
              </div>
              <div className="muted">
                {service.reason}. Apps get {service.envVars.join(', ') || 'its address'}.
              </div>
            </div>
            <label className="toggle setup-expose" title="Reach it from database tools on this computer">
              <input
                type="checkbox"
                checked={localPort !== undefined}
                disabled={!enabled}
                onChange={(e) => editService(service.name, { localPort: e.target.checked ? defaultPort + 10000 : null })}
              />
              On this computer
              {localPort !== undefined && (
                <PortInput value={localPort} onChange={(value) => editService(service.name, { localPort: value })} label={`${service.name} local port`} />
              )}
            </label>
          </div>
        )
      })}
      {offServices.map((name) => (
        <div key={name} className={`setup-row ${edits.services[name]?.enabled ? '' : 'off'}`}>
          <Switch checked={edits.services[name]?.enabled ?? false} onChange={(enabled) => editService(name, { enabled })} label={`Run ${name}`} />
          <div className="setup-main">
            <div className="setup-title">{name}</div>
            <div className="muted">Turned off</div>
          </div>
        </div>
      ))}

      <Steps steps={detection.steps} />

      <div className="setup-footer">
        {confirmEject ? (
          <>
            <span className="grow text-2">
              Write <span className="mono">compose.yaml</span> and <span className="mono">docker/dev-entrypoint.sh</span>? Elsehost stops detecting and uses them as they are.
            </span>
            <button className="btn" disabled={saving} onClick={() => setConfirmEject(false)}>
              Cancel
            </button>
            <button className="btn primary" disabled={saving} onClick={() => void eject()}>
              {saving ? <Spinner /> : <FileOutput size={14} />} Create compose.yaml
            </button>
          </>
        ) : (
          <>
            <button className="btn ghost" disabled={saving || dirty} onClick={() => setConfirmEject(true)} title="Turn this setup into a Compose file you own">
              <FileOutput size={14} /> Eject to compose.yaml
            </button>
            <span className="grow" />
            {dirty && (
              <button className="btn" disabled={saving} onClick={() => setEdits(noEdits())}>
                <Undo2 size={14} /> Discard
              </button>
            )}
            <button className="btn primary" disabled={!dirty || saving} onClick={() => void save()}>
              {saving ? <Spinner /> : <Save size={14} />} Save to offload.config.yml
            </button>
          </>
        )}
      </div>
    </div>
  )
}

function AppRow({ app, published, edit, onEdit }: { app: RuntimeDetectedApp; published?: number; edit?: AppEdit; onEdit: (patch: AppEdit) => void }) {
  const enabled = edit?.enabled ?? true
  const command = edit?.command ?? app.command
  const port = edit?.port ?? app.port ?? 0
  const localPort = edit?.localPort ?? published ?? port
  const [showWhy, setShowWhy] = useState(false)
  return (
    <div className={`setup-row ${enabled ? '' : 'off'}`}>
      <Switch checked={enabled} onChange={(value) => onEdit({ enabled: value })} label={`Run ${app.name}`} />
      <div className="setup-main">
        <div className="setup-title">
          {app.name}
          <span className="tag">{describeStack(app)}</span>
          {app.path !== '.' && <span className="muted mono" style={{ fontSize: 11.5 }}>{app.path}</span>}
          {app.confidence === 'low' && (
            <span className="tag warn" title="Some settings are guesses">
              <TriangleAlert size={11} /> Check
            </span>
          )}
          <button className="link-btn" onClick={() => setShowWhy((v) => !v)} aria-expanded={showWhy}>
            {showWhy ? 'Hide details' : 'Why?'}
          </button>
        </div>
        <input
          className="input mono setup-command"
          value={command}
          disabled={!enabled || app.language === 'docker'}
          spellCheck={false}
          aria-label={`${app.name} command`}
          onChange={(e) => onEdit({ command: e.target.value })}
          title={app.language === 'docker' ? 'Runs the image its Dockerfile builds' : 'The command that starts the app'}
        />
        {showWhy && (
          <ul className="setup-why">
            {app.reasons.map((reason) => (
              <li key={reason}>{reason}</li>
            ))}
            {app.image && <li>Image {app.image}</li>}
            {app.install && <li>Installs with “{app.install}” (only when dependency files change)</li>}
            {app.uses?.length ? <li>Uses {app.uses.join(', ')}</li> : null}
          </ul>
        )}
      </div>
      {app.port !== undefined && app.port !== 0 ? (
        <div className="setup-ports">
          <label>
            <span>Listens on</span>
            <PortInput value={port} disabled={!enabled} onChange={(value) => onEdit({ port: value })} label={`${app.name} port`} />
          </label>
          <label>
            <span>Opens at localhost:</span>
            <PortInput value={localPort} disabled={!enabled} onChange={(value) => onEdit({ localPort: value })} label={`${app.name} local port`} />
          </label>
        </div>
      ) : (
        <div className="setup-ports muted">No port</div>
      )}
    </div>
  )
}

function PortInput({ value, onChange, disabled, label }: { value: number; onChange: (value: number) => void; disabled?: boolean; label: string }) {
  return (
    <input
      className="input mono port-input"
      type="number"
      min={1}
      max={65535}
      value={value || ''}
      disabled={disabled}
      aria-label={label}
      onClick={(e) => e.stopPropagation()}
      onChange={(e) => {
        const next = Number.parseInt(e.target.value, 10)
        if (Number.isInteger(next) && next >= 1 && next <= 65535) onChange(next)
      }}
    />
  )
}

function Switch({ checked, onChange, label }: { checked: boolean; onChange: (checked: boolean) => void; label: string }) {
  return (
    <button type="button" role="switch" aria-checked={checked} aria-label={label} className={`switch ${checked ? 'on' : ''}`} onClick={() => onChange(!checked)}>
      <span />
    </button>
  )
}

const STEP_ICONS = {
  found: <CircleCheck size={13} className="step-found" />,
  warn: <TriangleAlert size={13} className="step-warn" />,
  skip: <CircleMinus size={13} className="step-skip" />,
  info: <Info size={13} className="step-info" />
}

function Steps({ steps }: { steps: RuntimeStep[] }) {
  const [open, setOpen] = useState(false)
  if (steps.length === 0) return null
  return (
    <div className="setup-steps">
      <button className="link-btn" onClick={() => setOpen((v) => !v)} aria-expanded={open}>
        <ChevronRight size={13} className={open ? 'rotated' : ''} /> How Elsehost decided ({steps.length} steps)
      </button>
      {open && (
        <ol>
          {steps.map((step, index) => (
            <li key={index}>
              {STEP_ICONS[step.level]}
              <span>{step.message}</span>
            </li>
          ))}
        </ol>
      )}
    </div>
  )
}
