// Types shared by the main process, preload, and renderer.
//
// The "Runtime" types mirror the JSON printed by the offload runtime
// (`offload inspect --json`, `offload doctor --json`,
// `offload up --dry-run --json`). The runtime treats those field names as a
// contract, so these types only ever gain optional fields.

// ---------------------------------------------------------------------------
// Runtime JSON
// ---------------------------------------------------------------------------

export interface RuntimePort {
  hostIp?: string
  hostPort?: number
  containerPort: number
  protocol: string
}

export interface RuntimeContainer {
  id: string
  name: string
  image: string
  state: string
  status: string
  project?: string
  service?: string
  ports: RuntimePort[]
  cpuPercent: number
  memoryBytes: number
}

export interface RuntimeUsage {
  totalBytes: number
  usedBytes: number
  availableBytes: number
}

export interface RuntimeHostInfo {
  server: string
  collectedAt: string
  connectMs: number
  totalMs: number
  hostname: string
  os: string
  kernel: string
  arch: string
  uptimeSeconds: number
  cpu: {
    model: string
    cores: number
    usagePercent: number
    load1: number
    load5: number
    load15: number
  }
  memory: RuntimeUsage
  disk: RuntimeUsage
  gpus: { name: string; memoryTotalBytes: number; memoryUsedBytes: number; usagePercent: number }[]
  docker: { available: boolean; version: string; error?: string }
  containers: RuntimeContainer[]
}

export type CheckStatus = 'ok' | 'warning' | 'error'

export interface RuntimeCheck {
  name: string
  status: CheckStatus
  detail: string
  fix?: string
}

export interface RuntimeReport {
  server: string
  ok: boolean
  checks: RuntimeCheck[]
}

export interface RuntimeForward {
  name: string
  service?: string
  localPort: number
  remotePort: number
  url?: string
}

export type RuntimeStepLevel = 'info' | 'found' | 'skip' | 'warn'

export interface RuntimeStep {
  level: RuntimeStepLevel
  message: string
}

export interface RuntimeDetectedApp {
  name: string
  path: string
  language: string
  framework?: string
  version?: string
  image?: string
  dockerfile?: string
  workingDir: string
  install?: string
  installDir?: string
  packageManager?: string
  command: string
  port?: number
  localPort?: number
  env?: Record<string, string>
  confidence: 'high' | 'medium' | 'low'
  reasons: string[]
  ignores?: string[]
  uses?: string[]
}

export interface RuntimeDetectedService {
  name: string
  kind: 'postgres' | 'mysql' | 'redis' | 'mongo' | (string & {})
  reason: string
  envVars: string[]
  image?: string
  localPort?: number
}

/** offload.config.yml, as JSON. Every field is optional. */
export interface ProjectConfig {
  version: number
  source?: 'auto' | 'compose' | 'detect'
  detect?: boolean
  apps?: Record<string, AppConfig>
  services?: Record<string, ServiceConfig>
  ignore?: string[]
}

export interface AppConfig {
  enabled?: boolean
  path?: string
  image?: string
  dockerfile?: string
  workingDir?: string
  install?: string
  command?: string
  port?: number
  localPort?: number
  env?: Record<string, string>
  uses?: string[]
}

export interface ServiceConfig {
  enabled?: boolean
  kind?: string
  image?: string
  localPort?: number
}

export interface RuntimeDetection {
  composeFile?: string
  configFile?: string
  config?: ProjectConfig
  workspace?: { tool: string; packageManager: string }
  apps: RuntimeDetectedApp[]
  services: RuntimeDetectedService[]
  steps: RuntimeStep[]
  notes: string[]
  ports: Record<string, number>
}

/** The output of "offload detect --json". */
export interface RuntimeDetectResult {
  directory: string
  strategy: 'compose' | 'detect'
  detection?: RuntimeDetection
  compose?: string
  error?: string
}

export interface RuntimePlan {
  server: string
  source: 'generated' | 'existing'
  /** How the project runs (runtime 0.20 and later). */
  strategy?: 'compose' | 'detect' | 'existing'
  /** Whether offload.yml is kept up to date by the runtime. */
  managed?: boolean
  /** What was detected, for projects without their own Compose file. */
  detection?: RuntimeDetection
  composeFile?: string
  remoteDirectory?: string
  ignores?: string[]
  forwards: RuntimeForward[]
  warnings: string[]
  running: boolean
  projectFile?: string
  report?: RuntimeReport
}

// ---------------------------------------------------------------------------
// Persisted app state
// ---------------------------------------------------------------------------

export interface Host {
  id: string
  /** Display name, defaulting to the SSH target. */
  name: string
  /** What's passed to ssh: a ~/.ssh/config alias or user@host. */
  sshTarget: string
  addedAt: string
}

export interface Project {
  id: string
  name: string
  /** Absolute path to the project folder on this computer. */
  path: string
  hostId: string
  addedAt: string
  lastStartedAt?: string
}

export type ThemePreference = 'system' | 'light' | 'dark'

export interface Settings {
  theme: ThemePreference
  /** How often to refresh host stats while the window is visible. */
  pollIntervalSeconds: number
  /** Overrides automatic discovery of the offload runtime binary. */
  runtimePath?: string
  /** Host shown in the status bar. */
  statusBarHostId?: string
}

