import { test } from 'node:test'
import assert from 'node:assert/strict'
import { PROJECT_FILE, projectFileName } from '../src/shared/manifest.ts'

test('the project file is named after the one the runtime read', () => {
  assert.equal(projectFileName({ projectFile: '/work/shop/elsehost.yaml' }), 'elsehost.yaml')
  // Projects from before the rename keep their offload.yml.
  assert.equal(projectFileName({ projectFile: '/work/shop/offload.yml' }), 'offload.yml')
  assert.equal(projectFileName({ projectFile: 'C:\\work\\shop\\offload.yaml' }), 'offload.yaml')
  assert.equal(
    projectFileName({ manifest: { file: '/work/shop/offload.yml', exists: true, valid: true, problems: [], services: [], hooks: [] } }),
    'offload.yml'
  )
  // New projects, and plans that don't say, get the current name.
  assert.equal(projectFileName({}), PROJECT_FILE)
  assert.equal(projectFileName(undefined), 'elsehost.yaml')
})

test('the state folder is .elsehost, or .offload until the runtime renames it', async () => {
  const { mkdtempSync, mkdirSync, renameSync, rmSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const { stateDir, PROJECT_FILES } = await import('../src/main/project-file.ts')
  const folder = mkdtempSync(join(tmpdir(), 'elsehost-state-'))
  try {
    assert.equal(stateDir(folder), '.elsehost')
    mkdirSync(join(folder, '.offload'))
    assert.equal(stateDir(folder), '.offload')
    renameSync(join(folder, '.offload'), join(folder, '.elsehost'))
    assert.equal(stateDir(folder), '.elsehost')
    assert.equal(PROJECT_FILES[0], 'elsehost.yaml')
  } finally {
    rmSync(folder, { recursive: true, force: true })
  }
})
