// SSH aliases for hosts with several connections.
//
// A host with several connections (such as one over the local network and
// one over the internet) gets an alias, such as elsehost-homelab, that points
// at the connection in use. Projects reach the host through the alias, so
// switching connections only changes what it points at: the runtime then
// reconnects (see "offload reconnect"), and forwarded ports stay open.
//
// The aliases live in ~/.elsehost/ssh/config, which ~/.ssh/config includes
// (Elsehost adds one Include line at its top, as tools such as OrbStack and
// Colima do), so ssh in a terminal, and the runtime, use them too. Each alias
// carries the connection's own settings, as `ssh -G` resolves them from the
// user's configuration (its address, user, port, keys, and proxy), so a
// connection behaves the same through the alias as it does directly. The
// text itself is made by src/shared/sshroutes.ts.

import { execFile } from 'node:child_process'
import { chmod, copyFile, lstat, mkdir, readFile, realpath, rename, stat, writeFile } from 'node:fs/promises'
import { connect } from 'node:net'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { isValidSshTarget } from '@shared/logic'
import { firstOption, parseSshOptions, renderRoutes, withInclude, type Route, type SshOptions } from '@shared/sshroutes'

export { isDirect, type Route, type SshOptions } from '@shared/sshroutes'

/** Where Elsehost writes the aliases. */
export function routesPath(home = homedir()): string {
  return join(home, '.elsehost', 'ssh', 'config')
}

/** Resolves how ssh reaches a target, from the user's configuration. */
export function resolveSshTarget(target: string): Promise<SshOptions> {
  if (!isValidSshTarget(target)) return Promise.reject(new Error(`Invalid SSH target: ${target}`))
  return new Promise((resolve, reject) => {
    execFile('ssh', ['-G', target], { timeout: 10_000, windowsHide: true }, (error, stdout, stderr) => {
      if (error) reject(new Error(stderr.trim() || error.message))
      else resolve(parseSshOptions(stdout))
    })
  })
}

/**
 * Whether a direct connection's address answers within the timeout. Only the
 * address is checked (not a login), so it's quick enough to run often.
 */
export function addressAnswers(options: SshOptions, timeoutMs = 1500): Promise<boolean> {
  const host = firstOption(options, 'hostname')
  const port = Number(firstOption(options, 'port') ?? 22)
  if (!host || !Number.isInteger(port)) return Promise.resolve(false)
  return new Promise((resolve) => {
    const socket = connect({ host, port, timeout: timeoutMs })
    const done = (answered: boolean): void => {
      socket.destroy()
      resolve(answered)
    }
    socket.once('connect', () => done(true))
    socket.once('timeout', () => done(false))
    socket.once('error', () => done(false))
  })
}

/**
 * Whether a connection logs in, without asking for anything. It's the check
 * for connections through a proxy or a jump host, whose address alone says
 * nothing.
 */
export function loginAnswers(target: string, timeoutSeconds = 8): Promise<boolean> {
  if (!isValidSshTarget(target)) return Promise.resolve(false)
  return new Promise((resolve) => {
    execFile(
      'ssh',
      ['-o', 'BatchMode=yes', '-o', `ConnectTimeout=${timeoutSeconds}`, '-T', target, 'true'],
      { timeout: (timeoutSeconds + 7) * 1000, windowsHide: true },
      (error) => resolve(!error)
    )
  })
}

/** Writes a file atomically, with the given mode. */
async function writeAtomically(path: string, text: string, mode: number): Promise<void> {
  const temporary = `${path}.elsehost-${process.pid}.tmp`
  await writeFile(temporary, text, { encoding: 'utf8', mode })
  await chmod(temporary, mode)
  await rename(temporary, path)
}

/**
 * Writes the aliases and makes sure ~/.ssh/config includes them. The first
 * time ~/.ssh/config is changed, it's copied to config.elsehost-backup.
 */
export async function writeRoutes(routes: readonly Route[], home = homedir()): Promise<void> {
  const path = routesPath(home)
  await mkdir(dirname(path), { recursive: true, mode: 0o700 })
  await writeAtomically(path, renderRoutes(routes), 0o600)
  if (routes.length === 0) return

  const sshDir = join(home, '.ssh')
  await mkdir(sshDir, { recursive: true, mode: 0o700 })
  // A config kept elsewhere (such as in a dotfiles repository) and linked
  // into ~/.ssh is changed where it is.
  const linked = join(sshDir, 'config')
  const config = (await lstat(linked).catch(() => undefined))?.isSymbolicLink() ? await realpath(linked) : linked
  const text = await readFile(config, 'utf8').catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return ''
    throw error
  })
  const updated = withInclude(text)
  if (updated === undefined) return
  const backup = `${config}.elsehost-backup`
  if (text && !(await stat(backup).catch(() => undefined))) await copyFile(config, backup)
  const mode = (await stat(config).catch(() => undefined))?.mode
  await writeAtomically(config, updated, mode ? mode & 0o777 : 0o600)
}
