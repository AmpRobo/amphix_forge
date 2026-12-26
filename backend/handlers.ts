import os from 'node:os'
import path from 'node:path'
import {
  IpcChannel,
  type AppInfo,
  type ProvisionDownloadRequest,
  type ProvisionValues,
  type BrokerConfig,
  type RobotCommand,
} from '../shared/ipc'
import { answerPasswordRequest, pendingPasswordRequests } from './askpass'
import { getLogHistory } from './logger'
import {
  defaultProvisionDir,
  describeScript,
  downloadScripts,
  listScripts,
  runScript,
  stopActiveProvisionRun,
  stopRun,
} from './provision'
import { robotManager } from './robots/manager'

/** A request handler: receives the call's arguments, returns (a promise of) its result. */
export type Handler = (...args: any[]) => unknown

/** Request / response handlers keyed by `IpcChannel` name. */
export type HandlerTable = Record<string, Handler>

export interface CoreOptions {
  /** Static fields of `AppInfo` supplied by the host. */
  appInfo: () => AppInfo
  /** Where per-user data lives (provision scripts default to `<dataDir>/provision`). */
  dataDir: string
}

/**
 * Handlers shared by the desktop app and the web server. Host-specific channels
 * (native folder picker, file manager, updater) are added by each host.
 */
export function createCoreHandlers({ appInfo, dataDir }: CoreOptions): HandlerTable {
  robotManager.configure(dataDir)
  return {
    [IpcChannel.AppGetInfo]: appInfo,

    [IpcChannel.RobotList]: () => robotManager.list(),
    [IpcChannel.RobotStatuses]: () => robotManager.statuses(),
    [IpcChannel.RobotConnect]: (robotId: string) => robotManager.connect(robotId),
    [IpcChannel.RobotDisconnect]: (robotId: string) => robotManager.disconnect(robotId),
    [IpcChannel.RobotCommand]: (robotId: string, command: RobotCommand) => robotManager.command(robotId, command),
    [IpcChannel.RobotModel]: (robotId: string) => robotManager.getModel(robotId),
    [IpcChannel.RobotImageTopics]: (robotId: string) => robotManager.imageTopics(robotId),
    [IpcChannel.RobotWatchImage]: (viewerId: string, robotId: string, topic?: string) =>
      robotManager.watchImage(String(viewerId), robotId, typeof topic === 'string' ? topic : undefined),
    [IpcChannel.RobotDiscover]: (timeoutMs?: number) => robotManager.discover(timeoutMs),
    [IpcChannel.BrokerList]: () => robotManager.listBrokers(),
    [IpcChannel.BrokerAdd]: (config: BrokerConfig) => robotManager.addBroker(config),
    [IpcChannel.BrokerRemove]: (brokerId: string) => robotManager.removeBroker(String(brokerId)),

    [IpcChannel.LogHistory]: () => getLogHistory(),

    [IpcChannel.ProvisionDefaultDir]: () => defaultProvisionDir(dataDir),
    [IpcChannel.ProvisionList]: (dir: string) => listScripts(dir),
    [IpcChannel.ProvisionDescribe]: (dir: string, name: string, command?: string) =>
      describeScript(dir, name, typeof command === 'string' ? command : undefined),
    [IpcChannel.ProvisionRun]: (dir: string, name: string, values?: ProvisionValues, command?: string) =>
      runScript(dir, name, values, typeof command === 'string' ? command : undefined),
    [IpcChannel.ProvisionStop]: (runId: number) => stopRun(runId),
    [IpcChannel.ProvisionDownload]: (req: ProvisionDownloadRequest) => downloadScripts(req),
    [IpcChannel.ProvisionPasswordPending]: () => pendingPasswordRequests(),
    [IpcChannel.ProvisionPasswordAnswer]: (requestId: string, password?: string) =>
      answerPasswordRequest(String(requestId), typeof password === 'string' ? password : undefined),
  }
}

/** Stop everything the backend started. Call when the host shuts down. */
export async function shutdownBackend() {
  stopActiveProvisionRun()
  await robotManager.disconnectAll()
}

/**
 * The per-user data folder, matching the desktop app's `userData` so both
 * versions share settings and the default provision folder:
 * `~/.config/amphix-forge` (Linux), `~/Library/Application Support/amphix-forge`
 * (macOS), `%APPDATA%\amphix-forge` (Windows).
 */
export function defaultDataDir(): string {
  const home = os.homedir()
  const appData =
    process.platform === 'win32'
      ? process.env.APPDATA || path.join(home, 'AppData', 'Roaming')
      : process.platform === 'darwin'
        ? path.join(home, 'Library', 'Application Support')
        : process.env.XDG_CONFIG_HOME || path.join(home, '.config')
  return path.join(appData, 'amphix-forge')
}
