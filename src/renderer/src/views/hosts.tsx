import { useEffect, useMemo, useState } from 'react'
import { Activity, ArrowDown, ArrowUp, Boxes, Clock, Cpu, FolderGit2, Gauge, HardDrive, Laptop, MemoryStick, Pencil, Plus, RefreshCw, Server, Trash2, Wifi } from 'lucide-react'
import type { Host, HostConnectionInput, HostStatus, RuntimeContainer, SshConfigHost, UpdateHostInput } from '@shared/types'
import { formatBytes, formatPercent, formatRelative, formatUptime, percentOf } from '@shared/format'
import { AUTO_ROUTE, MAX_CONNECTIONS, aliasFor, connectionInUse, formatPort, hostInputProblem, isLocalHost, isValidSshTarget } from '@shared/logic'
import { api, attempt, navigate, openDialog, toast, useStore } from '../lib/store'
import { Banner, EmptyState, HealthPill, Meter, Modal, Spinner } from '../components/ui'
import { PowerCard, useHostPower } from './power'
import { ContainerTable } from './projects'

function HostCard({ host }: { host: Host }) {
  const status = useStore((s) => s.hosts[host.id])
  const projectCount = useStore((s) => s.app.projects.filter((p) => p.hostId === host.id).length)
  const info = status?.info
  const running = info?.containers.filter((c) => c.state === 'running').length ?? 0

  return (
    <div className="card host-card" onClick={() => navigate({ view: 'host', id: host.id })} role="button" tabIndex={0} onKeyDown={(e) => e.key === 'Enter' && navigate({ view: 'host', id: host.id })}>
      <div className="top">
        <div className="avatar">{isLocalHost(host) ? <Laptop size={19} /> : <Server size={19} />}</div>
        <div style={{ flex: 1, minWidth: 0 }}>
          <div className="name truncate">{host.name}</div>
          <div className="meta truncate">
            {info ? `${info.os} · ${info.arch}` : isLocalHost(host) ? 'This computer' : connectionInUse(host).sshTarget}
            {host.connections.length > 1 && ` · ${connectionInUse(host).name}`}
          </div>
        </div>
        <HealthPill health={status?.health ?? 'unknown'} />
      </div>

      {info ? (
        <div className="meters">
          <Meter label="CPU" value={formatPercent(info.cpu.usagePercent)} percent={info.cpu.usagePercent} detail={`${info.cpu.cores} cores`} />
          <Meter
            label="Memory"
            value={formatBytes(info.memory.usedBytes)}
            percent={percentOf(info.memory.usedBytes, info.memory.totalBytes)}
            detail={`${formatBytes(info.memory.usedBytes)} of ${formatBytes(info.memory.totalBytes)}`}
          />
          <Meter
            label="Disk"
            value={`${formatBytes(info.disk.availableBytes)} free`}
            percent={percentOf(info.disk.usedBytes, info.disk.totalBytes)}
            detail={`${formatBytes(info.disk.usedBytes)} of ${formatBytes(info.disk.totalBytes)} used`}
          />
        </div>
      ) : (
        <div className="meters">
          {[0, 1, 2].map((i) => (
            <div key={i} className="meter">
              <div className="skeleton" style={{ width: '60%' }} />
              <div className="skeleton" style={{ height: 6 }} />
            </div>
          ))}
        </div>
      )}

      {status?.health === 'offline' && <div className="muted truncate" title={status.error}>{status.error}</div>}
      {status?.health === 'degraded' && status.notice && <div className="truncate" style={{ color: 'var(--amber)' }} title={status.notice}>{status.notice}</div>}

      <div className="foot">
        <span title="Containers running / total">
          <Boxes size={13} /> {running}/{info?.containers.length ?? 0}
        </span>
        <span>
          <FolderGit2 size={13} /> {projectCount} {projectCount === 1 ? 'project' : 'projects'}
        </span>
        {info && (
          <span title="Response time over SSH">
            <Wifi size={13} /> {info.connectMs} ms
          </span>
        )}
        <span style={{ marginLeft: 'auto' }} className="muted">
          {status?.refreshing ? <Spinner size={12} /> : formatRelative(status?.updatedAt)}
        </span>
      </div>
    </div>
  )
}

