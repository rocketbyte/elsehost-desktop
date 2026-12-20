// The "How it runs" card: what a project's elsehost.yaml (the manifest) says,
// or the manifest the runtime will create from what it detected. The file
// belongs to the project's developers, so the app shows it and opens it for
// editing instead of changing it.

import { useState } from 'react'
import {
  ArrowRight,
  ChevronRight,
  CircleCheck,
  CircleMinus,
  FileCode2,
  FileOutput,
  Info,
  Laptop,
  Pencil,
  RotateCw,
  Server,
  Sparkles,
  TriangleAlert, KeyRound } from 'lucide-react'
import type { RuntimeHook, RuntimePlan, RuntimePortMapping, RuntimeProcess, RuntimeService, RuntimeStep } from '@shared/types'
import {
  MODE_TITLES,
  PHASE_TITLES,
  WORKSPACE_TITLES,
  describeRun,
  describeSource,
  describeStack,
  guessesFor,
  manifestState,
  projectFileName,
  orderedServices,
  problemLocation
} from '@shared/manifest'
import { api, cleanError, toast } from '../lib/store'
import { openLocalPort } from '../lib/open'
import { Banner, Spinner } from '../components/ui'
import { ConfigureDialog, useClaudeCheck } from './configure'
import { RunControlsProvider, RunEnvironmentNote, RunHeader, RunToggle, useEnvironmentArgs, useRunControls, useRunControlsContext } from './selection'

interface SetupCardProps {
  /** The project folder. */
  path: string
  /** The project, once it's added; ports moved on this computer can be reset then. */
  projectId?: string
  plan: RuntimePlan
  /** Whether the project is running (changes apply on the next start). */
  running?: boolean
  /** Whether the project is being added; the project file is created on adding. */
  adding?: boolean
  /** Called to preview the project again, such as after the project file changed. */
  onChanged: () => void
}

type Action = 'open' | 'create' | 'eject'

