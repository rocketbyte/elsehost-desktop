import { test } from 'node:test'
import assert from 'node:assert/strict'
import { AUTO_ROUTE, aliasFor, chooseConnection, hostInputProblem, hostTarget } from '../src/shared/logic.ts'
import type { Host, HostConnection } from '../src/shared/types.ts'

const lan: HostConnection = { id: 'lan', name: 'LAN', sshTarget: 'pc-lan' }
const remote: HostConnection = { id: 'remote', name: 'Remote', sshTarget: 'homelab' }

function host(fields: Partial<Host> = {}): Host {
  return {
    id: 'h1',
    kind: 'ssh',
    name: 'Homelab',
    addedAt: '2026-12-05T00:00:00Z',
    connections: [lan, remote],
    route: AUTO_ROUTE,
    activeConnectionId: 'lan',
    alias: 'elsehost-homelab',
    sshTarget: 'elsehost-homelab',
    ...fields
  }
}

test('aliasFor makes a readable alias, unlike the taken ones', () => {
  assert.equal(aliasFor('Home Lab!', new Set()), 'elsehost-home-lab')
  assert.equal(aliasFor('homelab', new Set(['elsehost-homelab'])), 'elsehost-homelab-2')
  assert.equal(aliasFor('***', new Set()), 'elsehost-host')
})

test('hostTarget is the alias, or the only connection’s target', () => {
  assert.equal(hostTarget(host()), 'elsehost-homelab')
  assert.equal(hostTarget(host({ alias: undefined, connections: [remote], activeConnectionId: 'remote' })), 'homelab')
})

test('chooseConnection takes the chosen one, or the first that answers', () => {
  assert.equal(chooseConnection([lan, remote], 'remote', 'lan', () => true), 'remote')
  assert.equal(chooseConnection([lan, remote], AUTO_ROUTE, 'remote', (c) => c.id === 'lan'), 'lan')
  assert.equal(chooseConnection([lan, remote], AUTO_ROUTE, 'lan', (c) => c.id === 'remote'), 'remote')
  // Without any that answer, the current one stays.
  assert.equal(chooseConnection([lan, remote], AUTO_ROUTE, 'remote', () => false), 'remote')
  // A chosen connection that's gone falls back to the first.
  assert.equal(chooseConnection([lan, remote], 'gone', 'remote', () => false), 'lan')
})

test('hostInputProblem accepts a good form and explains what’s wrong', () => {
  const others = [host({ id: 'h2', name: 'Pi', connections: [{ id: 'pi', name: 'pi', sshTarget: 'pi' }], alias: undefined })]
  const ok = { name: 'Homelab', connections: [lan, remote], route: AUTO_ROUTE }
  assert.equal(hostInputProblem(ok, others), undefined)
  assert.match(hostInputProblem({ ...ok, name: ' ' }, others)!, /name/)
  assert.match(hostInputProblem({ ...ok, connections: [] }, others)!, /Add a connection/)
  assert.match(hostInputProblem({ ...ok, connections: [lan, { ...remote, name: 'lan' }] }, others)!, /Two connections are named/)
  assert.match(hostInputProblem({ ...ok, connections: [lan, { ...remote, sshTarget: 'pc-lan' }] }, others)!, /listed twice/)
  assert.match(hostInputProblem({ ...ok, connections: [lan, { ...remote, sshTarget: '-oProxyCommand=x' }] }, others)!, /isn’t an SSH host/)
  assert.match(hostInputProblem({ ...ok, connections: [lan, { ...remote, sshTarget: 'elsehost-pi' }] }, others)!, /alias Elsehost defines/)
  assert.match(hostInputProblem({ ...ok, connections: [lan, { ...remote, sshTarget: 'pi' }] }, others)!, /already a connection of Pi/)
  assert.match(hostInputProblem({ ...ok, route: 'nope' }, others)!, /Choose which connection/)
})