export function HostsView() {
  const hosts = useStore((s) => s.app.hosts)
  const query = useStore((s) => s.query.toLowerCase())
  const visible = hosts.filter((h) => !query || h.name.toLowerCase().includes(query) || h.connections.some((c) => c.sshTarget.toLowerCase().includes(query) || c.name.toLowerCase().includes(query)))

  return (
    <div className="page">
      <div className="page-header">
        <div className="grow">
          <h1>Hosts</h1>
          <p>Machines that run your projects: this computer, or any machine Elsehost reaches with your existing SSH setup.</p>
        </div>
        <div className="buttons">
          <button className="btn primary" onClick={() => openDialog({ kind: 'add-host' })}>
            <Plus size={15} /> Add host
          </button>
        </div>
      </div>
      {hosts.length === 0 ? (
        <div className="card">
          <EmptyState
            icon={<Server size={28} />}
            title="No hosts yet"
            action={
              <button className="btn primary" onClick={() => openDialog({ kind: 'add-host' })}>
                <Plus size={15} /> Add host
              </button>
            }
          >
            Add a home server, a spare PC, or a cloud VM that you can reach with SSH and that runs Docker.
          </EmptyState>
        </div>
      ) : (
        <div className="grid hosts">
          {visible.map((host) => (
            <HostCard key={host.id} host={host} />
          ))}
          {!query && (
            <button className="card host-card add" onClick={() => openDialog({ kind: 'add-host' })}>
              <Plus size={22} />
              Add host
            </button>
          )}
        </div>
      )}
    </div>
  )
}

// ---------------------------------------------------------------------------

function filterContainers(containers: RuntimeContainer[], query: string): RuntimeContainer[] {
  if (!query) return containers
  return containers.filter((c) =>
    [c.name, c.image, c.project ?? '', c.service ?? '', c.state, ...c.ports.map(formatPort)].some((v) => v.toLowerCase().includes(query))
  )
}

function Stats({ status }: { status: HostStatus }) {
  const info = status.info!
  const memPercent = percentOf(info.memory.usedBytes, info.memory.totalBytes)
  const diskPercent = percentOf(info.disk.usedBytes, info.disk.totalBytes)
  return (
    <div className="grid cols-4" style={{ marginBottom: 20 }}>
      <div className="card stat">
        <div className="label">
          <Cpu size={14} /> CPU
        </div>
        <div className="big">{formatPercent(info.cpu.usagePercent)}</div>
        <div className="sub">
          {info.cpu.cores} cores · load {info.cpu.load1.toFixed(2)} / {info.cpu.load5.toFixed(2)} / {info.cpu.load15.toFixed(2)}
        </div>
        <Meter label="" value="" percent={info.cpu.usagePercent} />
      </div>
      <div className="card stat">
        <div className="label">
          <MemoryStick size={14} /> Memory
        </div>
        <div className="big">{formatBytes(info.memory.usedBytes)}</div>
        <div className="sub">of {formatBytes(info.memory.totalBytes)} · {formatBytes(info.memory.availableBytes)} available</div>
        <Meter label="" value="" percent={memPercent} />
      </div>
      <div className="card stat">
        <div className="label">
          <HardDrive size={14} /> Disk
        </div>
        <div className="big">{formatBytes(info.disk.availableBytes)}</div>
        <div className="sub">free of {formatBytes(info.disk.totalBytes)}</div>
        <Meter label="" value="" percent={diskPercent} />
      </div>
      <div className="card stat">
        <div className="label">
          <Activity size={14} /> Connection
        </div>
        <div className="big">{info.connectMs} ms</div>
        <div className="sub">to respond · full check {(info.totalMs / 1000).toFixed(1)} s</div>
        <Meter label="" value="" percent={Math.min(100, (info.connectMs / 3000) * 100)} />
      </div>
    </div>
  )
}

