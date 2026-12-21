// Display helpers for elsehost.yaml, the project manifest, shared by the
// renderer and tests. The runtime owns the manifest: the app only shows it and
// opens it for editing.

import type { HookPhase, RuntimeManifest, RuntimePlan, RuntimeProblem, RuntimeService } from './types'

/** The project file's name for new projects. */
export const PROJECT_FILE = 'elsehost.yaml'

/**
 * The name of a project's file: elsehost.yaml, or offload.yml in projects
 * created before the rename (the runtime still reads it).
 */
export function projectFileName(plan: Pick<RuntimePlan, 'projectFile' | 'manifest'> | undefined): string {
  const path = plan?.projectFile || plan?.manifest?.file
  return path?.split(/[\\/]/).pop() || PROJECT_FILE
}

/** Where a project's setup stands, as far as the app can tell. */
export type ManifestState =
  /** The runtime predates manifests. */
  | 'unsupported'
  /** The project file will be created from detection. */
  | 'draft'
  /** The project file has problems to fix before the project can start. */
  | 'invalid'
  /** The project file is in the older session format. */
  | 'session'
  | 'ready'

export function manifestState(plan: RuntimePlan): ManifestState {
  if (plan.strategy === 'session') return 'session'
  const manifest = plan.manifest
  if (!manifest) return 'unsupported'
  if (!manifest.valid) return 'invalid'
  if (!manifest.exists) return 'draft'
  return 'ready'
}

/** Whether the project can start: its manifest is valid and the checks passed. */
export function canStart(plan: RuntimePlan | undefined): boolean {
  if (!plan) return false
  if (plan.manifest && !plan.manifest.valid) return false
  return !plan.report || plan.report.ok
}

/** Whether the project file has problems that keep the project from starting. */
export function isManifestInvalid(plan: RuntimePlan | undefined): boolean {
  return Boolean(plan?.manifest && !plan.manifest.valid)
}

export const PHASE_TITLES: Record<HookPhase, string> = {
  before_start: 'Before start',
  after_start: 'After start',
  before_stop: 'Before stop',
  after_stop: 'After stop'
}

export const MODE_TITLES: Record<RuntimeService['mode'], string> = {
  script: 'Script',
  image: 'Image',
  build: 'Build'
}

/** What a service runs, in one line. */
export function describeRun(service: RuntimeService): string {
  switch (service.mode) {
    case 'script':
      if (service.processes?.length) return service.processes.map((p) => `${p.name}: ${p.command}`).join('\n')
      return service.script ?? ''
    case 'build':
      return service.command ? `${service.command} (built from ${service.build})` : `Built from ${service.build}`
    default:
      return service.command ?? 'The image’s own command'
  }
}

/** Where a service's code and tools come from, in one line. */
export function describeSource(service: RuntimeService): string {
  const where = service.workingDir ? ` in ${service.workingDir}` : ''
  if (service.mode === 'script') return `${service.image ?? `built from ${service.build}`}${where}`
  if (service.mode === 'build') return service.image ? `${service.build} → ${service.image}` : (service.build ?? '')
  return service.image ?? ''
}

/** "Line 12 · services.web.ports[0]", or what's known of it. */
export function problemLocation(problem: RuntimeProblem): string {
  return [problem.line ? `Line ${problem.line}` : '', problem.path ?? ''].filter(Boolean).join(' · ')
}

/** The guess for a field of a drafted service, if any. */
export function guessFor(plan: RuntimePlan, service: string, field: string): string | undefined {
  return plan.draft?.guesses.find((guess) => guess.path === `services.${service}.${field}`)?.reason
}

/** Every guess about a drafted service's fields, such as its sandbox
 * processes' ports ("services.dev.ports[1]"). */
export function guessesFor(plan: RuntimePlan, service: string): string[] {
  const prefix = `services.${service}.`
  return (plan.draft?.guesses ?? [])
    .filter((guess) => guess.path.startsWith(prefix))
    .map((guess) => guess.reason)
    .filter((reason, i, all) => all.indexOf(reason) === i)
}

/** Services in run order, enabled first. */
export function orderedServices(manifest: RuntimeManifest): RuntimeService[] {
  return [...manifest.services.filter((s) => s.enabled), ...manifest.services.filter((s) => !s.enabled)]
}

export const WORKSPACE_TITLES: Record<string, string> = {
  nx: 'Nx',
  turborepo: 'Turborepo',
  pnpm: 'pnpm workspace',
  npm: 'npm workspace',
  yarn: 'Yarn workspace',
  bun: 'Bun workspace',
  lerna: 'Lerna'
}

const FRAMEWORK_TITLES: Record<string, string> = {
  next: 'Next.js',
  nuxt: 'Nuxt',
  remix: 'Remix',
  'react-router': 'React Router',
  astro: 'Astro',
  sveltekit: 'SvelteKit',
  angular: 'Angular',
  gatsby: 'Gatsby',
  'create-react-app': 'Create React App',
  nestjs: 'NestJS',
  vite: 'Vite',
  fastify: 'Fastify',
  hono: 'Hono',
  koa: 'Koa',
  express: 'Express',
  django: 'Django',
  fastapi: 'FastAPI',
  flask: 'Flask',
  rails: 'Rails',
  rack: 'Rack',
  webpack: 'webpack',
  rspack: 'Rspack',
  react: 'React',
  node: 'Node.js'
}

const LANGUAGE_TITLES: Record<string, string> = {
  node: 'Node.js',
  python: 'Python',
  go: 'Go',
  ruby: 'Ruby',
  rust: 'Rust',
  docker: 'Dockerfile',
  custom: 'Custom'
}

/** A short description of an app's stack, such as "Next.js · Node.js 22". */
export function describeStack(app: { language: string; framework?: string; version?: string }): string {
  const language = LANGUAGE_TITLES[app.language] ?? app.language
  const runtime = app.version ? `${language} ${app.version}` : language
  const framework = app.framework ? (FRAMEWORK_TITLES[app.framework] ?? app.framework) : undefined
  return framework && framework !== language ? `${framework} · ${runtime}` : runtime
}
