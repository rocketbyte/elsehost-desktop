// Puts the eh CLI on the PATH, so that what the app runs can also be used
// from a terminal, without installing anything else.
//
// The layout is the one the standalone installer (install.sh, install.ps1
// from rocketbyte/offload-releases) uses, so the two take turns cleanly:
//
//   macOS, Linux  ~/.local/share/offload/<version>/{eh,offload-agents.tar.gz}
//                 ~/.local/bin/{eh,elsehost,offload} -> the newest of those
//   Windows       %LOCALAPPDATA%\Programs\offload\{eh,elsehost,offload}.exe
//                 and offload-agents.tar.gz, on the user's PATH
//
// offload is the name from before the rename. Every install has it and it's
// never another program's, so it's the one the app keeps track of. eh and
// elsehost are added next to it, unless another program already has the
// name. Versions installed before the rename have offload in their folder
// instead of eh.
//
// The runtime is copied rather than linked into the app, so the command keeps
// working when the app moves, updates, or runs from a disk image or an
// AppImage. Elsehost only replaces an older copy of the same channel; a newer
// one (from the installer) is kept and the app uses it too (see
// runtime.ts). A binary someone copied by hand is never replaced without
// asking.

import { execFile } from 'node:child_process'
import { copyFile, chmod, link as fsLink, lstat, mkdir, readdir, readFile, readlink, realpath, rename, rm, symlink, writeFile, appendFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { app } from 'electron'
import type { CliState, CliStatus } from '@shared/types'
import { canReplace, channelOf, compareVersions, parseVersion, type Version } from '@shared/version'
import { AGENTS, bundledRuntimePath, childEnv, COMMAND_NAMES, EXECUTABLE, isExecutable, resetRuntime, runAt, versionAt } from './runtime'

const WINDOWS = process.platform === 'win32'
/** The command the app keeps track of (see above). */
const TRACKED = WINDOWS ? 'offload.exe' : 'offload'
/** The commands added next to it. */
const ALIASES = COMMAND_NAMES.filter((name) => name !== TRACKED)
/** Installed versions kept (macOS, Linux), so a daemon still running from the previous one keeps its files. */
const KEEP_VERSIONS = 2
/** Marks the lines Elsehost adds to a shell startup file. */
// The text is how earlier lines are found again, so it keeps its old wording.
const PATH_MARKER = '# Added by Elsehost: the offload command'

function locations() {
  if (WINDOWS) {
    const installDir = join(process.env.LOCALAPPDATA ?? join(homedir(), 'AppData', 'Local'), 'Programs', 'offload')
    return { binDir: installDir, command: join(installDir, TRACKED), versionsDir: installDir }
  }
  const binDir = join(homedir(), '.local', 'bin')
  return { binDir, command: join(binDir, TRACKED), versionsDir: join(homedir(), '.local', 'share', 'offload') }
}

interface Installed {
  /** The command's path, such as ~/.local/bin/offload. */
  path: string
  /** What a link points to. */
  target?: string
  /**
   * Whether Elsehost or the installer manages it: a link on macOS and Linux,
   * and the install folder's copy on Windows. Otherwise it's a binary that
   * someone copied by hand.
   */
  link: boolean
  version?: Version
  versionText?: string
}

async function inspectCommand(path: string): Promise<Installed | undefined> {
  const info = await lstat(path).catch(() => undefined)
  if (!info) return undefined
  const symbolic = info.isSymbolicLink()
  const link = WINDOWS || symbolic
  const target = symbolic ? await realpath(path).catch(() => undefined) : path
  if (!target || !(await isExecutable(target))) return { path, link, target: symbolic ? await readlink(path).catch(() => undefined) : undefined }
  const versionText = await versionAt(target, true)
  return { path, link, target: symbolic ? target : undefined, version: parseVersion(versionText), versionText }
}

/** Runs the runtime without waiting long; daemon commands fail quietly. */
function quietly(path: string, args: string[]): Promise<boolean> {
  return runAt(path, args, { timeoutMs: 20_000 }).then(
    (result) => result.code === 0,
    () => false
  )
}

/** Copies the bundled runtime (CLI and agents) into a folder, atomically. */
async function copyRuntime(destination: string): Promise<void> {
  const source = dirname(bundledRuntimePath())
  const partial = `${destination}.partial`
  await rm(partial, { recursive: true, force: true })
  await mkdir(partial, { recursive: true })
  await copyFile(join(source, EXECUTABLE), join(partial, EXECUTABLE))
  await copyFile(join(source, AGENTS), join(partial, AGENTS))
  if (!WINDOWS) await chmod(join(partial, EXECUTABLE), 0o755)
  await rm(destination, { recursive: true, force: true })
  await rename(partial, destination)
}

/** Removes all but the newest installed versions (macOS, Linux). */
async function pruneVersions(versionsDir: string, keep: string): Promise<void> {
  const entries = await readdir(versionsDir).catch(() => [] as string[])
  const installed = entries
    .filter((name) => !name.endsWith('.partial'))
    .map((name) => ({ name, version: parseVersion(name) }))
    .filter((entry): entry is { name: string; version: Version } => Boolean(entry.version))
    .sort((a, b) => compareVersions(b.version, a.version))
  for (const entry of installed.slice(KEEP_VERSIONS)) {
    if (entry.name !== keep) await rm(join(versionsDir, entry.name), { recursive: true, force: true })
  }
}

/**
 * Installs the bundled runtime as the terminal's offload. The daemon of the
 * replaced version is restarted with the new one: a runtime only talks to a
 * daemon of its own version, and running projects' sessions are saved and
 * resume.
 */
async function install(own: string, previous: Installed | undefined): Promise<void> {
  const { binDir, command, versionsDir } = locations()
  // Only a daemon of the same channel is replaced; a development build's
  // daemon is a separate one and keeps running.
  const ownVersion = parseVersion(own)
  const previousBinary = previous?.target ?? previous?.path
  const sameChannel = Boolean(previous?.version && ownVersion && channelOf(previous.version) === channelOf(ownVersion))
  const restart = sameChannel && previousBinary && (await isExecutable(previousBinary)) ? await quietly(previousBinary, ['daemon', 'stop']) : false

  if (WINDOWS) {
    await mkdir(binDir, { recursive: true })
    const source = dirname(bundledRuntimePath())
    const main = join(binDir, EXECUTABLE)
    await copyFile(join(source, EXECUTABLE), main)
    await copyFile(join(source, AGENTS), join(binDir, AGENTS))
    for (const name of COMMAND_NAMES) if (name !== EXECUTABLE) await windowsAlias(main, join(binDir, name))
    await addWindowsPath(binDir)
  } else {
    const destination = join(versionsDir, own)
    if ((await versionAt(join(destination, EXECUTABLE), true)) !== own) await copyRuntime(destination)
    await mkdir(binDir, { recursive: true })
    // A binary copied by hand is kept next to it, as the installer does.
    if (previous && !previous.link && (await lstat(command).catch(() => undefined))) {
      await rename(command, `${command}.old`)
      await rename(join(binDir, AGENTS), join(binDir, `${AGENTS}.old`)).catch(() => undefined)
    }
    await link(join(destination, EXECUTABLE), command)
    await linkAliases(join(destination, EXECUTABLE))
    await pruneVersions(versionsDir, own)
  }
  resetRuntime()
  if (restart) await quietly(command, ['daemon', 'start'])
}

/** Points a command at a runtime, atomically (macOS, Linux). */
async function link(target: string, command: string): Promise<void> {
  const temporary = `${command}.elsehost-${process.pid}`
  await rm(temporary, { force: true })
  await symlink(target, temporary)
  await rename(temporary, command)
}

/** Whether a command is free for the app to point at the runtime: missing, or a link into the runtime's versions. */
async function isOurs(command: string): Promise<boolean> {
  const info = await lstat(command).catch(() => undefined)
  if (!info) return true
  if (!info.isSymbolicLink()) return false
  const target = await readlink(command).catch(() => '')
  return target.startsWith(locations().versionsDir + '/')
}

/** Points eh and elsehost at a runtime, leaving alone a command of another program's (macOS, Linux). */
async function linkAliases(target: string): Promise<void> {
  const { binDir } = locations()
  for (const name of ALIASES) {
    const command = join(binDir, name)
    if (await isOurs(command)) await link(target, command)
  }
}

/** Makes another name for the runtime on Windows: a hard link, or a copy where links aren't possible. */
async function windowsAlias(main: string, alias: string): Promise<void> {
  await rm(alias, { force: true })
  await fsLink(main, alias).catch(() => copyFile(main, alias))
}

/** Adds a folder to the user's PATH on Windows, if it isn't there. */
function addWindowsPath(dir: string): Promise<void> {
  // The folder is passed in the environment, never in the script text.
  const script =
    "$d = $env:ELSEHOST_BIN_DIR; $p = [Environment]::GetEnvironmentVariable('Path', 'User'); " +
    "$e = @($p -split ';' | Where-Object { $_ }); " +
    "if ($e -notcontains $d) { [Environment]::SetEnvironmentVariable('Path', (($e + $d) -join ';'), 'User') }"
  return new Promise((resolve, reject) => {
    execFile(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script],
      { env: { ...childEnv(), ELSEHOST_BIN_DIR: dir }, windowsHide: true, timeout: 30_000 },
      (error) => (error ? reject(error) : resolve())
    )
  })
}