/** Shows how a project runs, from its project file (elsehost.yaml) or the draft of one. */
export function SetupCard({ path, projectId, plan, running, adding, onChanged }: SetupCardProps) {
  const [busy, setBusy] = useState<Action | null>(null)
  const [confirmEject, setConfirmEject] = useState(false)
  const [configuring, setConfiguring] = useState(false)
  const claude = useClaudeCheck()
  const controls = useRunControls(path, plan, Boolean(running))
  const state = manifestState(plan)
  const file = projectFileName(plan)
  if (state === 'unsupported') return null
  const canConfigure = state !== 'session' && Boolean(claude?.available && claude.claude)
  // Where Elsehost couldn't work it out, offer Claude Code right in the message.
  const configureOffer = canConfigure && (
    <div className="setup-offer">
      <button className="btn sm primary" onClick={() => setConfiguring(true)}>
        <Sparkles size={13} /> Let Claude Code configure it
      </button>
      <span className="muted">It reads the project and proposes an {file} for you to review. It can’t run anything.</span>
    </div>
  )

  const manifest = plan.manifest
  const draft = plan.draft
  const exists = manifest?.exists ?? true

  const act = async (action: Action): Promise<void> => {
    setBusy(action)
    try {
      if (action === 'open') {
        await api.projects.openManifest(path)
      } else if (action === 'create') {
        await api.projects.createManifest(path)
        toast('success', `Created ${file}`, 'It’s yours: edit it to change how the project runs.')
        onChanged()
      } else {
        await api.projects.eject(path)
        toast('success', 'Ejected to compose.yaml', `${file} now runs it, with the same hooks.`)
        setConfirmEject(false)
        onChanged()
      }
    } catch (e) {
      const titles: Record<Action, string> = { open: `Couldn’t open ${file}`, create: `Couldn’t create ${file}`, eject: 'Couldn’t eject' }
      toast('error', titles[action], cleanError(e))
    } finally {
      setBusy(null)
    }
  }

  const tag =
    state === 'session'
      ? `${file} · session format`
      : !exists
        ? 'Draft · not created yet'
        : manifest?.compose
          ? `${file} · runs ${manifest.compose}`
          : file

  return (
    <div className="card setup">
      {configuring && claude?.claude && (
        <ConfigureDialog path={path} claude={claude.claude} file={file} onClose={() => setConfiguring(false)} onApplied={onChanged} />
      )}
      <div className="card-header">
        <FileCode2 size={15} />
        <h2>How it runs</h2>
        <span className={`tag ${state === 'invalid' ? 'warn' : !exists ? 'accent' : ''}`}>{tag}</span>
        <span className="grow" />
        <button className="btn ghost sm" onClick={onChanged} title={`Read ${file} again`}>
          <RotateCw size={13} /> Refresh
        </button>
        {canConfigure && (
          <button
            className="btn sm"
            onClick={() => setConfiguring(true)}
            title={`Your Claude Code reads the project and proposes an ${file} for you to review. It can’t run anything.`}
          >
            <Sparkles size={13} /> Configure with Claude Code
          </button>
        )}
        {exists && (
          <button className="btn sm" disabled={busy !== null} onClick={() => void act('open')} title={`Open ${file} in your editor`}>
            {busy === 'open' ? <Spinner /> : <Pencil size={13} />} Edit {file}
          </button>
        )}
      </div>

      <div className="card-body setup-intro">
        {state === 'session' && (
          <p className="text-2">
            This project uses an older, session-format {file}, and Elsehost runs it as written. Run “eh init --force” to switch to a manifest.
          </p>
        )}

        {draft?.empty ? (
          <Banner kind="warning" title="Elsehost couldn’t work out how to run this project">
            {adding ? `Adding it creates ${file} with an example. ` : `Create ${file} with an example, then `}
            Describe the project’s services there: a script to run and the image it runs in, a ready-made image, or a Dockerfile to build.
            {configureOffer}
          </Banner>
        ) : (
          manifest &&
          !manifest.valid && (
            <Banner kind="error" title={manifest.problems.length === 1 ? `${file} has a problem` : `${file} has ${manifest.problems.length} problems`}>
              <ul className="problems">
                {manifest.problems.map((problem, index) => (
                  <li key={index}>
                    {problemLocation(problem) && <span className="mono">{problemLocation(problem)}</span>}
                    <span>{problem.message}</span>
                  </li>
                ))}
              </ul>
              Fix it in {file} and save. Elsehost reads it again when you come back.
              {configureOffer}
            </Banner>
          )
        )}

        {draft && !draft.empty && (
          <Banner kind="info" title={adding ? `Elsehost will create ${file}` : `${file} will be created on the first start`}>
            {draft.workspace ? `${WORKSPACE_TITLES[draft.workspace.tool] ?? draft.workspace.tool} with ${draft.workspace.packageManager}. ` : ''}
            This is what Elsehost found. The file is yours: edit it any time to change commands, images, ports, dependencies, or hooks.
          </Banner>
        )}
        {draft && draft.guesses.length > 0 && (
          <Banner kind="warning" title={draft.guesses.length === 1 ? 'Check one guess' : `Check ${draft.guesses.length} guesses`}>
            They’re marked below, and with TODO(elsehost) in the file.
          </Banner>
        )}
        {running && exists && <p className="muted">Changes to {file} apply the next time the project starts.</p>}
      </div>

      {manifest && manifest.services.length > 0 && (
        <RunControlsProvider value={controls}>
          <div className="setup-section">Services</div>
          {controls && <RunHeader controls={controls} />}
          {projectId && <MovedPortsNote projectId={projectId} services={manifest.services} running={Boolean(running)} file={file} />}
          {plan.registryLogins?.length ? (
            <div className="run-note">
              <KeyRound size={12} /> Your login for {plan.registryLogins.join(', ')} (from your npm configuration) goes to the host for installs only, in a file
              only you can read. It’s removed when the project stops.
            </div>
          ) : null}
          {orderedServices(manifest).map((service) => (
            <ServiceRow key={service.name} service={service} plan={plan} />
          ))}
        </RunControlsProvider>
      )}
      {manifest?.compose && (
        <div className="setup-row">
          <div className="setup-main text-2">Runs {manifest.compose} with Docker Compose. Every port it publishes opens on this computer.</div>
        </div>
      )}
      {manifest && manifest.hooks.length > 0 && <Hooks hooks={manifest.hooks} />}
      {draft && <Steps steps={draft.steps} notes={draft.notes} />}

      {!adding && (state === 'draft' || draft?.empty || (manifest?.valid && manifest.services.length > 0 && !running)) && (
        <div className="setup-footer">
          {(state === 'draft' || draft?.empty) && (
            <button className="btn" disabled={busy !== null} onClick={() => void act('create')}>
              {busy === 'create' ? <Spinner /> : <Sparkles size={14} />} {draft?.empty ? `Create ${file} with an example` : `Create ${file}`}
            </button>
          )}
          {exists &&
            manifest?.valid &&
            manifest.services.length > 0 &&
            !running &&
            (confirmEject ? (
              <>
                <span className="text-2 grow">Write compose.yaml from these services and point {file} at it?</span>
                <button className="btn sm" onClick={() => setConfirmEject(false)}>
                  Cancel
                </button>
                <button className="btn sm primary" disabled={busy !== null} onClick={() => void act('eject')}>
                  {busy === 'eject' ? <Spinner /> : null} Eject
                </button>
              </>
            ) : (
              <button className="link-btn" onClick={() => setConfirmEject(true)} title="Maintain a Compose file yourself instead">
                <FileOutput size={13} /> Eject to compose.yaml
              </button>
            ))}
        </div>
      )}
    </div>
  )
}

