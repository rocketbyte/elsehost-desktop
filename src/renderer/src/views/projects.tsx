import { useEffect, useMemo, useState } from 'react'
import {
  Boxes,
  ExternalLink,
  FileCode2,
  FolderGit2,
  FolderOpen,
  Globe,
  Play,
  Plus,
  ScrollText,
  Server,
  Settings2,
  Square,
  Trash2
} from 'lucide-react'
import type { Project, ProjectStatus, RuntimeContainer, RuntimeForward } from '@shared/types'
import { composeProjectName, containersForProject, isLocalHost } from '@shared/logic'
import { shareForPort } from '@shared/shares'
import { formatBytes, formatPercent, formatRelative } from '@shared/format'
import { api, attempt, navigate, openDialog, seedLogs, toast, useStore } from '../lib/store'
import { LogViewer } from '../components/shell'
import { Banner, ContainerStatePill, EmptyState, HealthDot, Ports, Spinner, StatePill, Tabs } from '../components/ui'
import { SetupCard } from './setup'
import { ShareAllButton, ShareButton, ShareLink, SharingTab, useCanShare, useShares } from './sharing'
import { startProject } from '../lib/start'
import { isManifestInvalid } from '@shared/manifest'

/** Containers for a project plus the remote-port → localhost-port map. */
function useProjectRuntime(project: Project | undefined, status: ProjectStatus | undefined) {
  const hostInfo = useStore((s) => (project ? s.hosts[project.hostId]?.info : undefined))
  return useMemo(() => {
    if (!project) return { containers: [] as RuntimeContainer[], forwarded: new Map<number, number>() }
    const name = composeProjectName(project.path, status?.plan)
    const forwarded = new Map<number, number>()
    for (const forward of status?.plan?.forwards ?? []) if (forward.localPort) forwarded.set(forward.remotePort, forward.localPort)
    return { containers: containersForProject(hostInfo?.containers, name), forwarded }
  }, [project, status?.plan, hostInfo])
}

async function stopProject(project: Project): Promise<void> {
  const ok = await attempt(`Couldn’t stop ${project.name}`, async () => {
    await api.projects.stop(project.id)
    return true
  })
  if (ok) toast('info', `${project.name} stopped`)
}

async function removeProject(project: Project, running: boolean): Promise<boolean> {
  if (running) {
    toast('info', 'Stop the project first', `${project.name} is running. Stop it before removing it.`)
    return false
  }
  const message =
    `Remove ${project.name}?\n\n` +
    'Everything it created on its host is deleted: its containers, volumes (with their data, such as databases), ' +
    'the images built for it, and its folder there. The project folder on this computer and its offload.yml are not touched.'
  if (!window.confirm(message)) return false
  toast('info', `Removing ${project.name}…`, 'Deleting what it created on its host. Large folders take a few minutes.')
  try {
    await api.projects.remove(project.id)
    toast('info', `${project.name} removed`, 'Nothing it created is left on its host.')
    return true
  } catch (error) {
    // A host that can't be reached (or is gone) shouldn't keep the project
    // in Elsehost forever.
    const reason = error instanceof Error ? error.message : String(error)
    if (!window.confirm(`Couldn’t clean up ${project.name} on its host:\n${reason}\n\nRemove it from Elsehost anyway, and leave its files on the host?`)) {
      return false
    }
    const ok = await attempt('Couldn’t remove the project', async () => {
      await api.projects.remove(project.id, { keepOnHost: true })
      return true
    })
    return Boolean(ok)
  }
}

