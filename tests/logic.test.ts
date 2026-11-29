import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  composeProjectName,
  computeHealth,
  formatPort,
  isAppPageUrl,
  isValidContainerName,
  isValidSshTarget,
  sanitizeProjectName
} from '../src/shared/logic.ts'
import { formatBytes, formatPercent, formatUptime } from '../src/shared/format.ts'
import { parseSshConfig } from '../src/main/sshconfig.ts'

test('ssh targets reject option injection', () => {
  assert.ok(isValidSshTarget('homelab'))
  assert.ok(isValidSshTarget('deploy@10.0.0.5'))
  assert.ok(!isValidSshTarget('-oProxyCommand=evil'))
  assert.ok(!isValidSshTarget('host; rm -rf /'))
  assert.ok(!isValidSshTarget(''))
})

test('container names are validated', () => {
  assert.ok(isValidContainerName('offload-demo-web-1'))
  assert.ok(!isValidContainerName('$(whoami)'))
  assert.ok(!isValidContainerName('-f'))
})

test('project names match the runtime sanitizer', () => {
  assert.equal(sanitizeProjectName('My App'), 'my-app')
  assert.equal(sanitizeProjectName('__x.y-'), 'x-y')
  assert.equal(sanitizeProjectName('!!!'), 'project')
  assert.equal(composeProjectName('/Users/me/Offload Demo'), 'offload-demo')
  assert.equal(composeProjectName('/x/y', { remoteDirectory: '~/offload/custom' } as never), 'custom')
  assert.equal(composeProjectName('C:\\code\\Web App'), 'web-app')
})

test('health', () => {
  assert.equal(computeHealth(undefined, 'boom').health, 'offline')
  assert.equal(computeHealth(undefined, undefined).health, 'unknown')
  const info = { connectMs: 300, docker: { available: true, version: '28' } } as never
  assert.equal(computeHealth(info, undefined).health, 'healthy')
  const slow = { connectMs: 9000, docker: { available: true, version: '28' } } as never
  assert.equal(computeHealth(slow, undefined).health, 'degraded')
  const noDocker = { connectMs: 10, docker: { available: false, version: '', error: 'denied' } } as never
  assert.deepEqual(computeHealth(noDocker, undefined), { health: 'degraded', notice: 'denied' })
})

test('formatting', () => {
  assert.equal(formatBytes(0), '0 B')
  assert.equal(formatBytes(1536), '1.5 KB')
  assert.equal(formatBytes(25074159616), '23.4 GB')
  assert.equal(formatPercent(0.25), '0.3%')
  assert.equal(formatPercent(42.4), '42%')
  assert.equal(formatUptime(93784), '1d 2h')
  assert.equal(formatPort({ hostPort: 3000, containerPort: 3000, protocol: 'tcp' }), '3000→3000/tcp')
  assert.equal(formatPort({ containerPort: 5432, protocol: 'tcp' }), '5432/tcp')
})

test('ssh config parsing', () => {
  const { hosts, includes } = parseSshConfig(`
# comment
Include config.d/work
Host homelab lab2
  HostName hlssh.example.com
  User starlin
Host *.internal
  User ignored
Host vps
  HostName=203.0.113.9
Match host foo
  User nobody
`)
  assert.deepEqual(includes, ['config.d/work'])
  assert.deepEqual(hosts, [
    { alias: 'homelab', hostName: 'hlssh.example.com', user: 'starlin' },
    { alias: 'lab2', hostName: 'hlssh.example.com', user: 'starlin' },
    { alias: 'vps', hostName: '203.0.113.9' }
  ])
})

