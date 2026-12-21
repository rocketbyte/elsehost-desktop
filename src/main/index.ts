// Elsehost main process entry point.

import { join } from 'node:path'
import { app, BrowserWindow, nativeTheme, safeStorage } from 'electron'
import { Channels, type AppNotice } from '@shared/types'
import { ensureCli } from './cli'
import { Configure } from './configure'
import { registerIpc } from './ipc'
import { Live } from './live'
import { Routing } from './routing'
import { Shares } from './shares'
import { runJson, setRuntimeOverride } from './runtime'
import { hardenSessions, registerAppProtocol, registerSchemes } from './security'
import { Store } from './store'
import { AnthropicKeyStore } from './anthropic-key'
import { TokenStore, type Cipher } from './tokens'
import { startAutoUpdates } from './updater'
import { createMainWindow } from './window'

app.setName('Elsehost')

// --user-data-dir=<path> runs a separate profile (for testing or a second
// account). It must be applied before the single-instance lock is taken.
const userDataOverride = app.commandLine.getSwitchValue('user-data-dir')
if (userDataOverride) app.setPath('userData', userDataOverride)
if (process.platform === 'win32') app.setAppUserModelId('com.rocketbyte.elsehost')

// One instance only: a second launch focuses the existing window.
if (!app.requestSingleInstanceLock()) {
  app.quit()
} else {
  registerSchemes()
  void main()
}

async function main(): Promise<void> {
  await app.whenReady()
  hardenSessions()
  registerAppProtocol()

  const store = new Store()
  await store.load()
  nativeTheme.themeSource = store.get().settings.theme
  setRuntimeOverride(store.get().settings.runtimePath)

  let window: BrowserWindow | undefined
  const send = (channel: string, payload: unknown): void => {
    if (window && !window.isDestroyed()) window.webContents.send(channel, payload)
  }

  // Secrets (tunnel tokens, the Anthropic API key) are encrypted with the
  // operating system's keys. On Linux without a keyring, Electron falls back
  // to a fixed key ("basic_text"), which only obfuscates: secrets aren't
  // saved then.
  const cipher: Cipher = {
    available: () =>
      safeStorage.isEncryptionAvailable() && (process.platform !== 'linux' || !['basic_text', 'unknown'].includes(safeStorage.getSelectedStorageBackend())),
    encrypt: (text) => safeStorage.encryptString(text),
    decrypt: (data) => safeStorage.decryptString(data)
  }
  const tokens = new TokenStore(join(app.getPath('userData'), 'tunnel-tokens.json'), cipher)
  const anthropicKey = new AnthropicKeyStore(join(app.getPath('userData'), 'anthropic-key.json'), cipher)
  const shares = new Shares(
    () => {
      const states = new Map(live.snapshot().projects.map((p) => [p.projectId, p.state]))
      return store.get().projects.map((p) => ({ id: p.id, path: p.path, running: states.get(p.id) === 'running' }))
    },
    tokens,
    { changed: (projectShares) => send(Channels.shares, projectShares) }
  )
  const live = new Live(store, {
    hostStatus: (status) => send(Channels.hostStatus, status),
    projectStatus: (status) => {
      send(Channels.projectStatus, status)
      // Shares start and stop with their project.
      shares.reconcile()
    },
    logs: (lines) => send(Channels.log, lines),
    activity: (source, lines) => send(Channels.activity, { source, lines })
  })
  store.subscribe((state) => {
    send(Channels.stateChanged, state)
    shares.reconcile()
  })
  const configure = new Configure((update) => send(Channels.configure, update))
  const routing = new Routing(store, {
    switched: (host, connection, automatic) =>
      send(Channels.notice, {
        kind: 'info',
        title: `${host.name} now uses ${connection.name}`,
        message: automatic ? `It answers first (${connection.sshTarget}). Running projects moved over; their ports stayed open.` : `Running projects moved over; their ports stayed open.`
      } satisfies AppNotice),
    reconnect: async (server) => {
      await runJson(['reconnect', '--json', server], { timeoutMs: 120_000 })
    },
    failed: (message) => send(Channels.notice, { kind: 'error', title: 'Couldn’t switch connections', message } satisfies AppNotice)
  })
  registerIpc(store, live, configure, routing, shares, tokens, anthropicKey)

  const open = (): void => {
    window = createMainWindow((visible) => {
      live.setVisible(visible)
      shares.setVisible(visible)
    })
    // offload.yml may have been edited in another app.
    window.on('focus', () => live.refreshProjects())
    window.on('closed', () => {
      window = undefined
      live.setVisible(false)
      shares.setVisible(false)
    })
  }
  open()
  live.start()
  routing.start()
  startAutoUpdates()
  // Put offload on the PATH (or update it) without delaying the window. A
  // new runtime is then used for the projects' next refresh.
  void ensureCli().catch((error: unknown) => console.error('Unable to install the eh command:', error))

  app.on('second-instance', () => {
    if (!window) return open()
    if (window.isMinimized()) window.restore()
    window.focus()
  })
  app.on('activate', () => {
    if (!window) open()
  })
  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit()
  })

  // Flush state before quitting. Running projects keep running: their sync
  // and forwarding sessions belong to the runtime's background daemon.
  let flushed = false
  app.on('before-quit', (event) => {
    if (flushed) return
    event.preventDefault()
    live.stop()
    shares.stopAll()
    routing.stop()
    configure.cancelAll()
    void store.flush().finally(() => {
      flushed = true
      app.quit()
    })
  })
}
