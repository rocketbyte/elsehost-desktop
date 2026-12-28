import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describeShare, errorRate, hostnameOf, shareForPort, sharePortsOf, statusClasses } from '../src/shared/shares.ts'
import { INVALID_API_TOKEN, INVALID_TOKEN, TokenStore, parseApiToken, parseTunnelToken, type Cipher } from '../src/main/tokens.ts'
import { migrate } from '../src/main/migrate.ts'
import { LOCAL_TARGET, hostInputProblem, isLocalHost, isValidSshTarget } from '../src/shared/logic.ts'
import type { CloudflareDomain, RuntimeShare } from '../src/shared/types.ts'
import { writeFile } from 'node:fs/promises'
import { canStopAlone, connectorsOf, hostLabelProblem, nextReadMs, shareKind, unsharedPorts } from '../src/shared/shares.ts'

const tunnelId = '0b5a1c2d-3e4f-4a5b-8c6d-7e8f9a0b1c2d'
const token = Buffer.from(JSON.stringify({ a: 'account', t: tunnelId.toUpperCase(), s: 'c2VjcmV0' })).toString('base64')

function share(fields: Partial<RuntimeShare> = {}): RuntimeShare {
  return { name: 'offload-share-demo-web-80', connector: 'offload-share-demo-web-80', service: 'web', port: 80, localPort: 3000, mode: 'quick', urls: ['https://a-b-c.trycloudflare.com'], state: 'live', startedAt: '2026-12-19T00:00:00Z', ...fields }
}

test('parseTunnelToken accepts a token or a copied command', () => {
  assert.deepEqual(parseTunnelToken(token), { token, tunnelId })
  assert.equal(parseTunnelToken(`  sudo cloudflared service install ${token}\n`).token, token)
  assert.equal(parseTunnelToken(`cloudflared tunnel run --token ${token} --loglevel info`).token, token)
  assert.equal(parseTunnelToken(token.replace(/=+$/, '')).tunnelId, tunnelId)
})

test('parseTunnelToken rejects other text without echoing it', () => {
  for (const bad of ['', 'hello', Buffer.from('{"a":"x","t":"nope","s":"y"}').toString('base64'), 'x'.repeat(5000), 'abc; rm -rf /']) {
    assert.throws(() => parseTunnelToken(bad), (error: Error) => error.message === INVALID_TOKEN)
  }
})

/** Reversible, and visibly not plain text. */
const fakeCipher: Cipher = {
  available: () => true,
  encrypt: (text) => Buffer.from(`enc:${Buffer.from(text).toString('hex')}`),
  decrypt: (data) => Buffer.from(data.toString().replace(/^enc:/, ''), 'hex').toString()
}

test('TokenStore keeps tokens encrypted, and lists them without the token', async () => {
  const path = join(await mkdtemp(join(tmpdir(), 'elsehost-tokens-')), 'tunnel-tokens.json')
  const store = new TokenStore(path, fakeCipher)
  const saved = await store.save({ kind: 'tunnel', name: ' Staging ', token: `cloudflared service install ${token}` })
  assert.equal(saved.name, 'Staging')
  assert.equal(saved.tunnelId, tunnelId)
  assert.equal(saved.kind, 'tunnel')
  assert.ok(!('secret' in saved) && !('fingerprint' in saved))
  const text = await readFile(path, 'utf8')
  assert.ok(!text.includes(token), 'the token is not written in plain text')
  // Windows has no Unix permissions: the file is protected by the user's profile folder, and the token by DPAPI.
  if (process.platform !== 'win32') assert.equal((await stat(path)).mode & 0o777, 0o600)
  assert.deepEqual(await store.list(), [saved])
  assert.equal((await store.reveal(saved.id)).token, token)
  // A second store reads the same file.
  assert.equal((await new TokenStore(path, fakeCipher).reveal(saved.id)).token, token)
  await assert.rejects(store.save({ kind: 'tunnel', name: 'Other', token }), /already saved as “Staging”/)
  await assert.rejects(store.save({ kind: 'tunnel', name: 'staging', token: 'x' }), (error: Error) => error.message === INVALID_TOKEN)
  await store.remove(saved.id)
  assert.deepEqual(await store.list(), [])
  await assert.rejects(store.reveal(saved.id), /isn’t saved anymore/)
})

