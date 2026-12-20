import { useEffect, useState } from 'react'
import { ArrowRight, Check, FolderOpen, KeyRound, Laptop, Play, RotateCw, Server } from 'lucide-react'
import type { PortCheck, RuntimePlan, RuntimeReport, SshConfigHost } from '@shared/types'
import { describeHolder, portLabel, validatePortChoices } from '@shared/ports'
import { startProject } from '../lib/start'
import { LOCAL_TARGET, canBeLocalHost, isLocalHost, isValidSshTarget } from '@shared/logic'
import { api, cleanError, navigate, openDialog, toast, useStore } from '../lib/store'
import { Banner, CheckList, Modal, Spinner } from '../components/ui'
import { SetupCard } from './setup'
import { ShareDialog } from './sharing'
import { canStart, projectFileName } from '@shared/manifest'

export function Dialogs() {
  const dialog = useStore((s) => s.dialog)
  if (!dialog) return null
  const close = (): void => openDialog(null)
  if (dialog.kind === 'add-host') return <AddHostDialog onClose={close} />
  if (dialog.kind === 'share') return <ShareDialog key={`${dialog.projectId}:${dialog.localPort ?? 'all'}`} projectId={dialog.projectId} localPort={dialog.localPort} onClose={close} />
  if (dialog.kind === 'taken-ports') return <TakenPortsDialog key={dialog.projectId} projectId={dialog.projectId} check={dialog.check} onClose={close} />
  return <AddProjectDialog onClose={close} initialHostId={dialog.hostId} />
}

// ---------------------------------------------------------------------------

/**
 * Some of a project's ports are taken, here or on its host. It offers free
 * ones, which open on this computer only (the project file isn't changed), and
 * starts the project with them.
 */
function TakenPortsDialog({ projectId, check, onClose }: { projectId: string; check: PortCheck; onClose: () => void }) {
  const project = useStore((s) => s.app.projects.find((p) => p.id === projectId))
  const host = useStore((s) => (project ? s.app.hosts.find((h) => h.id === project.hostId) : undefined))
  const forwards = useStore((s) => s.projects[projectId]?.plan?.forwards)
  const [values, setValues] = useState<Record<number, string>>(() =>
    Object.fromEntries(check.conflicts.map((conflict) => [conflict.port, conflict.suggested ? String(conflict.suggested) : '']))
  )
  const [touched, setTouched] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const conflicts = check.conflicts
  const takenPorts = new Set(conflicts.map((conflict) => conflict.port))
  const reserved = (forwards ?? []).map((forward) => forward.localPort).filter((port) => !takenPorts.has(port))
  const errors = validatePortChoices(conflicts, values, reserved)
  const valid = Object.keys(errors).length === 0
  const hostName = host?.name ?? 'the host'
  if (!project) return null

  const submit = async (): Promise<void> => {
    setTouched(true)
    if (!valid || busy) return
    setBusy(true)
    setError(null)
    try {
      await api.projects.movePorts(
        project.id,
        conflicts.map((conflict) => ({ port: conflict.declared, to: Number(values[conflict.port]) }))
      )
    } catch (e) {
      setError(cleanError(e))
      setBusy(false)
      return
    }
    onClose()
    // Checked again: another program may have taken a port meanwhile.
    void startProject(project)
  }

  const count = conflicts.length
  return (
    <Modal
      wide
      title={count === 1 ? 'A port is taken' : `${count} ports are taken`}
      subtitle={`${project.name} can’t open ${count === 1 ? 'this port' : 'these ports'}. Start it on free ones instead, on this computer only: the project file isn’t changed.`}
      onClose={onClose}
      footer={
        <>
          <span className="grow muted taken-note">Settings in your app that use the old {count === 1 ? 'port' : 'ports'}, such as an API address, need the new {count === 1 ? 'one' : 'ones'} too.</span>
          <button className="btn" onClick={onClose} disabled={busy}>
            Cancel
          </button>
          <button className="btn primary" onClick={() => void submit()} disabled={busy || (touched && !valid)}>
            {busy ? <Spinner /> : <Play size={14} />} {count === 1 ? 'Use this port and start' : 'Use these ports and start'}
          </button>
        </>
      }
    >
      {!check.serverChecked && check.serverError && (
        <Banner kind="warning">Couldn’t reach {hostName}, so only this computer’s ports were checked.</Banner>
      )}
      {error && <Banner kind="error" title="Couldn’t use those ports">{error}</Banner>}
      <form
        className="taken-ports"
        onSubmit={(event) => {
          event.preventDefault()
          void submit()
        }}
      >
        {conflicts.map((conflict) => {
          const fieldError = touched || values[conflict.port] !== (conflict.suggested ? String(conflict.suggested) : '') ? errors[conflict.port] : undefined
          const inputId = `taken-port-${conflict.port}`
          return (
            <div key={conflict.port} className="taken-port">
              <div className="taken-app">
                <label htmlFor={inputId} className="taken-name">
                  {portLabel(conflict)}
                </label>
                <span className="taken-why">{describeHolder(conflict, hostName)}</span>
              </div>
              <span className="port taken-old" title={`localhost:${conflict.port} is taken`}>
                :{conflict.port}
              </span>
              <ArrowRight size={14} className="taken-arrow" aria-hidden />
              <div className="taken-new">
                <input
                  id={inputId}
                  className={`input mono ${fieldError ? 'invalid' : ''}`}
                  inputMode="numeric"
                  autoComplete="off"
                  maxLength={5}
                  value={values[conflict.port] ?? ''}
                  aria-invalid={Boolean(fieldError)}
                  aria-describedby={fieldError ? `${inputId}-error` : undefined}
                  onChange={(event) => setValues((current) => ({ ...current, [conflict.port]: event.target.value.replace(/\D/g, '') }))}
                />
                {fieldError && (
                  <span id={`${inputId}-error`} className="taken-error" role="alert">
                    {fieldError}
                  </span>
                )}
              </div>
            </div>
          )
        })}
        <button type="submit" hidden />
      </form>
    </Modal>
  )
}