test('app page URLs are recognized for custom schemes and dev servers', () => {
  // Custom schemes have an opaque origin, which once made every packaged IPC call fail.
  assert.equal(new URL('app://elsehost/index.html').origin, 'null')
  assert.ok(isAppPageUrl('app://elsehost/index.html', 'app', 'elsehost'))
  assert.ok(!isAppPageUrl('app://evil/index.html', 'app', 'elsehost'))
  assert.ok(!isAppPageUrl('https://elsehost/index.html', 'app', 'elsehost'))
  assert.ok(!isAppPageUrl('file:///index.html', 'app', 'elsehost'))
  assert.ok(!isAppPageUrl(undefined, 'app', 'elsehost'))
  assert.ok(!isAppPageUrl('not a url', 'app', 'elsehost'))
  assert.ok(isAppPageUrl('http://localhost:5173/', 'app', 'elsehost', 'http://localhost:5173'))
  assert.ok(!isAppPageUrl('http://localhost:5174/', 'app', 'elsehost', 'http://localhost:5173'))
  assert.ok(!isAppPageUrl('app://elsehost/index.html', 'app', 'elsehost', 'http://localhost:5173'))
})

// ---------------------------------------------------------------------------
// Manifest display

import { canStart, describeRun, describeStack, guessFor, guessesFor, manifestState, problemLocation } from '../src/shared/manifest.ts'
import type { RuntimePlan } from '../src/shared/types.ts'

const plan = (patch: Partial<RuntimePlan>): RuntimePlan => ({ server: 'homelab', source: 'existing', forwards: [], warnings: [], running: false, ...patch })
const manifest = { file: '/p/offload.yml', exists: true, valid: true, problems: [], services: [], hooks: [] }

test('manifest state', () => {
  assert.equal(manifestState(plan({})), 'unsupported')
  assert.equal(manifestState(plan({ strategy: 'session' })), 'session')
  assert.equal(manifestState(plan({ strategy: 'manifest', manifest })), 'ready')
  assert.equal(manifestState(plan({ manifest: { ...manifest, exists: false } })), 'draft')
  assert.equal(manifestState(plan({ manifest: { ...manifest, valid: false } })), 'invalid')
})

test('projects with an invalid manifest or failed checks can’t start', () => {
  assert.equal(canStart(undefined), false)
  assert.equal(canStart(plan({ manifest })), true)
  assert.equal(canStart(plan({ manifest: { ...manifest, valid: false } })), false)
  assert.equal(canStart(plan({ report: { server: 'homelab', ok: false, checks: [] } })), false)
  // Older runtimes don't report a manifest.
  assert.equal(canStart(plan({})), true)
})

test('describing services, problems, and guesses', () => {
  const base = { name: 'web', enabled: true, ports: [], dependsOn: [] }
  assert.equal(describeRun({ ...base, mode: 'script', image: 'node:22', script: 'pnpm dev' }), 'pnpm dev')
  assert.equal(describeRun({ ...base, mode: 'image', image: 'postgres:17' }), 'The image’s own command')
  assert.equal(
    describeRun({ ...base, mode: 'script', image: 'node:22', processes: [{ name: 'api', command: 'pnpm dev' }, { name: 'web', command: 'vite' }] }),
    'api: pnpm dev\nweb: vite'
  )
  assert.equal(describeRun({ ...base, mode: 'build', build: 'api' }), 'Built from api')
  assert.equal(problemLocation({ line: 12, path: 'services.web.ports[0]', message: 'x' }), 'Line 12 · services.web.ports[0]')
  assert.equal(problemLocation({ message: 'x' }), '')
  const drafted = plan({ draft: { apps: [], services: [], steps: [], notes: [], empty: false, yaml: '', guesses: [{ path: 'services.web.ports', reason: 'a guess' }] } })
  assert.equal(guessFor(drafted, 'web', 'ports'), 'a guess')
  assert.equal(guessFor(drafted, 'web', 'script'), undefined)
  assert.deepEqual(guessesFor(drafted, 'web'), ['a guess'])
  assert.deepEqual(guessesFor(drafted, 'we'), [])
})

test('describeStack', () => {
  assert.equal(describeStack({ language: 'node', framework: 'next', version: '22' }), 'Next.js · Node.js 22')
  assert.equal(describeStack({ language: 'python', version: '3.13' }), 'Python 3.13')
  assert.equal(describeStack({ language: 'node', framework: 'node' }), 'Node.js')
})
