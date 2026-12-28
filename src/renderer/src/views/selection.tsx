// Choosing which of a project's apps run on this computer, and in which
// environment, and turning them on and off while the project runs. The
// runtime keeps the choice per computer (offload.yml stays shared) and
// does the starting and stopping; this only shows and asks.

import { createContext, useCallback, useContext, useEffect, useState } from 'react'
import type { RuntimePlan, RuntimeSelection, RuntimeStatus } from '@shared/types'
import { api, cleanError, toast } from '../lib/store'
import { Spinner } from '../components/ui'

/** How often the state of a running project's apps is read. */
const STATUS_INTERVAL_MS = 5_000

export interface RunControls {
  selection: RuntimeSelection
  running: boolean
  /** Whether an app is chosen to run. */
  chosen(name: string): boolean
  /** A running project's state for an app, when known. */
  stateOf(name: string): string | undefined
  /** Why the running project's apps can't start, when an install failed. */
  problems: { service: string; problem: string }[]
  /** Whether an app is being started or stopped. */
  busy(name: string): boolean
  toggle(name: string): void
  choose(only: string[] | null): void
  setEnvironment(environment: string): void
}

const RunControlsContext = createContext<RunControls | null>(null)
export const RunControlsProvider = RunControlsContext.Provider
export const useRunControlsContext = (): RunControls | null => useContext(RunControlsContext)

/**
 * The run controls for a project folder, when its offload.yml exists and
 * lists services. Returns null otherwise.
 */
export function useRunControls(path: string, plan: RuntimePlan, running: boolean): RunControls | null {
  const [selection, setSelection] = useState(plan.selection)
  const [status, setStatus] = useState<RuntimeStatus>()
  const [pending, setPending] = useState<Set<string>>(new Set())
  useEffect(() => setSelection(plan.selection), [plan.selection])

  const refresh = useCallback(async () => {
    try {
      setStatus(await api.projects.status(path))
    } catch {
      // A status that can't be read leaves the last one shown.
    }
  }, [path])
  useEffect(() => {
    if (!running || !selection) {
      setStatus(undefined)
      return
    }
    let timer: ReturnType<typeof setTimeout> | undefined
    let stopped = false
    // Each read waits for the last one, which can be slow, and for the window to show.
    const read = async (): Promise<void> => {
      if (!document.hidden) await refresh()
      if (!stopped) timer = setTimeout(() => void read(), STATUS_INTERVAL_MS)
    }
    void read()
    return () => {
      stopped = true
      clearTimeout(timer)
    }
  }, [running, selection, refresh])

  if (!selection || !plan.manifest?.exists || selection.names.length === 0) return null

  const save = async (choice: { only?: string[] | null; environment?: string }): Promise<void> => {
    try {
      setSelection(await api.projects.select(path, choice))
    } catch (e) {
      toast('error', 'Couldn’t save what runs', cleanError(e))
    }
  }
  const stateOf = (name: string): string | undefined => status?.items.find((item) => item.name === name)?.state
  const chosen = (name: string): boolean => selection.chosen.includes(name)

  const problems: { service: string; problem: string }[] = []
  for (const item of status?.items ?? []) {
    const service = item.service ?? item.name
    if (item.problem && !problems.some((entry) => entry.service === service)) problems.push({ service, problem: item.problem })
  }

  return {
    selection,
    running,
    chosen,
    stateOf,
    problems,
    busy: (name) => pending.has(name),
    toggle: (name) => {
      if (!running) {
        const next = chosen(name) ? selection.chosen.filter((item) => item !== name) : [...selection.chosen, name]
        void save({ only: next.length === selection.names.length ? null : next, environment: selection.environment })
        return
      }
      const start = !(stateOf(name) === 'running' || stateOf(name) === 'starting')
      setPending((set) => new Set(set).add(name))
      api.projects
        .control(path, name, start)
        .then(async () => {
          await refresh()
          setSelection(await api.projects.select(path, {}))
        })
        .catch((e) => toast('error', `Couldn’t ${start ? 'start' : 'stop'} ${name}`, cleanError(e)))
        .finally(() =>
          setPending((set) => {
            const next = new Set(set)
            next.delete(name)
            return next
          })
        )
    },
    choose: (only) => void save({ only, environment: selection.environment }),
    setEnvironment: (environment) => void save({ environment })
  }
}