test('TokenStore saves nothing without the operating system’s encryption', async () => {
  const path = join(await mkdtemp(join(tmpdir(), 'elsehost-tokens-')), 'tunnel-tokens.json')
  const store = new TokenStore(path, { ...fakeCipher, available: () => false })
  await assert.rejects(store.save({ kind: 'tunnel', name: 'Staging', token }), /can’t keep secrets encrypted/)
  await assert.rejects(stat(path))
})

const apiToken = 'AbCdEfGhIjKlMnOpQrStUvWxYz0123456789_-ab'
const domains: CloudflareDomain[] = [
  { name: 'example.com', accountId: 'acc1', accountName: 'Work', tunnels: true },
  { name: 'other.dev', accountId: 'acc2', accountName: 'Side', tunnels: false, problem: 'no tunnel permission' }
]

test('TokenStore keeps Cloudflare accounts with their domains', async () => {
  const path = join(await mkdtemp(join(tmpdir(), 'elsehost-tokens-')), 'tunnel-tokens.json')
  const store = new TokenStore(path, fakeCipher)
  assert.equal(await store.check({ kind: 'account', name: 'Work', token: ` ${apiToken}\n` }), apiToken)
  await assert.rejects(store.save({ kind: 'account', name: 'Work', token: apiToken }), /domains weren’t read/)
  const saved = await store.save({ kind: 'account', name: 'Work', token: apiToken }, domains)
  assert.equal(saved.kind, 'account')
  assert.deepEqual(saved.domains, domains)
  assert.ok(!(await readFile(path, 'utf8')).includes(apiToken), 'the API token is not written in plain text')
  assert.deepEqual(await store.reveal(saved.id), { kind: 'account', name: 'Work', token: apiToken })
  assert.equal((await store.accountFor('acc1'))?.id, saved.id)
  assert.equal(await store.accountFor('acc2'), undefined, 'an account the token can’t manage tunnels in is not used')
  await assert.rejects(store.check({ kind: 'account', name: 'Again', token: apiToken }), /already saved as “Work”/)
  const updated = await store.setDomains(saved.id, [domains[1]!])
  assert.equal(updated.domains?.length, 1)
  assert.equal(await store.accountFor('acc1'), undefined)
})

test('parseApiToken rejects other text without echoing it', () => {
  assert.equal(parseApiToken(`  ${apiToken} `), apiToken)
  for (const bad of ['', 'short', `${apiToken} extra`, token, 'x'.repeat(300)]) {
    assert.throws(() => parseApiToken(bad), (error: Error) => error.message === INVALID_API_TOKEN)
  }
})

test('TokenStore reads version 1 files as tunnels', async () => {
  const path = join(await mkdtemp(join(tmpdir(), 'elsehost-tokens-')), 'tunnel-tokens.json')
  const secret = fakeCipher.encrypt(token).toString('base64')
  const id = '9b2f8f0e-5d0c-4e8b-9a43-0c7b0f1d2e3f'
  await writeFile(path, JSON.stringify({ version: 1, tokens: [{ id, name: 'Old', tunnelId, addedAt: '2026-12-01T00:00:00Z', secret }] }))
  const store = new TokenStore(path, fakeCipher)
  assert.deepEqual(await store.list(), [{ id, name: 'Old', tunnelId, addedAt: '2026-12-01T00:00:00Z', kind: 'tunnel' }])
  assert.equal((await store.reveal(id)).token, token)
  await assert.rejects(store.save({ kind: 'tunnel', name: 'Copy', token }), /already saved as “Old”/)
})

test('share helpers group connectors and tell what can stop alone', () => {
  const tunnel = { connector: 'offload-tunnel-demo', mode: 'domain' as const, managed: true }
  const shares = [
    share(),
    share({ ...tunnel, name: 'api-demo.example.com', service: 'api', localPort: 8000 }),
    share({ ...tunnel, name: 'web-demo.example.com', localPort: 3001 })
  ]
  const groups = connectorsOf(shares)
  assert.deepEqual(
    groups.map((g) => [g.connector, g.shares.length]),
    [
      ['offload-share-demo-web-80', 1],
      ['offload-tunnel-demo', 2]
    ]
  )
  assert.equal(shareKind(shares[1]!), 'Custom domain')
  assert.equal(shareKind({ mode: 'domain', managed: false }), 'Custom domain · tunnel')
  assert.ok(canStopAlone(shares[0]!) && canStopAlone(shares[1]!))
  assert.ok(!canStopAlone({ mode: 'domain', managed: false }))
  const forwards = [3000, 8000, 9000].map((localPort) => ({ name: 'x', localPort, remotePort: localPort }))
  assert.deepEqual(
    unsharedPorts(forwards, shares).map((f) => f.localPort),
    [9000]
  )
  assert.equal(hostLabelProblem('demo-1'), undefined)
  for (const bad of ['', '-demo', 'demo-', 'a.b', 'Demo', 'x'.repeat(64)]) assert.ok(hostLabelProblem(bad), bad)
})

