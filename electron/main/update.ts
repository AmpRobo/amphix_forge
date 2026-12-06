import { app, ipcMain } from 'electron'
import type { ProgressInfo, UpdateInfo } from 'electron-updater'
// electron-updater is CJS-only: import the default export and read `autoUpdater` from it.
import updater from 'electron-updater'
import { IpcChannel, type UpdateAvailability, type UpdateCheckResult } from '../../shared/ipc'
import { createLogger } from '../../backend/logger'

const log = createLogger('updater')
const autoUpdater = updater.autoUpdater
let cancellationToken = new updater.CancellationToken()
let isDownloading = false

/** Wire electron-updater to the renderer. Publishing target lives in electron-builder.json. */
export function setupUpdater(win: Electron.BrowserWindow) {
  autoUpdater.autoDownload = false
  autoUpdater.disableWebInstaller = false
  autoUpdater.allowDowngrade = false

  const send = (channel: string, payload?: unknown) => {
    if (!win.isDestroyed()) win.webContents.send(channel, payload)
  }

  autoUpdater.on('update-available', (info: UpdateInfo) => {
    send(IpcChannel.UpdateAvailable, {
      update: true,
      version: app.getVersion(),
      newVersion: info?.version,
    } satisfies UpdateAvailability)
  })
  autoUpdater.on('update-not-available', (info: UpdateInfo) => {
    send(IpcChannel.UpdateAvailable, {
      update: false,
      version: app.getVersion(),
      newVersion: info?.version,
    } satisfies UpdateAvailability)
  })
  autoUpdater.on('download-progress', (info: ProgressInfo) => send(IpcChannel.UpdateProgress, info))
  autoUpdater.on('update-downloaded', () => {
    isDownloading = false
    send(IpcChannel.UpdateDownloaded)
  })
  autoUpdater.on('error', (error: Error) => {
    isDownloading = false
    log.error(error.message)
    send(IpcChannel.UpdateError, error.message)
  })

  ipcMain.handle(IpcChannel.UpdateCheck, async (): Promise<UpdateCheckResult> => {
    if (!app.isPackaged) {
      return { ok: false, message: 'Updates are only available in packaged builds.' }
    }
    try {
      await autoUpdater.checkForUpdates()
      return { ok: true }
    } catch (error) {
      return { ok: false, message: error instanceof Error ? error.message : 'Network error' }
    }
  })

  ipcMain.handle(IpcChannel.UpdateDownload, () => {
    if (isDownloading) return
    isDownloading = true
    autoUpdater.downloadUpdate(cancellationToken).catch(() => {
      // surfaced through the 'error' event
    })
  })

  ipcMain.handle(IpcChannel.UpdateCancel, () => {
    cancellationToken.cancel()
    cancellationToken = new updater.CancellationToken()
    isDownloading = false
  })

  ipcMain.handle(IpcChannel.UpdateInstall, () => {
    autoUpdater.quitAndInstall(false, true)
  })
}
