import { test } from 'node:test'
import assert from 'node:assert/strict'
import { canReplace, channelOf, compareVersions, formatVersion, parseVersion } from '../src/shared/version.ts'

const v = (text: string) => {
  const parsed = parseVersion(text)
  assert.ok(parsed, text)
  return parsed
}

test('parseVersion reads plain, tagged, and command output versions', () => {
  assert.deepEqual(parseVersion('0.20.0'), { major: 0, minor: 20, patch: 0, tag: '' })
  assert.deepEqual(parseVersion('v1.2.3-beta1'), { major: 1, minor: 2, patch: 3, tag: 'beta1' })
  assert.deepEqual(parseVersion('Offload version 0.20.0-dev\n'), { major: 0, minor: 20, patch: 0, tag: 'dev' })
  assert.equal(parseVersion('unknown'), undefined)
  assert.equal(parseVersion(undefined), undefined)
  assert.equal(formatVersion(v('0.20.0-dev')), '0.20.0-dev')
})

test('compareVersions follows semantic versioning', () => {
  assert.ok(compareVersions(v('0.20.0'), v('0.19.9')) > 0)
  assert.ok(compareVersions(v('0.20.0-dev'), v('0.20.0')) < 0)
  assert.ok(compareVersions(v('0.20.0-beta2'), v('0.20.0-beta1')) > 0)
  assert.equal(compareVersions(v('1.0.0'), v('1.0.0')), 0)
})

test('channelOf separates development builds', () => {
  assert.equal(channelOf(v('0.20.0-dev')), 'dev')
  assert.equal(channelOf(v('0.20.0-beta1')), 'release')
  assert.equal(channelOf(v('0.20.0')), 'release')
})

test('canReplace accepts the same or newer runtimes of the same channel and major version', () => {
  const own = v('0.20.0')
  assert.equal(canReplace(v('0.20.0'), own), true)
  assert.equal(canReplace(v('0.21.3'), own), true)
  assert.equal(canReplace(v('0.19.0'), own), false, 'older')
  assert.equal(canReplace(v('0.21.0-dev'), own), false, 'a development build uses another daemon')
  assert.equal(canReplace(v('1.0.0'), own), false, 'another major version')
  assert.equal(canReplace(v('0.20.1-dev'), v('0.20.0-dev')), true)
})