let shellPath: Promise<string[]> | undefined

/** The PATH a new terminal gets, which GUI apps on macOS don't inherit. */
function loginShellPath(): Promise<string[]> {
  if (WINDOWS) {
    return new Promise((resolve) =>
      execFile(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-Command', "[Environment]::GetEnvironmentVariable('Path', 'User') + ';' + [Environment]::GetEnvironmentVariable('Path', 'Machine')"],
        { windowsHide: true, timeout: 15_000 },
        (error, stdout) => resolve(error ? [] : stdout.trim().split(';').filter(Boolean))
      )
    )
  }
  shellPath ??= new Promise((resolve) => {
    const shell = process.env.SHELL || '/bin/sh'
    execFile(shell, ['-ilc', 'printf "\\n__PATH__%s\\n" "$PATH"'], { env: childEnv(), timeout: 8_000 }, (error, stdout) => {
      const line = stdout.split('\n').find((l) => l.startsWith('__PATH__'))
      if (error && !line) shellPath = undefined
      resolve(line ? line.slice('__PATH__'.length).split(':').filter(Boolean) : [])
    })
  })
  return shellPath
}

/** The shell startup file that PATH changes go in. */
function shellStartupFile(): { file: string; line: string } {
  const shell = basename(process.env.SHELL ?? '')
  const home = homedir()
  if (shell === 'fish') return { file: join(home, '.config', 'fish', 'conf.d', 'offload.fish'), line: 'fish_add_path -g $HOME/.local/bin' }
  const line = 'export PATH="$HOME/.local/bin:$PATH"'
  if (shell === 'zsh') return { file: join(home, '.zshrc'), line }
  if (shell === 'bash') return { file: join(home, process.platform === 'darwin' ? '.bash_profile' : '.bashrc'), line }
  return { file: join(home, '.profile'), line }
}

