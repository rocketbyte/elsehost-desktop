// Types shared by the main process, preload, and renderer.
//
// The "Runtime" types mirror the JSON printed by the offload runtime
// (`offload inspect --json`, `offload doctor --json`,
// `offload up --dry-run --json`). The runtime treats those field names as a
// contract, so these types only ever gain optional fields.

import type { HostPower, PowerResult, PowerSettings } from './power'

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
  /** What listens on the port: the app's process in a sandbox, or the service. */
  label?: string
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

/** A problem in offload.yml, with its location when known. */
export interface RuntimeProblem {
  /** The field, such as "services.web.ports[0]". */
  path?: string
  /** The 1-based line number. */
  line?: number
  message: string
}

export type ServiceMode = 'script' | 'image' | 'build'

/** A service in offload.yml. */
/** A named command of a sandbox service. */
export interface RuntimeProcess {
  name: string
  command: string
  /** The arguments added to the command in each environment it supports. */
  environments?: Record<string, string>
  /** The ports this process listens on, which its service's ports include. */
  ports?: RuntimePortMapping[]
}

/** A port on this computer and the one it reaches in the container. */
export interface RuntimePortMapping {
  local: number
  container: number
  /** The port in offload.yml, when it was moved to local on this computer. */
  declared?: number
}

/** A port a project opens that's already taken ("offload ports check"). */
export interface PortConflict {
  service: string
  /** The sandbox process that listens on it. */
  process?: string
  /** The local port it would open at. */
  port: number
  /** The port in offload.yml (differs from port when it was moved). */
  declared: number
  container?: number
  /** Taken by a program on this computer. */
  local: boolean
  /** Taken on the host. */
  server: boolean
  /** The Compose project on the host that publishes it. */
  serverProject?: string
  /** A free port to use instead; absent when none was found. */
  suggested?: number
  /** The Elsehost project that holds it on this computer, when it's one. */
  heldBy?: { projectId: string; name: string }
}

export interface PortCheck {
  server?: string
  /** False when the host couldn't be reached, so only this computer was checked. */
  serverChecked: boolean
  serverError?: string
  running: boolean
  conflicts: PortConflict[]
}

/** Open the port offload.yml declares (or its current one) at another port. */
export interface PortMove {
  port: number
  to: number
}

export interface RuntimeService {
  name: string
  mode: ServiceMode
  enabled: boolean
  image?: string
  /** The build context, for services built from a Dockerfile. */
  build?: string
  workingDir?: string
  install?: string
  script?: string
  /** The arguments added to the script in each environment it supports. */
  environments?: Record<string, string>
  /** Commands that run side by side in a sandbox, instead of script. */
  processes?: RuntimeProcess[]
  command?: string
  ports: RuntimePortMapping[]
  dependsOn: string[]
  once?: boolean
}

export type HookPhase = 'before_start' | 'after_start' | 'before_stop' | 'after_stop'

/** A lifecycle hook in offload.yml. */
export interface RuntimeHook {
  phase: HookPhase
  /** Runs on this computer instead of the server. */
  local: boolean
  command: string
}

/** offload.yml, the project manifest (runtime 0.20 and later). */
export interface RuntimeManifest {
  file: string
  /** False when the runtime will create it from detection. */
  exists: boolean
  valid: boolean
  problems: RuntimeProblem[]
  name?: string
  /** A Compose file that runs instead of services. */
  compose?: string
  services: RuntimeService[]
  hooks: RuntimeHook[]
}

/** What detection found, when offload.yml will be created from it. */
export interface RuntimeDraft {
  composeFile?: string
  workspace?: { tool: string; packageManager: string }
  apps: RuntimeDetectedApp[]
  services: RuntimeDetectedService[]
  steps: RuntimeStep[]
  /** Settings that were guessed, by field. */
  guesses: { path: string; reason: string }[]
  notes: string[]
  /** Nothing runnable was found. */
  empty: boolean
  /** The offload.yml that will be written. */
  yaml: string
}

