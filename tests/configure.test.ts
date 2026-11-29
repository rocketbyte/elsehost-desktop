import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parseConfigureEvent } from '../src/shared/configure.ts'

test('parseConfigureEvent reads v1 events', () => {
  assert.deepEqual(parseConfigureEvent('{"v":1,"kind":"read","title":"Read package.json"}'), {
    v: 1,
    kind: 'read',
    title: 'Read package.json',
    detail: undefined,
    failed: false
  })
  const failed = parseConfigureEvent('{"v":1,"kind":"validate","title":"offload.yml has 1 problem","detail":"x","failed":true,"extra":1}')
  assert.equal(failed?.failed, true)
  assert.equal(failed?.detail, 'x')
})

test('parseConfigureEvent ignores other lines', () => {
  for (const line of ['', 'not json', '[]', 'null', '{"v":2,"kind":"read","title":"x"}', '{"v":1,"kind":"read"}', '{"error":"boom"}']) {
    assert.equal(parseConfigureEvent(line), undefined, line)
  }
})

test('parseConfigureEvent bounds long text', () => {
  const event = parseConfigureEvent(JSON.stringify({ v: 1, kind: 'note', title: 'a'.repeat(5000), detail: 'b'.repeat(9000) }))
  assert.equal(event?.title.length, 2000)
  assert.equal(event?.detail?.length, 4000)
})