// ---------------------------------------------------------------------------

type HostKindChoice = 'ssh' | 'local'

function AddHostDialog({ onClose }: { onClose: () => void }) {
  const saved = useStore((s) => s.app.hosts)
  // This computer can be a host once, on macOS and Linux.
  const offerLocal = canBeLocalHost(api.platform) && !saved.some(isLocalHost)
  const [kind, setKind] = useState<HostKindChoice>('ssh')
  const [suggestions, setSuggestions] = useState<SshConfigHost[]>([])
  const [sshTarget, setTarget] = useState('')
  const local = kind === 'local'
  const target = local ? LOCAL_TARGET : sshTarget
  const [name, setName] = useState('')
  const [checking, setChecking] = useState(false)
  const [report, setReport] = useState<RuntimeReport | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    void api.hosts.sshConfigHosts().then((hosts) => setSuggestions(hosts.filter((h) => !saved.some((s) => s.connections.some((c) => c.sshTarget === h.alias)))))
  }, [saved])

  const valid = local || isValidSshTarget(target)
  const where = local ? 'this computer' : target
  const check = async (): Promise<void> => {
    setChecking(true)
    setReport(null)
    setError(null)
    try {
      setReport(await api.hosts.check(target))
    } catch (e) {
      setError(cleanError(e))
    } finally {
      setChecking(false)
    }
  }
  const save = async (): Promise<void> => {
    setSaving(true)
    try {
      const host = await api.hosts.add({ kind, sshTarget: target, name: name.trim() || undefined })
      toast('success', `${host.name} added`, 'Elsehost is now monitoring it.')
      onClose()
      navigate({ view: 'host', id: host.id })
    } catch (e) {
      setError(cleanError(e))
      setSaving(false)
    }
  }

  const select = (alias: string): void => {
    setTarget(alias)
    setReport(null)
    setError(null)
  }
  const choose = (next: HostKindChoice): void => {
    setKind(next)
    setReport(null)
    setError(null)
  }

  return (
    <Modal
      title="Add a host"
      subtitle={local ? 'Run projects with the Docker on this computer.' : 'Any machine you can reach with SSH that runs Docker.'}
      onClose={onClose}
      footer={
        <>
          <span className="grow muted" style={{ fontSize: 12 }}>
            {local ? (
              'No SSH needed: projects sync to ~/offload and run with Docker here.'
            ) : (
              <>
                <KeyRound size={12} style={{ verticalAlign: -1 }} /> Uses your SSH keys. Elsehost never stores passwords.
              </>
            )}
          </span>
          <button className="btn" onClick={onClose}>
            Cancel
          </button>
          {report?.ok ? (
            <button className="btn primary" disabled={saving} onClick={() => void save()}>
              {saving ? <Spinner /> : <Check size={15} />} Add host
            </button>
          ) : report ? (
            <>
              <button className="btn" disabled={checking} onClick={() => void check()}>
                <RotateCw size={14} /> Check again
              </button>
              <button className="btn danger" disabled={saving} onClick={() => void save()} title="Save it now and fix the problems later">
                Add anyway
              </button>
            </>
          ) : (
            <button className="btn primary" disabled={!valid || checking} onClick={() => void check()}>
              {checking ? <Spinner /> : <ArrowRight size={15} />} {checking ? 'Checking…' : local ? 'Check this computer' : 'Check connection'}
            </button>
          )}
        </>
      }
    >
      {offerLocal && (
        <div className="field">
          <div className="segmented host-kind" role="radiogroup" aria-label="Where projects run">
            <button role="radio" aria-checked={!local} className={!local ? 'active' : ''} onClick={() => choose('ssh')}>
              <Server size={14} /> Another machine
            </button>
            <button role="radio" aria-checked={local} className={local ? 'active' : ''} onClick={() => choose('local')}>
              <Laptop size={14} /> This computer
            </button>
          </div>
        </div>
      )}
      {local && (
        <p className="muted" style={{ marginTop: 0 }}>
          Projects run in Docker here, the same way they run on a server: start and stop them, watch their containers, and share them on the internet. Their ports open on localhost directly.
        </p>
      )}
      {!local && suggestions.length > 0 && (
        <div className="field">
          <label>From your SSH config</label>
          <div className="chips">
            {suggestions.map((host) => (
              <button key={host.alias} className={`chip ${target === host.alias ? 'selected' : ''}`} onClick={() => select(host.alias)} title={host.hostName}>
                <Server size={12} /> {host.alias}
              </button>
            ))}
          </div>
        </div>
      )}
      {!local && (
      <div className="field">
        <label htmlFor="ssh-target">SSH host</label>
        <input
          id="ssh-target"
          className="input mono"
          placeholder="homelab or user@192.168.1.20"
          value={sshTarget}
          spellCheck={false}
          autoCapitalize="off"
          onChange={(e) => select(e.target.value.trim())}
          onKeyDown={(e) => e.key === 'Enter' && valid && !checking && void check()}
        />
        <span className="hint">A Host alias from ~/.ssh/config, or user@address. It must log in without a password prompt.</span>
      </div>
      )}
      <div className="field">
        <label htmlFor="host-display">
          Display name <span className="muted">(optional)</span>
        </label>
        <input id="host-display" className="input" placeholder={local ? 'This computer' : target || 'Home server'} value={name} maxLength={80} onChange={(e) => setName(e.target.value)} />
      </div>

      {checking && (
        <Banner kind="info" title={local ? 'Checking this computer…' : `Connecting to ${where}…`}>
          {local ? 'Checking Docker, Compose, and disk space.' : 'Checking SSH, platform, Docker, and disk space.'} This can take a few seconds.
        </Banner>
      )}
      {error && <Banner kind="error">{error}</Banner>}
      {report && (
        <>
          <Banner kind={report.ok ? 'info' : 'error'} title={report.ok ? 'Ready to run projects' : 'Some checks failed'}>
            {report.ok ? 'Everything Elsehost needs is in place.' : 'Fix the problems below, then check again.'}
          </Banner>
          <CheckList checks={report.checks} />
        </>
      )}
    </Modal>
  )
}

