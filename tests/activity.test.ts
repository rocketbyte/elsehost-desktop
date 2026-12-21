import { test } from 'node:test'
import assert from 'node:assert/strict'
import { describeEntry, isRunEnd, isRunStart, processOfRun, splitActivity, transitionOf } from '../src/shared/activity.ts'

const line = (fields: Record<string, unknown>) =>
  JSON.stringify({ at: '2026-12-05T12:00:00Z', run: 'dnct-42', command: 'up', stream: 'stdout', text: 'x', ...fields })

test('splitActivity parses complete lines and keeps a torn last line', () => {
  const text = `${line({ stream: 'system', text: 'offload up devbox' })}\nnot json\n${line({ text: 'Starting...' })}\n{"at":"2026`
  const { entries, rest } = splitActivity(text)
  assert.equal(entries.length, 2)
  assert.equal(entries[1]?.text, 'Starting...')
  assert.equal(rest, '{"at":"2026')
  const next = splitActivity(rest + `-12-05T12:00:01Z","run":"dnct-42","command":"up","stream":"system","text":"Done.","outcome":"succeeded"}\n`)
  assert.equal(next.entries[0]?.outcome, 'succeeded')
  assert.equal(next.rest, '')
})

test('splitActivity skips lines that aren\'t entries', () => {
  assert.equal(splitActivity('{"a":1}\n[]\nnull\n' + line({ stream: 'other' }) + '\n').entries.length, 0)
})

test('runs start with the command and end with the outcome', () => {
  const [start, output, end] = splitActivity(
    [line({ stream: 'system', text: 'offload down' }), line({ text: 'Stopped.' }), line({ stream: 'system', text: 'Done.', outcome: 'succeeded' })].join('\n') + '\n'
  ).entries
  assert.ok(start && output && end)
  assert.equal(isRunStart(start), true)
  assert.equal(isRunStart(output), false)
  assert.equal(isRunStart(end), false)
  assert.equal(isRunEnd(end), true)
  assert.equal(isRunEnd(start), false)
})

test('processOfRun reads the writer\'s process ID', () => {
  assert.equal(processOfRun('dnct8u5sjtf4-42117'), 42117)
  assert.equal(processOfRun('garbage'), undefined)
  assert.equal(processOfRun('x-0'), undefined)
})

test('transitionOf maps commands to project states', () => {
  assert.equal(transitionOf('up'), 'starting')
  assert.equal(transitionOf('down'), 'stopping')
  assert.equal(transitionOf('remove'), 'stopping')
  assert.equal(transitionOf('start'), undefined)
})

test('describeEntry says where a run came from', () => {
  const [terminal, app, output] = splitActivity(
    [line({ stream: 'system', text: 'offload up devbox' }), line({ stream: 'system', text: 'offload down', client: 'Elsehost' }), line({ text: 'hi' })].join('\n') + '\n'
  ).entries
  assert.ok(terminal && app && output)
  assert.equal(describeEntry(terminal).text, '$ offload up devbox   (from a terminal)')
  assert.equal(describeEntry(app).text, '$ offload down   (from Elsehost)')
  assert.equal(describeEntry(output).text, 'hi')
  assert.equal(describeEntry(output).at, Date.parse('2026-12-05T12:00:00Z'))
})

test('runs logged by eh and, before the rename, by offload are both recognized', () => {
  const entry = (text: string) => ({ at: '2026-12-19T00:00:00Z', stream: 'system' as const, text, run: 'r-1', command: 'up' })
  assert.equal(isRunStart(entry('eh up devbox')), true)
  assert.equal(isRunStart(entry('offload up devbox')), true)
  assert.equal(isRunStart(entry('ehh up')), false)
  assert.equal(describeEntry({ ...entry('eh up devbox'), client: 'Elsehost' }).text, '$ eh up devbox   (from Elsehost)')
})