function ProjectActions({ project, status }: { project: Project; status?: ProjectStatus }) {
  const state = status?.state ?? 'stopped'
  const canShare = useCanShare()
  const checking = useStore((s) => Boolean(s.checkingPorts[project.id]))
  const busy = state === 'starting' || state === 'stopping' || checking
  const url = status?.plan?.forwards.find((f) => f.url)?.url
  const startBlocked = isManifestInvalid(status?.plan)
  return (
    <span onClick={(event) => event.stopPropagation()}>
      {state === 'running' ? (
        <button className="icon-btn stop" title="Stop" aria-label="Stop" disabled={busy} onClick={() => void stopProject(project)}>
          <Square size={15} />
        </button>
      ) : (
        <button className="icon-btn play" title={startBlocked ? 'Fix offload.yml first' : checking ? 'Checking its ports…' : 'Start'} aria-label="Start" disabled={busy || startBlocked} onClick={() => void startProject(project)}>
          {checking ? <Spinner size={14} /> : <Play size={16} />}
        </button>
      )}
      <button className="icon-btn" title="Open in browser" aria-label="Open in browser" disabled={state !== 'running' || !url} onClick={() => url && void api.openUrl(url)}>
        <ExternalLink size={15} />
      </button>
      {canShare && state === 'running' && <ShareAllButton project={project} forwards={status?.plan?.forwards ?? []} compact />}
      <button className="icon-btn" title="Show folder" aria-label="Show folder" onClick={() => void attempt('Couldn’t open the folder', () => api.projects.revealFolder(project.id))}>
        <FolderOpen size={15} />
      </button>
      <button className="icon-btn danger" title="Remove" aria-label="Remove" disabled={busy} onClick={() => void removeProject(project, state === 'running')}>
        <Trash2 size={15} />
      </button>
    </span>
  )
}

const INLINE_FORWARDS = 3

/**
 * A project's ports on this computer, on one line: the first few as chips
 * (links while it runs), and how many more, listed in the tooltip.
 */
function Forwards({ forwards, running, hostName, shared }: { forwards: RuntimeForward[]; running: boolean; hostName?: string; shared?: ReadonlySet<number> }) {
  if (!forwards.length) return <span className="muted">–</span>
  const sorted = [...forwards].sort((a, b) => a.localPort - b.localPort)
  const visible = sorted.slice(0, INLINE_FORWARDS)
  const hidden = sorted.slice(INLINE_FORWARDS)
  const describe = (forward: RuntimeForward): string =>
    `localhost:${forward.localPort} → ${forward.service ?? forward.name}${hostName ? ` (port ${forward.remotePort} on ${hostName})` : ''}${shared?.has(forward.localPort) ? ', shared on the internet' : ''}`
  return (
    <span className={`forwards ${running ? 'live' : ''}`}>
      {visible.map((forward) =>
        running && forward.url ? (
          <button
            key={forward.name}
            className="port link"
            title={`Open ${describe(forward)}`}
            onClick={(event) => {
              event.stopPropagation()
              void api.openUrl(forward.url!)
            }}
          >
            :{forward.localPort}
            {shared?.has(forward.localPort) && <Globe size={11} aria-label="Shared on the internet" />}
          </button>
        ) : (
          <span key={forward.name} className="port" title={describe(forward)}>
            :{forward.localPort}
          </span>
        )
      )}
      {hidden.length > 0 && (
        <span className="port more" title={hidden.map(describe).join('\n')}>
          +{hidden.length}
        </span>
      )}
    </span>
  )
}

function ProjectRow({ project }: { project: Project }) {
  const status = useStore((s) => s.projects[project.id])
  const host = useStore((s) => s.app.hosts.find((h) => h.id === project.hostId))
  const health = useStore((s) => s.hosts[project.hostId]?.health ?? 'unknown')
  const { containers } = useProjectRuntime(project, status)
  const running = containers.filter((c) => c.state === 'running').length
  const state = status?.state ?? 'stopped'
  const { shares } = useShares(project.id)
  const shared = useMemo(() => new Set(shares.flatMap((s) => (s.localPort ? [s.localPort] : []))), [shares])

  return (
    <tr className="clickable" onClick={() => navigate({ view: 'project', id: project.id })}>
      <td>
        <div className="primary-text">{project.name}</div>
        <div className="secondary-text" title={project.path}>
          {project.path}
        </div>
      </td>
      <td className="narrow">
        <StatePill state={state} hostOffline={health === 'offline'} hostName={host?.name} />
      </td>
      <td className="narrow">
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
          <HealthDot health={health} /> {host?.name ?? 'Unknown'}
        </span>
      </td>
      <td>
        <Forwards forwards={status?.plan?.forwards ?? []} running={state === 'running' && health !== 'offline'} hostName={isLocalHost(host) ? undefined : host?.name} shared={shared} />
      </td>
      <td className="narrow num text-2">{containers.length ? `${running} / ${containers.length}` : '–'}</td>
      <td className="narrow muted">{formatRelative(project.lastStartedAt)}</td>
      <td className="actions">
        <ProjectActions project={project} status={status} />
      </td>
    </tr>
  )
}

