import { test } from 'node:test'
import assert from 'node:assert/strict'
import { PROJECT_FILE, projectFileName } from '../src/shared/manifest.ts'

test('the project file is named after the one the runtime read', () => {
  assert.equal(projectFileName({ projectFile: '/work/shop/elsehost.yml' }), 'elsehost.yml')
  // Projects from before the rename keep their offload.yml.
  assert.equal(projectFileName({ projectFile: '/work/shop/offload.yml' }), 'offload.yml')
  assert.equal(projectFileName({ projectFile: 'C:\\work\\shop\\offload.yaml' }), 'offload.yaml')
  assert.equal(
    projectFileName({ manifest: { file: '/work/shop/offload.yml', exists: true, valid: true, problems: [], services: [], hooks: [] } }),
    'offload.yml'
  )
  // New projects, and plans that don't say, get the current name.
  assert.equal(projectFileName({}), PROJECT_FILE)
  assert.equal(projectFileName(undefined), 'elsehost.yml')
})