export interface RuntimePlan {
  server: string
  /** "generated" when offload.yml will be created from detection. */
  source: 'generated' | 'existing'
  /** How the project runs (runtime 0.20 and later). */
  strategy?: 'manifest' | 'compose' | 'session'
  /** offload.yml, or the draft that will be created (runtime 0.20 and later). */
  manifest?: RuntimeManifest
  /** Detection, when offload.yml will be created. */
  draft?: RuntimeDraft
  composeFile?: string
  remoteDirectory?: string
  ignores?: string[]
  forwards: RuntimeForward[]
  warnings: string[]
  running: boolean
  projectFile?: string
  report?: RuntimeReport
  /** Private registries whose logins (from the developer's npm configuration) go to the host for installs. */
  registryLogins?: string[]
  /** What runs on this computer, and in which environment (runtime with app selection). */
  selection?: RuntimeSelection
}

/** A developer's choice of what runs, kept per computer by the runtime. */
export interface RuntimeSelection {
  /** The chosen names, or null for everything. */
  only: string[] | null
  environment?: string
  /** The environments to choose from, the default first. */
  environments: string[]
  /** What can be chosen: services, and the processes of sandboxes. */
  names: string[]
  /** The names that run. */
  chosen: string[]
  /** The services that start, with what they depend on. */
  starts: string[]
  /** For each app that lists environments, the ones it supports; in others it runs its default. */
  supports?: Record<string, string[]>
}

/** How a service or an app in a sandbox is doing (`offload status --json`). */
export interface RuntimeAppState {
  name: string
  kind: 'service' | 'process'
  /** The sandbox that runs a process. */
  service?: string
  state: 'running' | 'starting' | 'stopped' | 'exited' | 'failed' | 'unknown' | (string & {})
  selected: boolean
  /** Why it can't start: the end of a failed install's output. */
  problem?: string
}

export interface RuntimeStatus {
  running: boolean
  environment?: string
  items: RuntimeAppState[]
}

// ---------------------------------------------------------------------------
// Persisted app state
// ---------------------------------------------------------------------------

/** One way to reach a host over SSH, such as over the local network or the internet. */
export interface HostConnection {
  id: string
  /** Shown in Elsehost, such as "LAN" or "Remote". */
  name: string
  /** What's passed to ssh: a ~/.ssh/config alias or user@host. */
  sshTarget: string
}

/**
 * How a host is reached: over SSH, or this computer itself (the runtime's
 * "local" server), which runs projects with its own Docker.
 */
export type HostKind = 'ssh' | 'local'

export interface Host {
  id: string
  kind: HostKind
  /** Display name, defaulting to the SSH target. */
  name: string
  addedAt: string
  /** Ways to reach the host, most preferred first. There's always at least one. */
  connections: HostConnection[]
  /** "auto" (the first connection that answers, in order), or the id of the connection to use. */
  route: string
  /** The connection in use. */
  activeConnectionId: string
  /**
   * The SSH alias that Elsehost defines (in ~/.elsehost/ssh/config) for a
   * host with several connections, pointing at the one in use. Projects reach
   * the host through it, so they follow a switch without restarting.
   */
  alias?: string
  /** What's passed to ssh and offload: the alias, or the only connection's target. */
  sshTarget: string
}

/** A message from the main process, shown as a toast. */
export interface AppNotice {
  kind: 'info' | 'error'
  title: string
  message?: string
}

/** A connection in a host's edit form; new ones have ids made by the form. */
export type HostConnectionInput = HostConnection

export interface UpdateHostInput {
  name: string
  connections: HostConnectionInput[]
  route: string
}

export interface RemoveProjectOptions {
  /** Leave the host as it is, such as when it can't be reached. */
  keepOnHost?: boolean
}

/** The output of "offload remove --json". */
export interface RuntimeRemoval {
  server: string
  /** What's deleted, as "<kind> <name>". */
  items: string[]
  removed: boolean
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
  version: 3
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
  /** Project activity lines are numbered in order, so copies can be merged. */
  seq?: number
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
  /** Where the runtime the app uses comes from. */
  source?: 'custom' | 'bundled' | 'terminal'
  /** The version that ships with the app. */
  bundledVersion?: string
  error?: string
}

/**
 * The terminal's offload command, compared with the app's runtime:
 * - installed: the same version
 * - newer: newer (the app uses it too)
 * - outdated: an older managed copy (replaced at the next start)
 * - unmanaged: an older binary someone copied there by hand
 * - other-channel: a development build next to a release, or the other way
 *   around; they use separate background daemons, so they don't see each
 *   other's projects
 * - broken: there, but it doesn't run
 * - missing: not installed
 * - unavailable: development builds of the app don't install it
 */
