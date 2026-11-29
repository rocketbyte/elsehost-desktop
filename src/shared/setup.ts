// Turning edits made in the "How it runs" card into offload.config.yml. Pure
// functions, shared with tests.

import type { AppConfig, ProjectConfig, RuntimeDetection, ServiceConfig } from './types'

/** Changes to one app. Unset fields are unchanged. */
export interface AppEdit {
  enabled?: boolean
  command?: string
  port?: number
  localPort?: number
}

/** Changes to one service. A null localPort makes it private again. */
export interface ServiceEdit {
  enabled?: boolean
  localPort?: number | null
}

export interface SetupEdits {
  apps: Record<string, AppEdit>
  services: Record<string, ServiceEdit>
}

export const noEdits = (): SetupEdits => ({ apps: {}, services: {} })

export function hasEdits(edits: SetupEdits): boolean {
  return Object.keys(edits.apps).length > 0 || Object.keys(edits.services).length > 0
}

/** Names of apps that are turned off in the configuration (detection omits them). */
export function disabledApps(detection: RuntimeDetection): string[] {
  return Object.entries(detection.config?.apps ?? {})
    .filter(([name, app]) => app.enabled === false && !detection.apps.some((a) => a.name === name))
    .map(([name]) => name)
    .sort()
}

/** Names of services that are turned off in the configuration. */
export function disabledServices(detection: RuntimeDetection): string[] {
  return Object.entries(detection.config?.services ?? {})
    .filter(([name, service]) => service.enabled === false && !detection.services.some((s) => s.name === name))
    .map(([name]) => name)
    .sort()
}

/**
 * Applies edits on top of the project's existing configuration. Only values
 * that differ from what was detected are written, so the file stays short
 * and keeps benefiting from detection.
 */
export function mergeConfig(detection: RuntimeDetection, edits: SetupEdits): ProjectConfig {
  const base = detection.config ?? { version: 1 }
  const config: ProjectConfig = JSON.parse(JSON.stringify(base)) as ProjectConfig
  config.version = 1
  const apps: Record<string, AppConfig> = config.apps ?? {}
  const services: Record<string, ServiceConfig> = config.services ?? {}

  for (const [name, edit] of Object.entries(edits.apps)) {
    const detected = detection.apps.find((app) => app.name === name)
    const entry: AppConfig = { ...apps[name] }
    if (edit.enabled === false) entry.enabled = false
    else if (edit.enabled === true) delete entry.enabled
    if (edit.command !== undefined) {
      const command = edit.command.trim()
      if (command && command !== detected?.command) entry.command = command
    }
    if (edit.port !== undefined && edit.port !== detected?.port) entry.port = edit.port
    if (edit.localPort !== undefined && edit.localPort !== detection.ports[name]) entry.localPort = edit.localPort
    if (Object.keys(entry).length) apps[name] = entry
    else delete apps[name]
  }

  for (const [name, edit] of Object.entries(edits.services)) {
    const entry: ServiceConfig = { ...services[name] }
    if (edit.enabled === false) entry.enabled = false
    else if (edit.enabled === true) delete entry.enabled
    if (edit.localPort === null) delete entry.localPort
    else if (edit.localPort !== undefined) entry.localPort = edit.localPort
    if (Object.keys(entry).length) services[name] = entry
    else delete services[name]
  }

  if (Object.keys(apps).length) config.apps = apps
  else delete config.apps
  if (Object.keys(services).length) config.services = services
  else delete config.services
  return config
}

/** Default port for each service kind, used when opening it on this computer. */
export const SERVICE_PORTS: Record<string, number> = { postgres: 5432, mysql: 3306, redis: 6379, mongo: 27017 }

export const SERVICE_TITLES: Record<string, string> = {
  postgres: 'PostgreSQL',
  mysql: 'MySQL',
  redis: 'Redis',
  mongo: 'MongoDB'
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
