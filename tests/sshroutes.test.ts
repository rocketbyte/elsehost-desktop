import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { isDirect, parseSshOptions, renderRoutes, withInclude } from '../src/shared/sshroutes.ts'

// What `ssh -G` prints for a connection through a proxy, trimmed.
const remote = parseSshOptions(`host homelab
user dev
hostname devbox.example.com
port 22
identityfile ~/.ssh/id_ed25519
identityfile ~/.ssh/My Keys/work
proxycommand cloudflared access ssh --hostname %h
connecttimeout none
serveraliveinterval 0
serveralivecountmax 3
forwardagent yes
`)
const lan = parseSshOptions('host pc-lan\nuser dev\nhostname 10.0.0.23\nport 2222\nproxycommand none\n')

test('isDirect tells direct connections from ones through a proxy', () => {
  assert.equal(isDirect(lan), true)
  assert.equal(isDirect(remote), false)
})

test('renderRoutes writes an alias with the connection’s settings', () => {
  const text = renderRoutes([{ alias: 'elsehost-homelab', hostName: 'Homelab', connection: { id: 'r', name: 'Remote', sshTarget: 'homelab' }, options: remote }])
  assert.match(text, /^Host elsehost-homelab$/m)
  assert.match(text, /^ {2}hostname devbox\.example\.com$/m)
  assert.match(text, /^ {2}proxycommand cloudflared access ssh --hostname %h$/m)
  assert.match(text, /^ {2}identityfile "~\/\.ssh\/My Keys\/work"$/m)
  // A dead connection is noticed, and connecting doesn't wait forever.
  assert.match(text, /^ {2}serveraliveinterval 10$/m)
  assert.match(text, /^ {2}connecttimeout 15$/m)
  // Settings beyond reaching the host are left to the user's configuration.
  assert.doesNotMatch(text, /forwardagent/)
})

test('ssh reads the aliases as the connection', { skip: !hasSsh() }, () => {
  const dir = mkdtempSync(join(tmpdir(), 'elsehost-routes-'))
  const file = join(dir, 'config')
  writeFileSync(file, renderRoutes([{ alias: 'elsehost-homelab', hostName: 'Homelab', connection: { id: 'l', name: 'LAN', sshTarget: 'pc-lan' }, options: lan }]))
  const resolved = parseSshOptions(execFileSync('ssh', ['-F', file, '-G', 'elsehost-homelab'], { encoding: 'utf8' }))
  assert.equal(resolved.get('hostname')?.[0], '10.0.0.23')
  assert.equal(resolved.get('port')?.[0], '2222')
  assert.equal(resolved.get('user')?.[0], 'dev')
  assert.equal(resolved.get('proxycommand'), undefined)
})

test('withInclude adds the Include line once, at the top', () => {
  const added = withInclude('Host pi\n  HostName 10.0.0.5\n')!
  assert.match(added, /^# Added by Elsehost.*\nInclude ~\/\.elsehost\/ssh\/config\n\nHost pi/)
  assert.equal(withInclude(added), undefined)
  assert.equal(withInclude('include ~/.elsehost/ssh/config ~/.colima/ssh_config\n'), undefined)
})

function hasSsh(): boolean {
  try {
    execFileSync('ssh', ['-V'], { stdio: 'ignore' })
    return true
  } catch {
    return false
  }
}