export interface AppState {
  version: 1
  hosts: Host[]
  projects: Project[]
  settings: Settings
}

// ---------------------------------------------------------------------------
// Live status (not persisted)
// ---------------------------------------------------------------------------

export type HostHealth = 'unknown' | 'connecting' | 'healthy' | 'degraded' | 'offline'

export interface HostStatus {
  hostId: string
  health: HostHealth
  info?: RuntimeHostInfo
  error?: string
  /** Why the host is degraded, if it is. */
  notice?: string
  updatedAt?: string
  refreshing: boolean
}

export type ProjectRunState = 'stopped' | 'starting' | 'running' | 'stopping' | 'error'

export interface ProjectStatus {
  projectId: string
  state: ProjectRunState
  plan?: RuntimePlan
  error?: string
}

export type LogStream = 'stdout' | 'stderr' | 'system'

export interface LogLine {
  /** A project ID for activity logs, or a container key for container logs. */
  source: string
  stream: LogStream
  text: string
  at: number
}

export interface LiveSnapshot {
  hosts: HostStatus[]
  projects: ProjectStatus[]
}

export interface SshConfigHost {
  alias: string
  hostName?: string
  user?: string
}

export interface RuntimeInfo {
  path?: string
  version?: string
  error?: string
}

// ---------------------------------------------------------------------------
// Renderer API (exposed by the preload script as window.elsehost)
// ---------------------------------------------------------------------------

export interface AddHostInput {
  sshTarget: string
  name?: string
}

export interface AddProjectInput {
  path: string
  hostId: string
  name?: string
}

export type Unsubscribe = () => void

export interface ElsehostApi {
  platform: 'darwin' | 'win32' | 'linux' | (string & {})
  getState(): Promise<AppState>
  getLive(): Promise<LiveSnapshot>
  getRuntimeInfo(): Promise<RuntimeInfo>
  getAppVersion(): Promise<string>

  hosts: {
    sshConfigHosts(): Promise<SshConfigHost[]>
    check(sshTarget: string): Promise<RuntimeReport>
    add(input: AddHostInput): Promise<Host>
    rename(id: string, name: string): Promise<void>
    remove(id: string): Promise<void>
    refresh(id: string): Promise<void>
  }

  projects: {
    chooseFolder(): Promise<string | null>
    preview(path: string, hostId: string): Promise<RuntimePlan>
    add(input: AddProjectInput): Promise<Project>
    remove(id: string): Promise<void>
    start(id: string): Promise<void>
    stop(id: string): Promise<void>
    revealFolder(id: string): Promise<void>
    /** Detects how a folder would run, without writing anything. */
    detect(path: string): Promise<RuntimeDetectResult>
    /** Writes offload.config.yml in a folder. */
    saveConfig(path: string, config: ProjectConfig): Promise<void>
    /** Writes the detected setup as compose.yaml in a folder. */
    eject(path: string): Promise<string>
  }

  logs: {
    /** Streams `docker logs -f` for a container; returns the log source key. */
    followContainer(hostId: string, containerName: string): Promise<string>
    stopFollowing(source: string): Promise<void>
    /** Recent start/stop output for a project. */
    activity(projectId: string): Promise<LogLine[]>
  }

  settings: {
    update(patch: Partial<Settings>): Promise<void>
  }

  openUrl(url: string): Promise<void>

  onState(callback: (state: AppState) => void): Unsubscribe
  onHostStatus(callback: (status: HostStatus) => void): Unsubscribe
  onProjectStatus(callback: (status: ProjectStatus) => void): Unsubscribe
  /** Log lines arrive in batches. */
  onLog(callback: (lines: LogLine[]) => void): Unsubscribe
}

// IPC channel names, kept in one place so main and preload can't drift.
export const Channels = {
  getState: 'state:get',
  getLive: 'live:get',
  getRuntimeInfo: 'runtime:info',
  getAppVersion: 'app:version',
  hostsSshConfig: 'hosts:ssh-config',
  hostsCheck: 'hosts:check',
  hostsAdd: 'hosts:add',
  hostsRename: 'hosts:rename',
  hostsRemove: 'hosts:remove',
  hostsRefresh: 'hosts:refresh',
  projectsChooseFolder: 'projects:choose-folder',
  projectsPreview: 'projects:preview',
  projectsAdd: 'projects:add',
  projectsRemove: 'projects:remove',
  projectsStart: 'projects:start',
  projectsStop: 'projects:stop',
  projectsReveal: 'projects:reveal',
  projectsDetect: 'projects:detect',
  projectsSaveConfig: 'projects:save-config',
  projectsEject: 'projects:eject',
  logsFollow: 'logs:follow',
  logsStop: 'logs:stop',
  logsActivity: 'logs:activity',
  settingsUpdate: 'settings:update',
  openUrl: 'shell:open-url',
  // Events from main to renderer.
  stateChanged: 'event:state',
  hostStatus: 'event:host-status',
  projectStatus: 'event:project-status',
  log: 'event:log'
} as const