/** The environment picker and what runs, above the services. */
export function RunHeader({ controls }: { controls: RunControls }) {
  const { selection, running } = controls
  const count = selection.chosen.length
  return (
    <>
      {running &&
        controls.problems.map(({ service, problem }) => (
          <div key={service} className="run-problem" role="alert">
            <strong>{service}’s install failed, so its apps can’t start.</strong> It retries on its own: fix the cause (such as a registry login),
            and it starts. It ended with:
            <pre>{problem}</pre>
          </div>
        ))}
      <div className="run-header">
      <span className="text-2">
        {running ? 'Turn apps on and off while it runs.' : count === selection.names.length ? 'Everything runs.' : `${count} of ${selection.names.length} run on this computer.`}
      </span>
      <span className="grow" />
      {!running && (
        <>
          <button className="link-btn" onClick={() => controls.choose(null)} disabled={count === selection.names.length}>
            All
          </button>
          <button className="link-btn" onClick={() => controls.choose([])} disabled={count === 0}>
            None
          </button>
        </>
      )}
      {selection.environments.length > 0 && (
        <label className="run-environment" title={running ? 'Applies the next time the project starts' : 'Passed to the apps as OFFLOAD_ENVIRONMENT'}>
          Environment
          <select value={selection.environment} onChange={(event) => controls.setEnvironment(event.target.value)}>
            {selection.environments.map((name) => (
              <option key={name} value={name}>
                {name}
              </option>
            ))}
          </select>
        </label>
      )}
      </div>
    </>
  )
}

const STATE_TITLES: Record<string, string> = { running: 'Running', starting: 'Starting', stopped: 'Stopped', exited: 'Exited', failed: 'Install failed' }

/**
 * An on/off switch: before a project starts, it chooses whether the app runs
 * here; while it runs, it starts and stops the app and shows its state.
 */
export function RunToggle({ name }: { name: string }) {
  const controls = useRunControlsContext()
  if (!controls) return null
  if (!controls.running) {
    const chosen = controls.chosen(name)
    return (
      <span className="run-switch-wrap">
        <button
          className={`run-switch chosen ${chosen ? 'on' : ''}`}
          role="switch"
          aria-checked={chosen}
          aria-label={`Run ${name}`}
          onClick={() => controls.toggle(name)}
          title={chosen ? `${name} runs on this computer` : `${name} doesn’t run`}
        >
          <span className="run-knob" />
        </button>
      </span>
    )
  }
  const state = controls.stateOf(name)
  const on = state === 'running' || state === 'starting'
  return (
    <span className="run-switch-wrap">
      <button
        className={`run-switch ${on ? 'on' : ''}`}
        role="switch"
        aria-checked={on}
        aria-label={`${on ? 'Stop' : 'Start'} ${name}`}
        disabled={controls.busy(name) || state === undefined}
        onClick={() => controls.toggle(name)}
        title={on ? `Stop ${name}` : `Start ${name}`}
      >
        <span className="run-knob" />
      </button>
      {controls.busy(name) ? <Spinner size={11} /> : state && <span className={`run-state ${state}`}>{STATE_TITLES[state] ?? state}</span>}
    </span>
  )
}

/** Says when an app doesn't have the chosen environment, and runs its own default instead. */
export function RunEnvironmentNote({ name }: { name: string }) {
  const controls = useRunControlsContext()
  const environment = controls?.selection.environment
  const supports = controls?.selection.supports?.[name]
  if (!environment || !supports || supports.includes(environment)) return null
  return (
    <span className="tag warn" title={`${name} has no ${environment} environment, so it runs its default. It has ${supports.join(', ')}.`}>
      No {environment}
    </span>
  )
}

/** The arguments an app's command takes in the chosen environment, if any. */
export function useEnvironmentArgs(environments: Record<string, string> | undefined): string {
  const environment = useRunControlsContext()?.selection.environment
  return (environment && environments?.[environment]) || ''
}