export function HostDetail({ id }: { id: string }) {
  const host = useStore((s) => s.app.hosts.find((h) => h.id === id))
  const status = useStore((s) => s.hosts[id])
  const projects = useStore((s) => s.app.projects)
  const query = useStore((s) => s.query.toLowerCase())
  const [runningOnly, setRunningOnly] = useState(false)
  const [renaming, setRenaming] = useState(false)
  const { power, reload: reloadPower } = useHostPower(host, status?.health)
  const info = status?.info

  const containers = useMemo(() => {
    const all = filterContainers(info?.containers ?? [], query)
    return runningOnly ? all.filter((c) => c.state === 'running') : all
  }, [info, query, runningOnly])

  if (!host) {
    return (
      <div className="page">
        <EmptyState icon={<Server size={28} />} title="Host not found" action={<button className="btn" onClick={() => navigate({ view: 'hosts' })}>Back to hosts</button>} />
      </div>
    )
  }

  const hostProjects = projects.filter((p) => p.hostId === host.id)

  const remove = async (): Promise<void> => {
    if (hostProjects.length) {
      toast('info', 'This host has projects', 'Remove its projects first, or move them to another host.')
      return
    }
    if (!window.confirm(`Remove ${host.name} from Elsehost? Nothing on the host is changed.`)) return
    const ok = await attempt('Couldn’t remove the host', async () => {
      await api.hosts.remove(host.id)
      return true
    })
    if (ok) navigate({ view: 'hosts' })
  }

  return (
    <div className="page">
      <div className="crumbs">
        <button onClick={() => navigate({ view: 'hosts' })}>Hosts</button>
        <span>/</span>
        <span>{host.name}</span>
      </div>
      <div className="page-header">
        <div className="grow">
          <h1>
            {host.name} <HealthPill health={status?.health ?? 'unknown'} />
          </h1>
          <p>
            {host.connections.length > 1 && <ConnectionSwitch host={host} />}
            {isLocalHost(host) ? <span>Docker on this computer</span> : <span className="mono selectable">{connectionInUse(host).sshTarget}</span>}
            {info && <> · {info.hostname} · updated {formatRelative(status?.updatedAt)}</>}
          </p>
        </div>
        <div className="buttons">
          <button className="btn" onClick={() => void api.hosts.refresh(host.id)} disabled={status?.refreshing}>
            <RefreshCw size={14} className={status?.refreshing ? 'spin' : ''} /> Refresh
          </button>
          <button className="btn" onClick={() => openDialog({ kind: 'add-project', hostId: host.id })}>
            <Plus size={15} /> Add project
          </button>
          <button className="icon-btn" title="Edit" aria-label="Edit" onClick={() => setRenaming(true)}>
            <Pencil size={15} />
          </button>
          <button className="icon-btn danger" title="Remove" aria-label="Remove" onClick={() => void remove()}>
            <Trash2 size={15} />
          </button>
        </div>
      </div>

      {renaming && <EditHostDialog host={host} onClose={() => setRenaming(false)} />}

      {status?.health === 'offline' && (
        <Banner kind={power?.settings.on ? 'info' : 'error'} title={power?.settings.on ? 'This host is off, or can’t be reached' : 'Can’t reach this host'}>
          {status.error}
        </Banner>
      )}
      {status?.health === 'degraded' && status.notice && <Banner kind="warning">{status.notice}</Banner>}

      {!isLocalHost(host) && <PowerCard key={host.id} host={host} health={status?.health ?? 'unknown'} power={power} onChanged={reloadPower} />}

      {!info && status?.health !== 'offline' && (
        <div className="card">
          <EmptyState icon={<Spinner size={26} />} title={`Connecting to ${host.name}…`}>
            Reading specs, resource usage, and containers.
          </EmptyState>
        </div>
      )}

      {info && status && (
        <>
          <Stats status={status} />

          <div className="grid cols-2" style={{ marginBottom: 20 }}>
            <div className="card">
              <div className="card-header">
                <Server size={15} />
                <h2>System</h2>
              </div>
              <div className="card-body">
                <dl className="specs selectable">
                  <dt>Operating system</dt>
                  <dd>{info.os}</dd>
                  <dt>Kernel</dt>
                  <dd>{info.kernel}</dd>
                  <dt>Architecture</dt>
                  <dd>{info.arch}</dd>
                  <dt>Processor</dt>
                  <dd title={info.cpu.model}>
                    {info.cpu.model || 'Unknown'} · {info.cpu.cores} cores
                  </dd>
                  {info.gpus.map((gpu) => (
                    <div key={gpu.name} style={{ display: 'contents' }}>
                      <dt>GPU</dt>
                      <dd>
                        {gpu.name} · {formatBytes(gpu.memoryTotalBytes)} · {formatPercent(gpu.usagePercent)} in use
                      </dd>
                    </div>
                  ))}
                  <dt>Uptime</dt>
                  <dd>
                    <Clock size={12} style={{ verticalAlign: -1 }} /> {formatUptime(info.uptimeSeconds)}
                  </dd>
                </dl>
              </div>
            </div>
            <div className="card">
              <div className="card-header">
                <Gauge size={15} />
                <h2>Docker</h2>
              </div>
              <div className="card-body">
                <dl className="specs selectable">
                  <dt>Engine</dt>
                  <dd>{info.docker.available ? `Docker ${info.docker.version}` : <span style={{ color: 'var(--red)' }}>{info.docker.error}</span>}</dd>
                  <dt>Containers</dt>
                  <dd>
                    {info.containers.filter((c) => c.state === 'running').length} running · {info.containers.length} total
                  </dd>
                  <dt>Published ports</dt>
                  <dd>
                    {info.containers.flatMap((c) => c.ports.filter((p) => p.hostPort && c.state === 'running')).length || 'None'}
                  </dd>
                  <dt>Projects here</dt>
                  <dd>
                    {hostProjects.length
                      ? hostProjects.map((p, i) => (
                          <span key={p.id}>
                            {i > 0 && ', '}
                            <a onClick={() => navigate({ view: 'project', id: p.id })}>{p.name}</a>
                          </span>
                        ))
                      : 'None yet'}
                  </dd>
                </dl>
              </div>
            </div>
          </div>

          <div className="toolbar">
            <h2 style={{ margin: 0, fontSize: 15 }}>Containers</h2>
            <span className="grow" />
            <label className="toggle">
              <input type="checkbox" checked={runningOnly} onChange={(e) => setRunningOnly(e.target.checked)} />
              Only running
            </label>
          </div>
          <ContainerTable containers={containers} hostId={host.id} showProject empty={query ? `No containers match “${query}”.` : 'This host has no containers.'} />
        </>
      )}
    </div>
  )
}