function ServiceRow({ service, plan }: { service: RuntimeService; plan: RuntimePlan }) {
  const app = plan.draft?.apps.find((candidate) => candidate.name === service.name)
  const guesses = guessesFor(plan, service.name)
  const processes = service.processes ?? []
  const sandbox = processes.length > 0
  // A sandbox's ports are shown on the processes that listen on them; any
  // the processes don't list are the service's own.
  const listed = new Set(processes.flatMap((process) => (process.ports ?? []).map((port) => port.local)))
  const servicePorts = sandbox ? service.ports.filter((port) => !listed.has(port.local)) : service.ports
  return (
    <div className={`setup-row ${service.enabled ? '' : 'off'} ${sandbox ? 'sandbox' : ''}`}>
      <div className="setup-main">
        <div className="setup-title">
          {!sandbox && service.enabled && <RunToggle name={service.name} />}
          <span className="setup-name">{service.name}</span>
          {!sandbox && <RunEnvironmentNote name={service.name} />}
          <span className="tag">{MODE_TITLES[service.mode]}</span>
          {app && <span className="tag accent">{describeStack(app)}</span>}
          {sandbox && <span className="tag">Sandbox · {processes.length} {processes.length === 1 ? 'process' : 'processes'}</span>}
          {service.once && <span className="tag">Runs once</span>}
          {!service.enabled && <span className="tag">Disabled</span>}
          {sandbox && servicePorts.length > 0 && (
            <>
              <span className="grow" />
              <PortChips ports={servicePorts} name={service.name} />
            </>
          )}
        </div>
        {sandbox ? (
          <div className="process-table" role="table" aria-label={`${service.name} processes`}>
            {processes.map((process) => (
              <ProcessRow key={process.name} process={process} enabled={service.enabled} />
            ))}
          </div>
        ) : (
          <code className="setup-run">{describeRun(service)}</code>
        )}
        <div className="setup-meta">
          <span>{describeSource(service)}</span>
          {service.install && <span>Installs with “{service.install}” when dependencies change</span>}
          {service.dependsOn.length > 0 && <span>Waits for {service.dependsOn.join(', ')}</span>}
        </div>
        {guesses.length > 0 && (
          <div className="setup-guess">
            <TriangleAlert size={12} /> {guesses.join('; ')}
          </div>
        )}
      </div>
      {!sandbox && (
        <div className="setup-ports">
          {servicePorts.length === 0 ? <span className="muted">No ports</span> : <PortChips ports={servicePorts} name={service.name} />}
        </div>
      )}
    </div>
  )
}

/** Ports that open at other numbers on this computer, because theirs were taken, with a way back. */
function MovedPortsNote({ projectId, services, running, file }: { projectId: string; services: RuntimeService[]; running: boolean; file: string }) {
  const [busy, setBusy] = useState(false)
  const moved = services.flatMap((service) => service.ports).filter((port) => port.declared !== undefined)
  if (moved.length === 0) return null
  const reset = (): void => {
    setBusy(true)
    void api.projects
      .resetPorts(projectId)
      .then(() => toast('success', 'Ports reset', running ? `They open at ${file}’s ports the next time the project starts.` : `They open at ${file}’s ports again.`))
      .catch((e: unknown) => toast('error', 'Couldn’t reset the ports', cleanError(e)))
      .finally(() => setBusy(false))
  }
  const list = moved.map((port) => `${port.declared} → ${port.local}`).join(', ')
  return (
    <div className="run-note moved-note">
      <ArrowRight size={12} />
      <span>
        {moved.length === 1 ? 'A port opens' : `${moved.length} ports open`} at another number on this computer, because {moved.length === 1 ? 'its own was' : 'theirs were'} taken: {list}.
      </span>
      <button className="link-btn" disabled={busy} onClick={reset}>
        {busy ? <Spinner size={11} /> : null} Use {file}’s ports
      </button>
    </div>
  )
}

