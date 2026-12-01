import { app, ipcMain } from 'electron'
import { IpcChannel, type AppInfo, type RobotCommand } from '../../shared/ipc'
import { getLogHistory } from './logger'
import { registerProvisionHandlers } from './provision'
import { robotManager } from './robots/manager'

/** Register every request/response handler. Called once at startup. */
export function registerIpcHandlers() {
  ipcMain.handle(IpcChannel.AppGetInfo, (): AppInfo => ({
    name: app.getName(),
    version: app.getVersion(),
    isPackaged: app.isPackaged,
    platform: process.platform,
    arch: process.arch,
    versions: {
      electron: process.versions.electron,
      chrome: process.versions.chrome,
      node: process.versions.node,
      v8: process.versions.v8,
    },
    userDataPath: app.getPath('userData'),
  }))

  ipcMain.handle(IpcChannel.RobotList, () => robotManager.list())
  ipcMain.handle(IpcChannel.RobotConnect, (_e, robotId: string) => robotManager.connect(robotId))
  ipcMain.handle(IpcChannel.RobotDisconnect, (_e, robotId: string) => robotManager.disconnect(robotId))
  ipcMain.handle(IpcChannel.RobotCommand, (_e, robotId: string, command: RobotCommand) =>
    robotManager.command(robotId, command),
  )

  ipcMain.handle(IpcChannel.LogHistory, () => getLogHistory())

  registerProvisionHandlers()
}