export type CliState = 'installed' | 'newer' | 'outdated' | 'unmanaged' | 'other-channel' | 'broken' | 'missing' | 'unavailable'

export interface CliStatus {
  /** The command the terminal runs (such as ~/.local/bin/offload), and what it links to. */
  command?: { path: string; target?: string; version?: string }
  bundledVersion?: string
  state: CliState
  /** Whether a new terminal finds commands in binDir. */
  onPath: boolean
  binDir: string
  /** A command that adds binDir to the PATH, when it isn't. */
  pathHint?: string
}

/** Open-source notices for the app, its runtime, and Electron. */
export interface Notices {
  app: string
  runtime: string
}

// ---------------------------------------------------------------------------
// Renderer API (exposed by the preload script as window.elsehost)
// ---------------------------------------------------------------------------

export interface AddHostInput {
  /** "local" adds this computer; its target is the runtime's "local". */
  kind: HostKind
  sshTarget: string
  name?: string
}

export interface AddProjectInput {
  path: string
  hostId: string
  name?: string
}

/** Whether the developer's Claude Code can configure projects (`offload configure check --json`). */
export interface ConfigureCheck {
  available: boolean
  claude?: { path: string; version: string }
  problem?: string
}

/** One step of a configure run, from `offload configure --json` (format v1). */
export interface ConfigureEvent {
  v: number
  kind: 'started' | 'context' | 'read' | 'search' | 'validate' | 'note' | 'proposal' | 'finished' | 'error' | (string & {})
  title: string
  detail?: string
  failed?: boolean
}

/** The developer's Anthropic API key, which configure runs use. Never the key itself. */
export interface AnthropicKeyStatus {
  saved: boolean
  /** Whether the operating system can encrypt it, so it can be saved. */
  canSave: boolean
}

/** A configure event, for the project folder it belongs to. */
export interface ConfigureUpdate {
  path: string
  event?: ConfigureEvent
  /** Set when the run ends: whether it produced a proposal, or why not. */
  done?: { ok: boolean; message?: string }
}

/** A command a manifest runs, and where. */
export interface ConfigureCommand {
  field: string
  where: 'container' | 'server' | 'local' | (string & {})
  run: string
}

/** A proposal from `offload configure show --json`. */
export interface ConfigureProposal {
  proposal: string
  current: string
  summary: string
  questions: string[]
  validation?: { valid: boolean; warnings: string[]; commands: ConfigureCommand[] }
  createdAt: string
  stale: boolean
}

export type Unsubscribe = () => void

export interface ElsehostApi {
  platform: 'darwin' | 'win32' | 'linux' | (string & {})
  getState(): Promise<AppState>
  getLive(): Promise<LiveSnapshot>
  getRuntimeInfo(): Promise<RuntimeInfo>
  getAppVersion(): Promise<string>
  /** Open-source notices; openChromiumLicenses opens Electron's and Chromium's. */
  getNotices(): Promise<Notices>
  openChromiumLicenses(): Promise<void>

  /** The offload command for terminals. */
  cli: {
    status(): Promise<CliStatus>
    /** Installs the app's runtime as the terminal's offload, replacing whatever is there. */
    install(): Promise<CliStatus>
    /** Adds the command's folder to the PATH; returns the file that was changed. */
    addToPath(): Promise<string>
  }

  hosts: {
    sshConfigHosts(): Promise<SshConfigHost[]>
    check(sshTarget: string): Promise<RuntimeReport>
    add(input: AddHostInput): Promise<Host>
    /** Changes a host's name, its connections, and which one it uses. */
    update(id: string, input: UpdateHostInput): Promise<void>
    /** Chooses which connection a host uses (or AUTO_ROUTE). */
    setRoute(id: string, route: string): Promise<void>
    remove(id: string): Promise<void>
    refresh(id: string): Promise<void>
    /** How the host turns on and off, or null if that isn't set. */
    power(id: string): Promise<HostPower | null>
    /** Saves how the host turns on and off; false if the user didn't allow its commands. */
    setPower(id: string, settings: PowerSettings): Promise<boolean>
    /** Turns the host on, and waits until it's ready. */
    turnOn(id: string): Promise<PowerResult>
    /** Turns the host off. In use, it's left on (see inUse) unless forced. */
    turnOff(id: string, force: boolean): Promise<PowerResult>
  }