function stateFor(installed: Installed | undefined, own: Version | undefined): CliState {
  if (!installed) return 'missing'
  if (!installed.version) return 'broken'
  if (!own) return 'installed'
  if (channelOf(installed.version) !== channelOf(own)) return 'other-channel'
  const order = compareVersions(installed.version, own)
  if (order > 0) return 'newer'
  if (order < 0) return installed.link ? 'outdated' : 'unmanaged'
  return 'installed'
}

/** Where the terminal's offload stands, for Settings. */
export async function cliStatus(): Promise<CliStatus> {
  const { binDir, command } = locations()
  const bundled = bundledRuntimePath()
  const bundledVersion = (await isExecutable(bundled)) ? await versionAt(bundled) : undefined
  const installed = await inspectCommand(command)
  const pathDirs = await loginShellPath()
  const onPath = pathDirs.length === 0 ? true : pathDirs.some((dir) => dir.replace(/[\\/]+$/, '').toLowerCase() === binDir.toLowerCase())
  const startup = WINDOWS ? undefined : shellStartupFile()
  return {
    command: installed ? { path: installed.path, target: installed.target, version: installed.versionText } : undefined,
    bundledVersion,
    state: app.isPackaged || installed ? stateFor(installed, parseVersion(bundledVersion)) : 'unavailable',
    onPath,
    binDir,
    pathHint: !onPath && startup ? `echo '${startup.line}' >> ${startup.file.replace(homedir(), '~')}` : undefined
  }
}

/**
 * Makes sure the terminal has an offload at least as new as the app's, at
 * startup. It never replaces a binary copied by hand or one of another
 * channel; Settings offers that (see useBundled).
 */
export async function ensureCli(): Promise<void> {
  if (!app.isPackaged || process.env.ELSEHOST_SKIP_CLI_INSTALL === '1') return
  const bundled = bundledRuntimePath()
  if (!(await isExecutable(bundled))) return
  const ownText = await versionAt(bundled)
  const own = parseVersion(ownText)
  if (!own || !ownText) return
  const { binDir, command } = locations()
  const installed = await inspectCommand(command)
  const state = stateFor(installed, own)
  if (state === 'missing' || state === 'outdated' || (state === 'broken' && installed?.link)) {
    await install(ownText, installed)
  } else if (WINDOWS && installed?.version && canReplace(installed.version, own)) {
    await addWindowsPath(binDir)
  } else if (!WINDOWS && state === 'installed' && installed?.link && installed.target) {
    // Installed before the rename, or by an installer that found eh taken:
    // add the new names that are free now.
    await linkAliases(installed.target)
  }
}

/** Installs the app's runtime for the terminal even over a hand-copied or other-channel one. */
export async function useBundled(): Promise<void> {
  const bundled = bundledRuntimePath()
  const ownText = (await isExecutable(bundled)) ? await versionAt(bundled) : undefined
  if (!ownText || !parseVersion(ownText)) throw new Error('Elsehost’s runtime is missing. Reinstall the app.')
  await install(ownText, await inspectCommand(locations().command))
}

/** Adds ~/.local/bin to the PATH in the shell's startup file (macOS, Linux). */
export async function addToPath(): Promise<string> {
  if (WINDOWS) {
    await addWindowsPath(locations().binDir)
    return 'your user PATH'
  }
  const { file, line } = shellStartupFile()
  const current = await readFile(file, 'utf8').catch(() => '')
  if (!current.includes(PATH_MARKER)) {
    await mkdir(dirname(file), { recursive: true })
    if (current) await appendFile(file, `${current.endsWith('\n') ? '' : '\n'}\n${PATH_MARKER}\n${line}\n`)
    else await writeFile(file, `${PATH_MARKER}\n${line}\n`)
  }
  shellPath = undefined
  return file.replace(homedir(), '~')
}
