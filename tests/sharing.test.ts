import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describeShare, errorRate, hostnameOf, shareForPort, sharePortsOf, statusClasses } from '../src/shared/shares.ts'
import { INVALID_TOKEN, TokenStore, parseTunnelToken, type Cipher } from '../src/main/tokens.ts'
import { migrate } from '../src/main/migrate.ts'
import { LOCAL_TARGET, hostInputProblem, isLocalHost, isValidSshTarget } from '../src/shared/logic.ts'
import type { RuntimeShare } from '../src/shared/types.ts'

const tunnelId = '0b5a1c2d-3e4f-4a5b-8c6d-7e8f9a0b1c2d'
const token = Buffer.from(JSON.stringify({ a: 'account', t: tunnelId.toUpperCase(), s: 'c2VjcmV0' })).toString('base64')

function share(fields: Partial<RuntimeShare> = {}): RuntimeShare {
  return { name: 'offload-share-demo-web-80', service: 'web', port: 80, localPort: 3000, mode: 'quick', urls: ['https://a-b-c.trycloudflare.com'], state: 'live', startedAt: '2026-12-19T00:00:00Z', ...fields }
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
  const saved = await store.save({ name: ' Staging ', token: `cloudflared service install ${token}` })
  assert.equal(saved.name, 'Staging')
  assert.equal(saved.tunnelId, tunnelId)
  assert.ok(!('secret' in saved))
  const text = await readFile(path, 'utf8')
  assert.ok(!text.includes(token), 'the token is not written in plain text')
  assert.equal((await stat(path)).mode & 0o777, 0o600)
  assert.deepEqual(await store.list(), [saved])
  assert.equal((await store.reveal(saved.id)).token, token)
  // A second store reads the same file.
  assert.equal((await new TokenStore(path, fakeCipher).reveal(saved.id)).token, token)
  await assert.rejects(store.save({ name: 'Other', token }), /already saved as “Staging”/)
  await assert.rejects(store.save({ name: 'staging', token: 'x' }), (error: Error) => error.message === INVALID_TOKEN)
  await store.remove(saved.id)
  assert.deepEqual(await store.list(), [])
  await assert.rejects(store.reveal(saved.id), /isn’t saved anymore/)
})

test('TokenStore saves nothing without the operating system’s encryption', async () => {
  const path = join(await mkdtemp(join(tmpdir(), 'elsehost-tokens-')), 'tunnel-tokens.json')
  const store = new TokenStore(path, { ...fakeCipher, available: () => false })
  await assert.rejects(store.save({ name: 'Staging', token }), /can’t keep secrets encrypted/)
  await assert.rejects(stat(path))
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
