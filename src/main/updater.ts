// Automatic updates via electron-updater. Updates are downloaded in the
// background and installed on the next quit. Releases must be code signed;
// electron-updater verifies signatures on macOS and Windows before installing.

import { app } from 'electron'
import electronUpdater from 'electron-updater'

const CHECK_INTERVAL_MS = 4 * 60 * 60 * 1000

export function startAutoUpdates(): void {
  if (!app.isPackaged || process.env.ELSEHOST_DISABLE_UPDATES === '1') return
  const { autoUpdater } = electronUpdater
  autoUpdater.autoDownload = true
  autoUpdater.autoInstallOnAppQuit = true
  autoUpdater.on('error', (error) => console.error('Update check failed:', error.message))
  const check = (): void => void autoUpdater.checkForUpdatesAndNotify().catch(() => undefined)
  check()
  setInterval(check, CHECK_INTERVAL_MS).unref()
}