  projects: {
    chooseFolder(): Promise<string | null>
    preview(path: string, hostId: string): Promise<RuntimePlan>
    add(input: AddProjectInput): Promise<Project>
    /**
     * Deletes everything the project created on its host (containers,
     * volumes, built images, and its folder there), then removes it from
     * Elsehost. With keepOnHost, it's only removed from Elsehost.
     */
    remove(id: string, options?: RemoveProjectOptions): Promise<void>
    start(id: string): Promise<void>
    stop(id: string): Promise<void>
    /** Finds the project's ports that are taken, with free ones to use. Null when the runtime can't check. */
    checkPorts(id: string): Promise<PortCheck | null>
    /** Opens ports at other numbers on this computer; offload.yml isn't changed. */
    movePorts(id: string, moves: PortMove[]): Promise<void>
    /** Opens every port at offload.yml's number again. */
    resetPorts(id: string): Promise<void>
    revealFolder(id: string): Promise<void>
    /** Reads the project's offload.yml and status again. */
    refresh(id: string): Promise<void>
    /** Creates offload.yml in a folder from what the runtime detects. */
    createManifest(path: string): Promise<void>
    /** Opens a folder's offload.yml in the default editor. */
    openManifest(path: string): Promise<void>
    /** Turns offload.yml's services into compose.yaml. */
    eject(path: string): Promise<string>
    /** Chooses what runs on this computer (null for everything), and the environment. */
    select(path: string, choice: { only?: string[] | null; environment?: string }): Promise<RuntimeSelection>
    /** What runs, app by app. */
    status(path: string): Promise<RuntimeStatus>
    /** Starts or stops a service or an app of the running project. */
    control(path: string, name: string, start: boolean): Promise<void>
  }

  /** Proposing the project file with the developer's own Claude Code, read-only. */
  configure: {
    check(): Promise<ConfigureCheck>
    /** Whether an Anthropic API key is saved, and whether one can be. */
    keyStatus(): Promise<AnthropicKeyStatus>
    /** Deletes the saved Anthropic API key. */
    forgetKey(): Promise<void>
    /**
     * Starts a run; progress arrives through onConfigure. Without `key`, the
     * saved key is used; with it, it's used (and saved, with `remember`).
     */
    start(path: string, answers: string[], key?: { value: string; remember: boolean }): Promise<void>
    cancel(path: string): Promise<void>
    show(path: string): Promise<ConfigureProposal>
    /** Writes the proposal to offload.yml; never starts the project. */
    apply(path: string): Promise<void>
    discard(path: string): Promise<void>
  }

  logs: {
    /** Streams `docker logs -f` for a container; returns the log source key. */
    followContainer(hostId: string, containerName: string): Promise<string>
    stopFollowing(source: string): Promise<void>
    /** A project's recent activity: start and stop output, from the app and from terminals. */
    activity(projectId: string): Promise<LogLine[]>
  }

  settings: {
    update(patch: Partial<Settings>): Promise<void>
  }

  /** Sharing running apps on the internet through Cloudflare. */
  shares: {
    support(): Promise<SharingSupport>
    /** What was last seen; reading again happens in the background. */
    get(projectId: string): Promise<ProjectShares>
    /** Reads the project's shares now. */
    refresh(projectId: string): Promise<ProjectShares>
    /** Shares one port, or all of them; ports that couldn't be shared are reported as problems. */
    start(projectId: string, input: StartShareInput): Promise<ShareResult>
    /** Stops shares by name, or all of the project's with null. */
    stop(projectId: string, names: string[] | null): Promise<StopShareResult>
    metrics(projectId: string): Promise<ShareMetricsEntry[]>
  }

  /** Cloudflare accounts and tunnels, whose tokens are kept encrypted by the operating system. */
  tokens: {
    list(): Promise<CloudflareCredential[]>
    save(input: SaveCredentialInput): Promise<CloudflareCredential>
    /** Reads an account's domains again from Cloudflare. */
    refresh(id: string): Promise<CloudflareCredential>
    remove(id: string): Promise<void>
  }

  openUrl(url: string): Promise<void>
  /** Puts text on the system clipboard (the page itself isn't allowed to). */
  copyText(text: string): Promise<void>