const CHECK_FAILED = new Set(['fail', 'error'])

/** Changes a host's name, the ways to reach it, and which one it uses. */
function EditHostDialog({ host, onClose }: { host: Host; onClose: () => void }) {
  const allHosts = useStore((s) => s.app.hosts)
  const others = useMemo(() => allHosts.filter((h) => h.id !== host.id), [allHosts, host.id])
  const [name, setName] = useState(host.name)
  const [connections, setConnections] = useState<HostConnectionInput[]>(host.connections)
  const [route, setRoute] = useState(host.route)
  const [suggestions, setSuggestions] = useState<SshConfigHost[]>([])
  const [checks, setChecks] = useState<Record<string, 'checking' | { ok: boolean; message: string }>>({})
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    void api.hosts.sshConfigHosts().then(setSuggestions)
  }, [])

  const local = isLocalHost(host)
  const input: UpdateHostInput = { name, connections, route }
  // This computer has nothing to edit but its name.
  const problem = local ? (!name.trim() || name.trim().length > 64 ? 'Enter a name of up to 64 characters.' : undefined) : hostInputProblem(input, others)
  const change = (id: string, patch: Partial<HostConnectionInput>): void => {
    setConnections((list) => list.map((c) => (c.id === id ? { ...c, ...patch } : c)))
    if (patch.sshTarget !== undefined) setChecks(({ [id]: _, ...rest }) => rest)
  }
  const move = (index: number, by: number): void =>
    setConnections((list) => {
      const next = [...list]
      const [item] = next.splice(index, 1)
      next.splice(index + by, 0, item!)
      return next
    })
  const remove = (id: string): void => {
    setConnections((list) => list.filter((c) => c.id !== id))
    if (route === id) setRoute(AUTO_ROUTE)
  }
  const add = (): void => {
    const used = new Set(connections.map((c) => c.name.toLowerCase()))
    const label = ['LAN', 'Remote', 'VPN'].find((n) => !used.has(n.toLowerCase())) ?? `Connection ${connections.length + 1}`
    setConnections((list) => [...list, { id: crypto.randomUUID(), name: label, sshTarget: '' }])
  }
  const check = async (connection: HostConnectionInput): Promise<void> => {
    setChecks((c) => ({ ...c, [connection.id]: 'checking' }))
    try {
      const report = await api.hosts.check(connection.sshTarget)
      const failed = report.checks.find((c) => CHECK_FAILED.has(c.status))
      setChecks((c) => ({ ...c, [connection.id]: { ok: report.ok, message: report.ok ? 'Reachable, and Docker works.' : (failed?.detail ?? 'It can’t be used.') } }))
    } catch (error) {
      setChecks((c) => ({ ...c, [connection.id]: { ok: false, message: error instanceof Error ? error.message : String(error) } }))
    }
  }
  const save = async (): Promise<void> => {
    setSaving(true)
    const ok = await attempt('Couldn’t save the host', async () => {
      await api.hosts.update(host.id, { name: name.trim(), connections, route })
      return true
    })
    setSaving(false)
    if (ok) onClose()
  }

  return (
    <Modal
      title="Edit host"
      subtitle={local ? 'How Elsehost shows this computer.' : 'How Elsehost shows the host, and the ways to reach it.'}
      wide={!local}
      onClose={onClose}
      footer={
        <>
          <span className="grow muted" style={{ fontSize: 12 }}>
            {problem}
          </span>
          <button className="btn" onClick={onClose}>
            Cancel
          </button>
          <button className="btn primary" disabled={Boolean(problem) || saving} onClick={() => void save()}>
            {saving ? <Spinner /> : null} Save
          </button>
        </>
      }
    >
      <div className="field">
        <label htmlFor="host-name">Name</label>
        <input id="host-name" className="input" value={name} maxLength={64} onChange={(e) => setName(e.target.value)} />
      </div>

      {!local && (
      <div className="field">
        <label>Connections</label>
        <span className="hint">
          Ways to reach this host over SSH, such as over your local network and over the internet. Each is an alias from your SSH config or
          user@host.
        </span>
        <datalist id="ssh-aliases">
          {suggestions.map((s) => (
            <option key={s.alias} value={s.alias}>
              {s.hostName}
            </option>
          ))}
        </datalist>
        <div className="connection-list">
          {connections.map((connection, index) => {
            const result = checks[connection.id]
            return (
              <div key={connection.id} className="connection-row">
                <input
                  className="input connection-name"
                  aria-label="Connection name"
                  value={connection.name}
                  maxLength={32}
                  onChange={(e) => change(connection.id, { name: e.target.value })}
                />
                <input
                  className={`input mono grow ${connection.sshTarget && !isValidSshTarget(connection.sshTarget) ? 'invalid' : ''}`}
                  aria-label="SSH host"
                  placeholder="homelab-lan or user@192.168.1.20"
                  list="ssh-aliases"
                  spellCheck={false}
                  autoCapitalize="off"
                  value={connection.sshTarget}
                  onChange={(e) => change(connection.id, { sshTarget: e.target.value.trim() })}
                />
                <button
                  className="btn"
                  disabled={!isValidSshTarget(connection.sshTarget) || result === 'checking'}
                  onClick={() => void check(connection)}
                  title="Check that this connection reaches the host"
                >
                  {result === 'checking' ? <Spinner /> : <Wifi size={14} />} Check
                </button>
                <button className="icon-btn" title="Move up" aria-label="Move up" disabled={index === 0} onClick={() => move(index, -1)}>
                  <ArrowUp size={14} />
                </button>
                <button className="icon-btn" title="Move down" aria-label="Move down" disabled={index === connections.length - 1} onClick={() => move(index, 1)}>
                  <ArrowDown size={14} />
                </button>
                <button className="icon-btn danger" title="Remove" aria-label="Remove" disabled={connections.length === 1} onClick={() => remove(connection.id)}>
                  <Trash2 size={14} />
                </button>
                {result && result !== 'checking' && <div className={`connection-check ${result.ok ? 'ok' : 'failed'}`}>{result.message}</div>}
              </div>
            )
          })}
        </div>
        <div>
          <button className="btn" disabled={connections.length >= MAX_CONNECTIONS} onClick={add}>
            <Plus size={14} /> Add connection
          </button>
        </div>
      </div>
      )}

      {!local && connections.length > 1 && (
        <div className="field">
          <label htmlFor="host-route">Use</label>
          <select id="host-route" className="select" value={route} onChange={(e) => setRoute(e.target.value)}>
            <option value={AUTO_ROUTE}>Automatically: the first that answers, in this order</option>
            {connections.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name || c.sshTarget}
              </option>
            ))}
          </select>
          <span className="hint">
            Put the fastest first, such as your local network. Projects reach the host through the SSH alias{' '}
            <span className="mono">{host.alias ?? aliasFor(name || host.name, new Set(others.flatMap((h) => (h.alias ? [h.alias] : []))))}</span>, which Elsehost
            points at the connection in use (in ~/.elsehost/ssh/config, which it includes from ~/.ssh/config). Switching keeps running projects and their ports
            open.
            {!host.alias && ' Projects that run now move to it the next time they start.'}
          </span>
        </div>
      )}
    </Modal>
  )
}

