import { app, BrowserWindow, dialog, ipcMain, shell } from 'electron'
import path from 'node:path'
import { IpcChannel } from '../../shared/ipc'
import { createCoreHandlers } from '../../backend/handlers'
import { createLogger } from '../../backend/logger'

const log = createLogger('main')

/** Register every request/response handler. Called once at startup. */
export function registerIpcHandlers() {
  const dataDir = app.getPath('userData')

  const core = createCoreHandlers({
    dataDir,
    appInfo: () => ({
      name: app.getName(),
      version: app.getVersion(),
      runtime: 'desktop',
      isPackaged: app.isPackaged,
      platform: process.platform,
      arch: process.arch,
      versions: {
        electron: process.versions.electron,
        chrome: process.versions.chrome,
        node: process.versions.node,
        v8: process.versions.v8,
      },
      userDataPath: dataDir,
    }),
  })
  for (const [channel, handler] of Object.entries(core)) {
    ipcMain.handle(channel, (_event, ...args) => handler(...args))
  }

  // Desktop-only: native folder picker and file manager.
  ipcMain.handle(IpcChannel.ProvisionChooseDir, async (event, current?: string) => {
    const win = BrowserWindow.fromWebContents(event.sender)
    const options: Electron.OpenDialogOptions = {
      title: 'Choose provision scripts folder',
      defaultPath: current || path.join(dataDir, 'provision'),
      properties: ['openDirectory', 'createDirectory'],
    }
    const result = win ? await dialog.showOpenDialog(win, options) : await dialog.showOpenDialog(options)
    return result.canceled ? undefined : result.filePaths[0]
  })

  ipcMain.handle(IpcChannel.ProvisionOpenDir, async (_event, dir: string) => {
    const error = await shell.openPath(dir)
    if (error) log.warn(`Could not open ${dir}: ${error}`)
  })
}
