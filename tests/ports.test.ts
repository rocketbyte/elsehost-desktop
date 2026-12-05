import { test } from 'node:test'
import assert from 'node:assert/strict'
import { describeHolder, portLabel, validatePortChoices } from '../src/shared/ports.ts'
import type { PortConflict } from '../src/shared/types.ts'

const conflict = (port: number, extra: Partial<PortConflict> = {}): PortConflict => ({
  service: 'dev',
  port,
  declared: port,
  local: true,
  server: false,
  ...extra
})

test('validatePortChoices accepts free, distinct, unprivileged ports', () => {
  const conflicts = [conflict(3000), conflict(3001)]
  assert.deepEqual(validatePortChoices(conflicts, { 3000: '3007', 3001: ' 3008 ' }, [3002]), {})
})

test('validatePortChoices explains each mistake', () => {
  const conflicts = [conflict(3000), conflict(3001), conflict(3002), conflict(3003), conflict(3004), conflict(3005), conflict(3006)]
  const errors = validatePortChoices(
    conflicts,
    { 3000: '', 3001: '80', 3002: '3003', 3003: '4000', 3004: '5000', 3005: '5000', 3006: '3000;rm' },
    [4000]
  )
  assert.deepEqual(errors, {
    3000: 'Enter a port number.',
    3001: 'Use a port from 1024 to 65535.',
    3002: 'Port 3003 is taken too.',
    3003: 'Port 4000 is another of this project’s ports.',
    3005: 'Port 5000 is chosen twice.',
    3006: 'Enter a port number.'
  })
  assert.deepEqual(validatePortChoices([conflict(3000)], { 3000: '70000' }, []), { 3000: 'Use a port from 1024 to 65535.' })
})

test('describeHolder names who holds a port', () => {
  assert.equal(describeHolder(conflict(3000, { heldBy: { projectId: 'x', name: 'DHC-Monorepo' } }), 'homelab'), 'Used by DHC-Monorepo')
  assert.equal(describeHolder(conflict(3000), 'homelab'), 'Used by another app on this computer')
  assert.equal(describeHolder(conflict(3000, { local: false, server: true, serverProject: 'blog' }), 'homelab'), 'Used by blog on homelab')
  assert.equal(
    describeHolder(conflict(3000, { server: true }), 'homelab'),
    'Used by another app on this computer and by something on homelab'
  )
})

test('portLabel names the process of a sandbox', () => {
  assert.equal(portLabel({ service: 'dev', process: 'web' }), 'dev › web')
  assert.equal(portLabel({ service: 'db' }), 'db')
})