/** Shows the connection a host uses, and switches it. */
function ConnectionSwitch({ host }: { host: Host }) {
  const [busy, setBusy] = useState(false)
  const inUse = connectionInUse(host)
  const choose = async (route: string): Promise<void> => {
    setBusy(true)
    await attempt('Couldn’t switch connections', () => api.hosts.setRoute(host.id, route))
    setBusy(false)
  }
  return (
    <span className="connection-switch">
      <select className="select" value={host.route} disabled={busy} onChange={(e) => void choose(e.target.value)} aria-label="Connection">
        <option value={AUTO_ROUTE}>Automatic ({inUse.name})</option>
        {host.connections.map((c) => (
          <option key={c.id} value={c.id}>
            {c.name}
          </option>
        ))}
      </select>
      {busy && <Spinner size={12} />}
    </span>
  )
}

// ---------------------------------------------------------------------------

export function ContainersView() {
  const hosts = useStore((s) => s.app.hosts)
  const statuses = useStore((s) => s.hosts)
  const query = useStore((s) => s.query.toLowerCase())
  const [runningOnly, setRunningOnly] = useState(true)

  return (
    <div className="page">
      <div className="page-header">
        <div className="grow">
          <h1>Containers</h1>
          <p>Every container on every host, with ports and live usage.</p>
        </div>
        <div className="buttons">
          <label className="toggle">
            <input type="checkbox" checked={runningOnly} onChange={(e) => setRunningOnly(e.target.checked)} />
            Only running
          </label>
        </div>
      </div>
      {hosts.length === 0 && (
        <div className="card">
          <EmptyState icon={<Boxes size={28} />} title="No hosts yet" action={<button className="btn primary" onClick={() => openDialog({ kind: 'add-host' })}><Plus size={15} /> Add host</button>}>
            Containers appear here once you add a host.
          </EmptyState>
        </div>
      )}
      {hosts.map((host) => {
        const status = statuses[host.id]
        let containers = filterContainers(status?.info?.containers ?? [], query)
        if (runningOnly) containers = containers.filter((c) => c.state === 'running')
        return (
          <section key={host.id} style={{ marginBottom: 26 }}>
            <div className="toolbar">
              <h2 style={{ margin: 0, fontSize: 15, display: 'flex', alignItems: 'center', gap: 10 }}>
                <a onClick={() => navigate({ view: 'host', id: host.id })}>{host.name}</a>
                <HealthPill health={status?.health ?? 'unknown'} />
              </h2>
            </div>
            {status?.health === 'offline' ? (
              <Banner kind="error">{status.error}</Banner>
            ) : !status?.info ? (
              <div className="card card-body muted">
                <Spinner /> Loading…
              </div>
            ) : (
              <ContainerTable containers={containers} hostId={host.id} showProject empty={query ? `No containers match “${query}”.` : runningOnly ? 'No running containers.' : 'No containers.'} />
            )}
          </section>
        )
      })}
    </div>
  )
}
