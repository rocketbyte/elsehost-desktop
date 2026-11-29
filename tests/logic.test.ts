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
// Setup edits

import { describeStack, disabledApps, hasEdits, mergeConfig, noEdits } from '../src/shared/setup.ts'
import type { RuntimeDetection } from '../src/shared/types.ts'

const detection: RuntimeDetection = {
  apps: [
    { name: 'web', path: 'apps/web', language: 'node', framework: 'next', version: '22', workingDir: '.', command: 'pnpm dev', port: 3000, confidence: 'high', reasons: [] },
    { name: 'api', path: 'apps/api', language: 'node', workingDir: 'apps/api', command: 'pnpm start', port: 3000, confidence: 'low', reasons: [] }
  ],
  services: [{ name: 'postgres', kind: 'postgres', reason: 'api uses "pg"', envVars: ['DATABASE_URL'] }],
  steps: [],
  notes: [],
  ports: { web: 3000, api: 3001 },
  config: { version: 1, apps: { docs: { enabled: false }, web: { env: { A: '1' } } }, ignore: ['/tmp'] }
}

test('mergeConfig writes only what differs and keeps existing settings', () => {
  const edits = noEdits()
  assert.equal(hasEdits(edits), false)
  edits.apps.web = { command: 'pnpm dev', port: 3000, localPort: 3000 }
  edits.apps.api = { command: ' pnpm run dev ', port: 4000, localPort: 4100 }
  edits.apps.docs = { enabled: true }
  edits.services.postgres = { localPort: 15432 }
  assert.equal(hasEdits(edits), true)
  assert.deepEqual(mergeConfig(detection, edits), {
    version: 1,
    apps: { web: { env: { A: '1' } }, api: { command: 'pnpm run dev', port: 4000, localPort: 4100 } },
    services: { postgres: { localPort: 15432 } },
    ignore: ['/tmp']
  })
  // The input isn't modified.
  assert.deepEqual(detection.config?.apps?.docs, { enabled: false })
})

test('mergeConfig turns apps and services off and on', () => {
  const edits = noEdits()
  edits.apps.web = { enabled: false }
  edits.services.postgres = { enabled: false, localPort: null }
  const config = mergeConfig(detection, edits)
  assert.deepEqual(config.apps?.web, { enabled: false, env: { A: '1' } })
  assert.deepEqual(config.services, { postgres: { enabled: false } })
  assert.deepEqual(disabledApps(detection), ['docs'])
})

test('describeStack', () => {
  assert.equal(describeStack({ language: 'node', framework: 'next', version: '22' }), 'Next.js · Node.js 22')
  assert.equal(describeStack({ language: 'python', version: '3.13' }), 'Python 3.13')
  assert.equal(describeStack({ language: 'node', framework: 'node' }), 'Node.js')
})