  onState(callback: (state: AppState) => void): Unsubscribe
  onHostStatus(callback: (status: HostStatus) => void): Unsubscribe
  onProjectStatus(callback: (status: ProjectStatus) => void): Unsubscribe
  /** Log lines arrive in batches. */
  onLog(callback: (lines: LogLine[]) => void): Unsubscribe
  /** A project's whole activity, replacing what was shown (after its history was read). */
  onActivity(callback: (update: { source: string; lines: LogLine[] }) => void): Unsubscribe
  onConfigure(callback: (update: ConfigureUpdate) => void): Unsubscribe
  /** Something the main process reports, such as a host switching connections. */
  onNotice(callback: (notice: AppNotice) => void): Unsubscribe
  onShares(callback: (shares: ProjectShares) => void): Unsubscribe
}

// ---------------------------------------------------------------------------
// Sharing on the internet (offload share)
// ---------------------------------------------------------------------------

/**
 * How a port is shared: a temporary quick link (one connector per port), or a
 * custom domain (one tunnel and connector per project, with a hostname per port).
 */
export type ShareMode = 'quick' | 'domain'

export type ShareState = 'starting' | 'live' | 'app-stopped' | 'error'

/** A share, as "offload share list --json" describes it. */
export interface RuntimeShare {
  /** A quick link's connector name, or a custom domain's hostname. */
  name: string
  /** The connector that serves it: a custom domain's shares have one per project. */
  connector: string
  /** A custom domain's public hostname. */
  hostname?: string
  /** Offload manages its route and DNS record through a connected Cloudflare account. */
  managed?: boolean
  /** The Cloudflare account of a managed share's tunnel. */
  account?: string
  /** The Compose service; empty for a custom domain's connector without routes yet. */
  service: string
  /** The container port that's shared. */
  port: number
  /** The port it's forwarded to on this computer. */
  localPort?: number
  mode: ShareMode
  tunnelId?: string
  /** Public addresses (https). A quick link has one. */
  urls: string[]
  state: ShareState
  detail?: string
  startedAt: string
  /** What listens on the port: an app or a service. */
  label?: string
  /** Set by "offload share" when the port was already shared. */
  existing?: boolean
}

/** A port that can be shared, as "offload share list --json" describes it. */
export interface SharePort {
  label: string
  service: string
  port: number
  localPort: number
  /** Its default hostname on a custom domain, under the domain: <app>-<project>. */
  hostLabel: string
}

/** The output of "offload share list --json". */
export interface RuntimeShareList {
  server: string
  shares: RuntimeShare[]
  ports?: SharePort[]
}

/** A connector's metrics, from "offload share metrics --json". */
export interface ShareMetrics {
  requests: number
  errors: number
  inFlight: number
  /** Responses by HTTP status code, such as "200". */
  responses: Record<string, number>
  /** Connections to Cloudflare's edge. */
  connections: number
  /** Edge locations, such as "ord08". */
  locations: string[]
  uptimeSeconds: number
}

export interface ShareMetricsEntry {
  /** The connector's name (see RuntimeShare.connector). */
  name: string
  metrics?: ShareMetrics
  /** Why the metrics couldn't be read. */
  error?: string
}

/** A port being shared now, before the runtime reports it. */
export interface PendingShare {
  localPort: number
  mode: ShareMode
}

/** A project's shares, as Elsehost last saw them. */
export interface ProjectShares {
  projectId: string
  shares: RuntimeShare[]
  pending: PendingShare[]
  /** The ports that can be shared (runtimes before 0.24 don't say). */
  ports?: SharePort[]
  /** Why the shares couldn't be read, if they couldn't. */
  error?: string
  updatedAt?: string
}

export interface StartShareInput {
  /** The forwarded ports to share, as they open on this computer: one, or all of them with all. */
  localPorts: number[]
  /** Share every port the project forwards ("Share all"). */
  all: boolean
  mode: ShareMode
  /** The saved Cloudflare account or tunnel to use, for mode "domain". */
  credentialId?: string
  /** The account's domain to share on, such as "example.com". */
  domain?: string
  /** One port's hostname: one name under the domain, such as "demo". */
  hostname?: string
  /** Pass the public hostname to the app as the Host header, instead of the localhost address it sees here. */
  keepHost?: boolean
}

/** A port that couldn't be shared. */
export interface ShareProblem {
  label: string
  localPort: number
  hostname?: string
  error: string
}

export interface ShareResult {
  shares: RuntimeShare[]
  problems: ShareProblem[]
}

