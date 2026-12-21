import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { AnthropicKeyStore, INVALID_ANTHROPIC_KEY, SUBSCRIPTION_TOKEN, parseAnthropicKey } from '../src/main/anthropic-key.ts'

const KEY = 'sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789'
const cipher = (available = true) => ({
  available: () => available,
  encrypt: (text: string) => Buffer.from([...text].reverse().join(''), 'utf8'),
  decrypt: (data: Buffer) => [...data.toString('utf8')].reverse().join('')
})

test('Anthropic keys are checked without echoing them', () => {
  assert.equal(parseAnthropicKey(`  ${KEY}\n`), KEY)
  assert.throws(() => parseAnthropicKey('sk-ant-oat01-abcdefghijklmnopqrstuvwxyz'), { message: SUBSCRIPTION_TOKEN })
  for (const bad of ['', 'hello', 'sk-ant-short', 'sk-ant-api03-with a space inside']) {
    assert.throws(() => parseAnthropicKey(bad), { message: INVALID_ANTHROPIC_KEY })
  }
})

test('the key is saved encrypted, only for the user, and can be forgotten', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'elsehost-key-'))
  try {
    const path = join(folder, 'anthropic-key.json')
    const store = new AnthropicKeyStore(path, cipher())
    assert.deepEqual(await store.status(), { saved: false, canSave: true })
    assert.equal(await store.reveal(), undefined)
    await store.save(KEY)
    assert.ok(!readFileSync(path, 'utf8').includes(KEY), 'the file holds the key in plain text')
    if (process.platform !== 'win32') assert.equal(statSync(path).mode & 0o777, 0o600)
    assert.deepEqual(await store.status(), { saved: true, canSave: true })
    assert.equal(await store.reveal(), KEY)
    await store.forget()
    assert.deepEqual(await store.status(), { saved: false, canSave: true })
  } finally {
    rmSync(folder, { recursive: true, force: true })
  }
})

test('without the operating system’s encryption, the key isn’t saved', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'elsehost-key-'))
  try {
    const store = new AnthropicKeyStore(join(folder, 'anthropic-key.json'), cipher(false))
    assert.deepEqual(await store.status(), { saved: false, canSave: false })
    await assert.rejects(store.save(KEY))
    assert.equal(await store.reveal(), undefined)
  } finally {
    rmSync(folder, { recursive: true, force: true })
  }
})