/** One process of a sandbox: its switch, name, command, and ports, in columns shared with the others. */
function ProcessRow({ process, enabled }: { process: RuntimeProcess; enabled: boolean }) {
  const controls = useRunControlsContext()
  const state = controls?.running ? controls.stateOf(process.name) : undefined
  const off = controls?.running ? state !== 'running' && state !== 'starting' : controls ? !controls.chosen(process.name) : false
  return (
    <div className={`process-row ${off ? 'off' : ''}`} role="row">
      <span className="process-toggle" role="cell">
        {enabled && <RunToggle name={process.name} />}
      </span>
      <span className="process-name" role="cell" title={process.name}>
        {process.name}
        <RunEnvironmentNote name={process.name} />
      </span>
      <span className="process-command" role="cell">
        <ProcessCommand command={process.command} environments={process.environments} />
      </span>
      <span className="process-ports" role="cell">
        <PortChips ports={process.ports ?? []} name={process.name} />
      </span>
    </div>
  )
}

/**
 * Ports as compact chips (":3000"), opening in the browser while the
 * process or service that listens on them runs.
 */
function PortChips({ ports, name }: { ports: RuntimePortMapping[]; name: string }) {
  const controls = useRunControlsContext()
  const state = controls?.running ? controls.stateOf(name) : undefined
  const live = state === 'running'
  if (ports.length === 0) return null
  return (
    <span className="port-chips">
      {ports.map((port) => {
        const mapped = port.local !== port.container
        const moved = port.declared !== undefined
        const title = `localhost:${port.local}${moved ? ` (moved from ${port.declared} on this computer, because it was taken)` : ''}${mapped ? `, port ${port.container} in the container` : ''}${live ? '. Click to open.' : ''}`
        const label = (
          <>
            :{port.local}
            {mapped && (
              <span className="port-target">
                <ArrowRight size={10} />
                {port.container}
              </span>
            )}
          </>
        )
        return live ? (
          <button key={port.local} className={`port link ${moved ? 'moved' : ''}`} title={title} onClick={() => openLocalPort(port.local)}>
            {label}
          </button>
        ) : (
          <span key={port.local} className={`port ${moved ? 'moved' : ''}`} title={title}>
            {label}
          </span>
        )
      })}
    </span>
  )
}

/** A command on one line, with the arguments it takes in the chosen environment; the whole command is in its tooltip. */
function ProcessCommand({ command, environments }: { command: string; environments?: Record<string, string> }) {
  const args = useEnvironmentArgs(environments)
  return (
    <code className="setup-run one-line" title={args ? `${command} ${args}` : command}>
      {command}
      {args && <span className="setup-env-args"> {args}</span>}
    </code>
  )
}

function Hooks({ hooks }: { hooks: RuntimeHook[] }) {
  return (
    <>
      <div className="setup-section">Hooks</div>
      {hooks.map((hook, index) => (
        <div key={index} className="setup-row hook-row">
          <span className="hook-phase">{PHASE_TITLES[hook.phase]}</span>
          <code className="setup-run grow">{hook.command}</code>
          <span className="hook-where" title={hook.local ? 'Runs on this computer' : 'Runs on the host, in the project folder'}>
            {hook.local ? <Laptop size={12} /> : <Server size={12} />} {hook.local ? 'This computer' : 'Host'}
          </span>
        </div>
      ))}
    </>
  )
}

const STEP_ICONS = {
  found: <CircleCheck size={13} className="step-found" />,
  warn: <TriangleAlert size={13} className="step-warn" />,
  skip: <CircleMinus size={13} className="step-skip" />,
  info: <Info size={13} className="step-info" />
}

function Steps({ steps, notes }: { steps: RuntimeStep[]; notes: string[] }) {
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
          {notes.map((note) => (
            <li key={note}>
              {STEP_ICONS.warn}
              <span>{note}</span>
            </li>
          ))}
        </ol>
      )}
    </div>
  )
}