export interface StopShareResult {
  stopped: string[]
  /** Things to know, such as hostnames left in the Cloudflare account. */
  warnings: string[]
}

/**
 * A saved Cloudflare credential: an account (an API token, with which Offload
 * creates tunnels and DNS records), or a tunnel made in the dashboard (its
 * tunnel token). The token itself never leaves the main process.
 */
export type CredentialKind = 'account' | 'tunnel'

/** A domain an account's API token can share on. */
export interface CloudflareDomain {
  name: string
  accountId: string
  accountName: string
  /** The token can manage the account's tunnels. */
  tunnels: boolean
  problem?: string
}

export interface CloudflareCredential {
  id: string
  name: string
  kind: CredentialKind
  addedAt: string
  /** A tunnel's id. */
  tunnelId?: string
  /** An account's domains, as Cloudflare last reported them. */
  domains?: CloudflareDomain[]
}

export interface SaveCredentialInput {
  kind: CredentialKind
  name: string
  /** The token: an API token, or a tunnel token (or the command the dashboard offers to copy). */
  token: string
}

/** Whether this runtime and computer can share. */
export interface SharingSupport {
  /** The runtime has "offload share". */
  runtime: boolean
  /** Tokens can be kept encrypted by the operating system. */
  secureStorage: boolean
}

// IPC channel names, kept in one place so main and preload can't drift.
export const Channels = {
  getState: 'state:get',
  getLive: 'live:get',
  getRuntimeInfo: 'runtime:info',
  getAppVersion: 'app:version',
  getNotices: 'app:notices',
  openChromiumLicenses: 'app:open-chromium-licenses',
  cliStatus: 'cli:status',
  cliInstall: 'cli:install',
  cliAddToPath: 'cli:add-to-path',
  hostsSshConfig: 'hosts:ssh-config',
  hostsCheck: 'hosts:check',
  hostsAdd: 'hosts:add',
  hostsUpdate: 'hosts:update',
  notice: 'app:notice',
  hostsSetRoute: 'hosts:set-route',
  hostsRemove: 'hosts:remove',
  hostsRefresh: 'hosts:refresh',
  hostsPower: 'hosts:power',
  hostsSetPower: 'hosts:set-power',
  hostsTurnOn: 'hosts:turn-on',
  hostsTurnOff: 'hosts:turn-off',
  projectsChooseFolder: 'projects:choose-folder',
  projectsPreview: 'projects:preview',
  projectsAdd: 'projects:add',
  projectsRemove: 'projects:remove',
  projectsStart: 'projects:start',
  projectsStop: 'projects:stop',
  projectsCheckPorts: 'projects:check-ports',
  projectsMovePorts: 'projects:move-ports',
  projectsResetPorts: 'projects:reset-ports',
  projectsReveal: 'projects:reveal',
  projectsRefresh: 'projects:refresh',
  projectsCreateManifest: 'projects:create-manifest',
  projectsOpenManifest: 'projects:open-manifest',
  projectsEject: 'projects:eject',
  projectsSelect: 'projects:select',
  projectsStatus: 'projects:status',
  projectsControl: 'projects:control',
  logsFollow: 'logs:follow',
  logsStop: 'logs:stop',
  logsActivity: 'logs:activity',
  settingsUpdate: 'settings:update',
  sharesSupport: 'shares:support',
  sharesGet: 'shares:get',
  sharesRefresh: 'shares:refresh',
  sharesStart: 'shares:start',
  sharesStop: 'shares:stop',
  sharesMetrics: 'shares:metrics',
  tokensList: 'tokens:list',
  tokensSave: 'tokens:save',
  tokensRefresh: 'tokens:refresh',
  tokensRemove: 'tokens:remove',
  openUrl: 'shell:open-url',
  copyText: 'clipboard:write-text',
  configureCheck: 'configure:check',
  configureKeyStatus: 'configure:key-status',
  configureForgetKey: 'configure:forget-key',
  configureStart: 'configure:start',
  configureCancel: 'configure:cancel',
  configureShow: 'configure:show',
  configureApply: 'configure:apply',
  configureDiscard: 'configure:discard',
  // Events from main to renderer.
  stateChanged: 'event:state',
  hostStatus: 'event:host-status',
  projectStatus: 'event:project-status',
  log: 'event:log',
  activity: 'event:activity',
  configure: 'event:configure',
  shares: 'event:shares'
} as const