export function ProjectsView() {
  const projects = useStore((s) => s.app.projects)
  const hostCount = useStore((s) => s.app.hosts.length)
  const query = useStore((s) => s.query.toLowerCase())
  const visible = projects.filter((p) => !query || p.name.toLowerCase().includes(query) || p.path.toLowerCase().includes(query))

  return (
    <div className="page">
      <div className="page-header">
        <div className="grow">
          <h1>Projects</h1>
          <p>Your projects run on your hosts and open on localhost.</p>
        </div>
        <div className="buttons">
          <button className="btn primary" onClick={() => openDialog({ kind: 'add-project' })}>
            <Plus size={15} /> Add project
          </button>
        </div>
      </div>

      {projects.length === 0 ? (
        <div className="card">
          {hostCount === 0 ? (
            <EmptyState
              icon={<Server size={28} />}
              title="Start by adding a host"
              action={
                <button className="btn primary" onClick={() => openDialog({ kind: 'add-host' })}>
                  <Plus size={15} /> Add host
                </button>
              }
            >
              A host is where your projects run: this computer, or any machine with Docker you can reach over SSH, such as a home server, a spare PC, or a cloud VM.
            </EmptyState>
          ) : (
            <EmptyState
              icon={<FolderGit2 size={28} />}
              title="Add your first project"
              action={
                <button className="btn primary" onClick={() => openDialog({ kind: 'add-project' })}>
                  <Plus size={15} /> Add project
                </button>
              }
            >
              Pick any project folder: Compose projects, monorepos, or plain Node.js, Python, Go, Ruby, and Rust apps. Elsehost runs it on a host and forwards its ports to localhost.
            </EmptyState>
          )}
        </div>
      ) : (
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Name</th>
                <th>Status</th>
                <th>Host</th>
                <th>Ports</th>
                <th>Containers</th>
                <th>Last started</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {visible.map((project) => (
                <ProjectRow key={project.id} project={project} />
              ))}
              {visible.length === 0 && (
                <tr>
                  <td colSpan={7} className="muted" style={{ textAlign: 'center', padding: 28 }}>
                    No projects match “{query}”.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}

// ---------------------------------------------------------------------------

type ProjectTab = 'containers' | 'sharing' | 'logs' | 'config'

export function ProjectDetail({ id }: { id: string }) {
  const project = useStore((s) => s.app.projects.find((p) => p.id === id))
  const status = useStore((s) => s.projects[id])
  const host = useStore((s) => (project ? s.app.hosts.find((h) => h.id === project.hostId) : undefined))
  const hostStatus = useStore((s) => (project ? s.hosts[project.hostId] : undefined))
  const checking = useStore((s) => Boolean(s.checkingPorts[id]))
  const [tab, setTab] = useState<ProjectTab>('containers')
  const { containers, forwarded } = useProjectRuntime(project, status)
  const { shares, pending } = useShares(id)
  const canShare = useCanShare()
  const local = isLocalHost(host)

  // Load the project's activity: the main process keeps its history, from the
  // app and from terminals, and new lines arrive as they're written.
  useEffect(() => {
    void api.logs.activity(id).then((lines) => seedLogs(`project:${id}`, lines))
  }, [id])
  // Switch to logs while an action runs so progress is visible.
  useEffect(() => {
    if (status?.state === 'starting' || status?.state === 'stopping') setTab('logs')
  }, [status?.state])

  if (!project) {
    return (
      <div className="page">
        <EmptyState icon={<FolderGit2 size={28} />} title="Project not found" action={<button className="btn" onClick={() => navigate({ view: 'projects' })}>Back to projects</button>} />
      </div>
    )
  }

  const state = status?.state ?? 'stopped'
  const busy = state === 'starting' || state === 'stopping' || checking
  const plan = status?.plan
  const url = plan?.forwards.find((f) => f.url)?.url
  const startBlocked = isManifestInvalid(plan)

  return (
    <div className="page">
      <div className="crumbs">
        <button onClick={() => navigate({ view: 'projects' })}>Projects</button>
        <span>/</span>
        <span>{project.name}</span>
      </div>
      <div className="page-header">
        <div className="grow">
          <h1>
            {project.name} <StatePill state={state} hostOffline={hostStatus?.health === 'offline'} hostName={host?.name} />
            {state === 'running' && shares.length > 0 && (
              <button className="pill violet pill-btn" title="Some ports have public addresses. Show them." onClick={() => setTab('sharing')}>
                <Globe size={11} /> Public · {shares.length}
              </button>
            )}
          </h1>
          <p className="truncate selectable" title={project.path}>
            {project.path}
          </p>
        </div>
        <div className="buttons">
          {state === 'running' && url && (
            <button className="btn" onClick={() => void api.openUrl(url)}>
              <ExternalLink size={15} /> Open
            </button>
          )}
          {canShare && state === 'running' && <ShareAllButton project={project} forwards={plan?.forwards ?? []} />}
          <button className="btn" onClick={() => void attempt('Couldn’t open the folder', () => api.projects.revealFolder(project.id))}>
            <FolderOpen size={15} /> Folder
          </button>
          {state === 'running' || state === 'stopping' ? (
            <button className="btn" disabled={busy} onClick={() => void stopProject(project)}>
              <Square size={14} /> Stop
            </button>
          ) : (
            <button className="btn primary" disabled={busy || startBlocked} title={startBlocked ? 'Fix the problems in offload.yml first' : undefined} onClick={() => void startProject(project)}>
              {checking ? <Spinner /> : <Play size={15} />} {checking ? 'Checking ports…' : state === 'starting' ? 'Starting…' : 'Start'}
            </button>
          )}
        </div>
      </div>

      {state === 'error' && status?.error && (
        <Banner kind="error" title="Something needs your attention">
          {status.error}
        </Banner>
      )}
      {hostStatus?.health === 'offline' && (
        <Banner kind="warning" title={state === 'running' ? `${host?.name} is offline, so ${project.name} can’t be reached` : `${host?.name} is offline`}>
          {state === 'running' && 'Its sync and ports stay set up and reconnect on their own when the host is back. Stop it to tear them down. '}
          {hostStatus.error}
        </Banner>
      )}
      {plan?.warnings.map((warning) => (
        <Banner key={warning} kind="warning">
          {warning}
        </Banner>
      ))}

      <div className="grid cols-3" style={{ marginBottom: 20 }}>
        <div className="card stat">
          <div className="label">
            <Server size={14} /> Host
          </div>
          <div className="big" style={{ fontSize: 18 }}>
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
              <HealthDot health={hostStatus?.health ?? 'unknown'} />
              <a onClick={() => host && navigate({ view: 'host', id: host.id })}>{host?.name ?? 'Unknown'}</a>
            </span>
          </div>
          <div className="sub">{hostStatus?.info ? (local ? hostStatus.info.os : `${hostStatus.info.os} · ${hostStatus.info.connectMs} ms`) : local ? 'This computer' : host?.sshTarget}</div>
        </div>
        <div className="card stat">
          <div className="label">
            <Boxes size={14} /> Containers
          </div>
          <div className="big">
            {containers.filter((c) => c.state === 'running').length}
            <span className="muted" style={{ fontSize: 15, fontWeight: 500 }}>
              {' '}
              / {containers.length} running
            </span>
          </div>
          <div className="sub">
            {formatBytes(containers.reduce((sum, c) => sum + c.memoryBytes, 0))} memory · CPU{' '}
            {formatPercent(containers.reduce((sum, c) => sum + c.cpuPercent, 0))}
          </div>
        </div>
        <div className="card stat">
          <div className="label">
            <ExternalLink size={14} /> Open at
          </div>
          <div className="port-list">
            {plan?.forwards.length ? (
              plan.forwards.map((forward) => {
                const share = state === 'running' ? shareForPort(shares, forward.localPort) : undefined
                return (
                  <div className="port-line" key={forward.name}>
                    {state === 'running' && forward.url ? (
                      <button className="port link" title={forward.service ?? forward.name} onClick={() => void api.openUrl(forward.url!)}>
                        localhost:{forward.localPort}
                      </button>
                    ) : (
                      <span className="port" title={forward.service ?? forward.name}>
                        localhost:{forward.localPort}
                      </span>
                    )}
                    {canShare && state === 'running' &&
                      (share ? (
                        <ShareLink project={project} share={share} compact />
                      ) : (
                        <ShareButton projectId={project.id} localPort={forward.localPort} pending={pending.includes(forward.localPort)} />
                      ))}
                  </div>
                )
              })
            ) : (
              <span className="muted">No forwarded ports</span>
            )}
          </div>
          <div className="sub" style={{ marginTop: 6 }}>
            {state !== 'running'
              ? 'Available once started'
              : shares.length
                ? `${shares.length} shared on the internet`
                : local
                  ? 'Published on this computer'
                  : 'Forwarded over SSH'}
          </div>
        </div>
      </div>

      <Tabs<ProjectTab>
        active={tab}
        onChange={setTab}
        tabs={[
          { id: 'containers', label: 'Containers', count: containers.length, icon: <Boxes size={14} /> },
          ...(canShare ? [{ id: 'sharing' as const, label: 'Public access', count: state === 'running' && shares.length ? shares.length : undefined, icon: <Globe size={14} /> }] : []),
          { id: 'logs', label: 'Activity', icon: <ScrollText size={14} /> },
          { id: 'config', label: 'Configuration', icon: <Settings2 size={14} /> }
        ]}
      />

      {tab === 'containers' && (
        <ContainerTable
          containers={containers}
          forwarded={forwarded}
          hostId={project.hostId}
          empty={state === 'running' ? 'No containers found for this project yet.' : 'Start the project to create its containers.'}
        />
      )}
      {tab === 'sharing' && canShare && <SharingTab project={project} forwards={plan?.forwards ?? []} running={state === 'running'} />}
      {tab === 'logs' && (
        <LogViewer source={`project:${project.id}`} tall placeholder="Start or stop the project, here or with offload in a terminal, to see its output here." />
      )}
      {tab === 'config' && (
        <div className="grid cols-2">
          {plan && (
            <div style={{ gridColumn: '1 / -1' }}>
              <SetupCard path={project.path} projectId={project.id} plan={plan} running={state === 'running'} onChanged={() => void api.projects.refresh(project.id)} />
            </div>
          )}
          <div className="card">
            <div className="card-header">
              <FileCode2 size={15} />
              <h2>Project</h2>
            </div>
            <div className="card-body">
              <dl className="specs selectable">
                <dt>Folder</dt>
                <dd title={project.path}>{project.path}</dd>
                <dt>Project file</dt>
                <dd>
                  {plan?.manifest && !plan.manifest.exists ? 'offload.yml (created on first start)' : 'offload.yml'}
                </dd>
                {plan?.composeFile && (
                  <>
                    <dt>Compose file</dt>
                    <dd>{plan.composeFile}</dd>
                  </>
                )}
                <dt>Runs on</dt>
                <dd>
                  {host?.name} {!local && <span className="muted">({host?.sshTarget})</span>}
                </dd>
                {plan?.remoteDirectory && (
                  <>
                    <dt>{local ? 'Runs from' : 'Remote folder'}</dt>
                    <dd className="mono">{plan.remoteDirectory}</dd>
                  </>
                )}
                <dt>Added</dt>
                <dd>{new Date(project.addedAt).toLocaleString()}</dd>
              </dl>
            </div>
          </div>
          <div className="card">
            <div className="card-header">
              <ExternalLink size={15} />
              <h2>Port forwards</h2>
            </div>
            {plan?.forwards.length ? (
              <table>
                <thead>
                  <tr>
                    <th>Service</th>
                    <th>This computer</th>
                    <th>Host</th>
                  </tr>
                </thead>
                <tbody>
                  {plan.forwards.map((forward) => (
                    <tr key={forward.name}>
                      <td>{forward.service ?? forward.name}</td>
                      <td className="mono">localhost:{forward.localPort}</td>
                      <td className="mono">
                        {host?.name}:{forward.remotePort}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : (
              <div className="card-body muted">This project doesn’t publish any ports.</div>
            )}
          </div>
          {plan?.ignores?.length ? (
            <div className="card" style={{ gridColumn: '1 / -1' }}>
              <div className="card-header">
                <h2>Not synced</h2>
                <span className="muted">These paths stay on each side.</span>
              </div>
              <div className="card-body">
                {plan.ignores.map((ignore) => (
                  <span key={ignore} className="port">
                    {ignore}
                  </span>
                ))}
              </div>
            </div>
          ) : null}
          <div style={{ gridColumn: '1 / -1' }}>
            <button
              className="btn danger"
              disabled={busy}
              onClick={() => void removeProject(project, state === 'running').then((removed) => removed && navigate({ view: 'projects' }))}
            >
              <Trash2 size={14} /> Remove project
            </button>
          </div>
        </div>
      )}
    </div>
  )
}

// ---------------------------------------------------------------------------

/** Container table used by project and host pages, with inline logs. */
export function ContainerTable({
  containers,
  forwarded,
  hostId,
  empty,
  showProject
}: {
  containers: RuntimeContainer[]
  forwarded?: Map<number, number>
  hostId: string
  empty: string
  showProject?: boolean
}) {
  const [logsFor, setLogsFor] = useState<string | null>(null)
  const [source, setSource] = useState<string | null>(null)

  useEffect(() => {
    if (!logsFor) return
    let active: string | null = null
    void api.logs.followContainer(hostId, logsFor).then((key) => {
      active = key
      setSource(key)
    })
    return () => {
      setSource(null)
      if (active) void api.logs.stopFollowing(active)
    }
  }, [hostId, logsFor])

  if (!containers.length) {
    return (
      <div className="card">
        <EmptyState icon={<Boxes size={28} />} title="No containers">
          {empty}
        </EmptyState>
      </div>
    )
  }

  return (
    <>
      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Name</th>
              <th>Status</th>
              {showProject && <th>Project</th>}
              <th className="col-image">Image</th>
              <th>Ports</th>
              <th className="narrow">CPU</th>
              <th className="narrow">Memory</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {containers.map((container) => (
              <tr key={container.id}>
                <td title={`${container.name}\n${container.image}`}>
                  <div className="primary-text">{container.service || container.name}</div>
                  <div className="secondary-text mono">
                    {container.service ? container.name : container.id}
                  </div>
                </td>
                <td className="narrow">
                  <ContainerStatePill container={container} />
                  <div className="secondary-text status-text" title={container.status}>{container.status}</div>
                </td>
                {showProject && <td className="text-2 nowrap">{container.project || <span className="muted">–</span>}</td>}
                <td className="col-image mono text-2 truncate" style={{ maxWidth: 160 }} title={container.image}>
                  {container.image}
                </td>
                <td>
                  <Ports container={container} forwarded={forwarded} />
                </td>
                <td className="narrow num">{container.state === 'running' ? formatPercent(container.cpuPercent) : '–'}</td>
                <td className="narrow num">{container.state === 'running' ? formatBytes(container.memoryBytes) : '–'}</td>
                <td className="actions">
                  <button
                    className={`icon-btn ${logsFor === container.name ? 'active' : ''}`}
                    title="Logs"
                    aria-label="Logs"
                    onClick={() => setLogsFor((current) => (current === container.name ? null : container.name))}
                  >
                    <ScrollText size={15} />
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {logsFor && (
        <div className="card" style={{ marginTop: 16 }}>
          <div className="card-header">
            <ScrollText size={15} />
            <h2>
              Logs · <span className="mono">{logsFor}</span>
            </h2>
            <span className="grow" />
            <button className="btn sm ghost" onClick={() => setLogsFor(null)}>
              Close
            </button>
          </div>
          <div className="card-body">{source ? <LogViewer source={source} placeholder="Waiting for output…" /> : <div className="muted">Connecting…</div>}</div>
        </div>
      )}
    </>
  )
}