// ---------------------------------------------------------------------------

function AddProjectDialog({ onClose, initialHostId }: { onClose: () => void; initialHostId?: string }) {
  const hosts = useStore((s) => s.app.hosts)
  const defaultHost = useStore((s) => s.app.settings.statusBarHostId)
  const [path, setPath] = useState<string | null>(null)
  const [hostId, setHostId] = useState(initialHostId ?? defaultHost ?? hosts[0]?.id ?? '')
  const [name, setName] = useState('')
  const [plan, setPlan] = useState<RuntimePlan | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  // Bumped after the setup changes, to preview again.
  const [revision, setRevision] = useState(0)

  // A new folder or host starts a fresh preview.
  useEffect(() => {
    setPlan(null)
    setRevision(0)
  }, [path, hostId])

  // Preview whenever the folder, host, or setup changes. The previous plan
  // stays on screen while the setup is previewed again.
  useEffect(() => {
    if (!path || !hostId) return
    let cancelled = false
    setLoading(true)
    setError(null)
    api.projects
      .preview(path, hostId)
      .then((result) => !cancelled && setPlan(result))
      .catch((e) => !cancelled && setError(cleanError(e)))
      .finally(() => !cancelled && setLoading(false))
    return () => {
      cancelled = true
    }
  }, [path, hostId, revision])

  if (hosts.length === 0) {
    return (
      <Modal
        title="Add a project"
        onClose={onClose}
        footer={
          <button className="btn primary" onClick={() => openDialog({ kind: 'add-host' })}>
            Add a host first
          </button>
        }
      >
        <p className="text-2" style={{ margin: 0 }}>
          Projects run on a host. Add the machine you want to use, then come back to add your project.
        </p>
      </Modal>
    )
  }

  const choose = async (): Promise<void> => {
    const folder = await api.projects.chooseFolder()
    if (folder) {
      setPath(folder)
      setName((current) => current || folder.split(/[\\/]/).filter(Boolean).pop() || '')
    }
  }

  const save = async (start: boolean): Promise<void> => {
    if (!path) return
    setSaving(true)
    try {
      // The manifest is the project's own file: create it now, from what was
      // detected, so the developers can check and edit it.
      if (plan?.manifest && !plan.manifest.exists) await api.projects.createManifest(path)
      const project = await api.projects.add({ path, hostId, name: name.trim() || undefined })
      onClose()
      navigate({ view: 'project', id: project.id })
      if (start) {
        api.projects
          .start(project.id)
          .then(() => toast('success', `${project.name} is running`, 'Its ports open on localhost.'))
          .catch((e) => toast('error', `Couldn’t start ${project.name}`, cleanError(e)))
      } else {
        toast('success', `${project.name} added`)
      }
    } catch (e) {
      setError(cleanError(e))
      setSaving(false)
    }
  }

  const blocked = !canStart(plan ?? undefined) || Boolean(plan?.draft?.empty)
  const host = hosts.find((h) => h.id === hostId)

  return (
    <Modal
      wide
      title="Add a project"
      subtitle="Choose any project folder. Elsehost uses its Compose file or works out how to run it, then runs it on the host."
      onClose={onClose}
      footer={
        <>
          <span className="grow" />
          <button className="btn" onClick={onClose}>
            Cancel
          </button>
          <button className="btn" disabled={!plan || saving} onClick={() => void save(false)}>
            Add
          </button>
          <button className="btn primary" disabled={blocked || saving || plan?.running} onClick={() => void save(true)}>
            {saving ? <Spinner /> : null} Add and start
          </button>
        </>
      }
    >
      <div className="field">
        <label>Project folder</label>
        <div className="input-row">
          <input className="input mono" readOnly value={path ?? ''} placeholder="No folder selected" onClick={() => void choose()} />
          <button className="btn" onClick={() => void choose()}>
            <FolderOpen size={15} /> Choose…
          </button>
        </div>
      </div>
      <div className="grid cols-2" style={{ gap: 12 }}>
        <div className="field">
          <label htmlFor="project-host">Run on</label>
          <select id="project-host" className="select" value={hostId} onChange={(e) => setHostId(e.target.value)}>
            {hosts.map((h) => (
              <option key={h.id} value={h.id}>
                {h.name}
              </option>
            ))}
          </select>
        </div>
        <div className="field">
          <label htmlFor="project-name">Name</label>
          <input id="project-name" className="input" value={name} maxLength={80} placeholder="My app" onChange={(e) => setName(e.target.value)} />
        </div>
      </div>

      {loading && !plan && (
        <Banner kind="info" title="Reading the project and checking the host…">
          Working out how to run it, and checking {host?.name} and your local ports.
        </Banner>
      )}
      {error && <Banner kind="error">{error}</Banner>}

      {plan && (
        <>
          {plan.running && <Banner kind="info">This project is already running.</Banner>}
          {plan.warnings.map((w) => (
            <Banner key={w} kind="warning">
              {w}
            </Banner>
          ))}
          {path && <SetupCard path={path} plan={plan} running={plan.running} adding onChanged={() => setRevision((r) => r + 1)} />}
          <div className="card" style={{ marginBottom: 16 }}>
            <div className="card-header">
              <h2>What will happen</h2>
              {loading && <Spinner />}
            </div>
            <div className="card-body">
              <dl className="specs">
                <dt>Project file</dt>
                <dd>
                  {plan.strategy === 'session'
                    ? `Uses the existing ${projectFileName(plan)} as written`
                    : plan.manifest && !plan.manifest.exists
                      ? `Creates ${projectFileName(plan)} from what was detected`
                      : plan.source === 'existing'
                        ? `Uses the existing ${projectFileName(plan)}`
                        : `Generated from ${plan.composeFile}`}
                </dd>
                {plan.remoteDirectory && (
                  <>
                    <dt>Syncs to</dt>
                    <dd className="mono">
                      {host?.name}:{plan.remoteDirectory}
                    </dd>
                  </>
                )}
                <dt>Opens on</dt>
                <dd>
                  {plan.forwards.length
                    ? plan.forwards.map((f) => (
                        <span key={f.name} className="port" title={`${f.service ?? f.name} → port ${f.remotePort} on the host`}>
                          localhost:{f.localPort}
                        </span>
                      ))
                    : 'No published ports'}
                </dd>
                {plan.ignores?.length ? (
                  <>
                    <dt>Not synced</dt>
                    <dd className="text-2">{plan.ignores.slice(0, 8).join(', ')}{plan.ignores.length > 8 ? ', …' : ''}</dd>
                  </>
                ) : null}
              </dl>
            </div>
          </div>
          {plan.report && <CheckList checks={plan.report.checks} />}
        </>
      )}
    </Modal>
  )
}
