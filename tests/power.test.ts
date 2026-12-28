import { test } from 'node:test'
import assert from 'node:assert/strict'
import { NO_POWER, cleanPower, describePower, type PowerSettings } from '../src/shared/power.ts'

const all: PowerSettings = {
  on: ' wake ',
  off: 'sleep',
  autoOn: true,
  autoOff: true,
  schedule: { days: ['fri', 'mon', 'tue', 'wed', 'thu'], time: '08:00' }
}

test('cleanPower drops what has no command to run', () => {
  assert.deepEqual(cleanPower(all), { ...all, on: 'wake', schedule: { days: ['mon', 'tue', 'wed', 'thu', 'fri'], time: '08:00' } })
  assert.deepEqual(cleanPower({ ...all, on: ' ' }), { ...all, on: '', autoOn: false, schedule: undefined })
  assert.equal(cleanPower({ ...all, off: '' }).autoOff, false)
  assert.equal(cleanPower({ ...all, schedule: { days: [], time: '08:00' } }).schedule, undefined)
})

test('describePower says when a host turns on and off', () => {
  assert.equal(describePower(all), 'Turns on when a project starts · off when the last project stops · on at 08:00, Mon–Fri')
  assert.equal(describePower({ ...NO_POWER, on: 'wake', schedule: { days: ['sun', 'sat'], time: '10:00' } }), 'Turns on at 10:00, Sat, Sun')
  assert.equal(describePower({ ...NO_POWER, on: 'wake' }), 'Turns on and off only when you choose')
})