test('migrate makes older hosts SSH hosts', () => {
  const v1 = migrate({ version: 1, hosts: [{ id: 'h', name: 'n', addedAt: '', sshTarget: 'box' }], projects: [], settings: {} }) as {
    version: number
    hosts: Array<Record<string, unknown>>
  }
  assert.equal(v1.version, 3)
  assert.equal(v1.hosts[0]!.kind, 'ssh')
  assert.equal((v1.hosts[0]!.connections as Array<{ sshTarget: string }>)[0]!.sshTarget, 'box')
  const v2 = migrate({ version: 2, hosts: [{ id: 'h' }] }) as { version: number; hosts: Array<Record<string, unknown>> }
  assert.equal(v2.version, 3)
  assert.equal(v2.hosts[0]!.kind, 'ssh')
  const v3 = { version: 3, hosts: [{ id: 'h', kind: 'local' }] }
  assert.deepEqual(migrate(structuredClone(v3)), v3)
})

test('"local" is reserved for this computer', () => {
  assert.equal(LOCAL_TARGET, 'local')
  assert.ok(!isValidSshTarget('local'))
  assert.ok(isValidSshTarget('localhost'))
  assert.ok(isLocalHost({ kind: 'local' }))
  assert.ok(!isLocalHost({ kind: 'ssh' }))
  assert.match(hostInputProblem({ name: 'x', route: 'a', connections: [{ id: 'a', name: 'A', sshTarget: 'local' }] }, []) ?? '', /this computer/)
})

test('share helpers', () => {
  const shares = [share(), share({ name: 'api', service: 'api', port: 8000, localPort: 8000, label: 'api' })]
  assert.equal(shareForPort(shares, 3000)?.name, 'offload-share-demo-web-80')
  assert.equal(shareForPort(shares, 9999), undefined)
  const ports = sharePortsOf(
    [
      { name: 'b', localPort: 8000, remotePort: 8000 },
      { name: 'a', localPort: 3000, remotePort: 3000 },
      { name: 'c', localPort: 5432, remotePort: 5432 }
    ],
    shares
  )
  assert.deepEqual(
    ports.map((p) => [p.forward.localPort, p.share?.service]),
    [
      [3000, 'web'],
      [5432, undefined],
      [8000, 'api']
    ]
  )
  assert.equal(describeShare(share()), 'web:80')
  assert.equal(describeShare(share({ label: 'frontend' })), 'frontend')
  assert.equal(hostnameOf('https://a-b-c.trycloudflare.com/x'), 'a-b-c.trycloudflare.com')
  assert.equal(hostnameOf('not a url'), 'not a url')
  assert.equal(errorRate({ requests: 0, errors: 0 }), undefined)
  assert.equal(errorRate({ requests: 200, errors: 5 }), 0.025)
  const classes = statusClasses({ '200': 10, '204': 2, '301': 1, '404': 3, '502': 4, '999': 7, bogus: 1 })
  assert.equal(classes.total, 20)
  assert.deepEqual(
    classes.items.map((i) => i.count),
    [12, 1, 3, 4]
  )
})

test('shares are read often only while one starts, and ever less while a problem stays', () => {
  const read = (state: RuntimeShare['state'], unsettledReads = 0, pending = 0) =>
    nextReadMs({ shares: [share({ state })], pending: Array(pending).fill({ localPort: 3000, mode: 'quick' }) }, unsettledReads)
  assert.equal(read('live'), 60_000)
  assert.equal(nextReadMs({ shares: [], pending: [] }, 0), 60_000)
  assert.equal(read('live', 0, 1), 3_000)
  assert.deepEqual([1, 2, 3, 6, 500].map((reads) => read('error', reads)), [3_000, 6_000, 12_000, 60_000, 60_000])
  assert.equal(nextReadMs({ shares: [], pending: [], error: 'offline' }, 6), 60_000)
})
