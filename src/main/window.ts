// The main window: hardened web preferences, remembered size and position,
// and a native-feeling frameless title bar on every platform.

import { readFileSync } from 'node:fs'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { app, BrowserWindow, nativeTheme, screen, type Rectangle } from 'electron'
import { rendererUrl } from './security'

interface WindowState {
  bounds?: Rectangle
  maximized?: boolean
}

const statePath = (): string => join(app.getPath('userData'), 'window-state.json')

function loadWindowState(): WindowState {
  try {
    const state = JSON.parse(readFileSync(statePath(), 'utf8')) as WindowState
    // Ignore saved bounds that are no longer on any display.
    if (state.bounds) {
      const area = screen.getDisplayMatching(state.bounds).workArea
      const visible =
        state.bounds.x < area.x + area.width &&
        state.bounds.x + state.bounds.width > area.x &&
        state.bounds.y < area.y + area.height &&
        state.bounds.y + state.bounds.height > area.y
      if (!visible) delete state.bounds
    }
    return state
  } catch {
    return {}
  }
}

const colors = () =>
  nativeTheme.shouldUseDarkColors
    ? { background: '#16191f', overlay: '#1c2027', symbol: '#c9d1dc' }
    : { background: '#f4f6f9', overlay: '#ffffff', symbol: '#3b4657' }

export function createMainWindow(onVisibility: (visible: boolean) => void): BrowserWindow {
  const saved = loadWindowState()
  const isMac = process.platform === 'darwin'
  const palette = colors()

  const window = new BrowserWindow({
    width: saved.bounds?.width ?? 1280,
    height: saved.bounds?.height ?? 820,
    x: saved.bounds?.x,
    y: saved.bounds?.y,
    minWidth: 960,
    minHeight: 600,
    show: false,
    title: 'Elsehost',
    backgroundColor: palette.background,
    titleBarStyle: 'hidden',
    ...(isMac
      ? { trafficLightPosition: { x: 16, y: 14 } }
      : { titleBarOverlay: { color: palette.overlay, symbolColor: palette.symbol, height: 44 } }),
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      webSecurity: true,
      allowRunningInsecureContent: false,
      spellcheck: false,
      devTools: !app.isPackaged
    }
  })

  if (saved.maximized) window.maximize()
  window.once('ready-to-show', () => window.show())

  // Keep the Windows/Linux caption buttons matched to the theme.
  const updateOverlay = (): void => {
    if (isMac || window.isDestroyed()) return
    const next = colors()
    window.setTitleBarOverlay({ color: next.overlay, symbolColor: next.symbol, height: 44 })
    window.setBackgroundColor(next.background)
  }
  nativeTheme.on('updated', updateOverlay)

  // Polling pauses while the window can't be seen.
  const report = (): void => onVisibility(window.isVisible() && !window.isMinimized())
  for (const event of ['show', 'hide', 'minimize', 'restore'] as const) window.on(event as 'show', report)

  // Remember size and position.
  let saveTimer: NodeJS.Timeout | undefined
  const saveState = (): void => {
    clearTimeout(saveTimer)
    saveTimer = setTimeout(() => {
      if (window.isDestroyed()) return
      const state: WindowState = { bounds: window.getNormalBounds(), maximized: window.isMaximized() }
      void writeFile(statePath(), JSON.stringify(state)).catch(() => undefined)
    }, 400)
  }
  for (const event of ['resize', 'move', 'maximize', 'unmaximize'] as const) window.on(event as 'resize', saveState)
  window.on('closed', () => nativeTheme.off('updated', updateOverlay))

  void window.loadURL(rendererUrl())
  return window
}
