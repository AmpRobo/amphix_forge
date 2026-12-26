import { IpcChannel, type AmphixApi, type Unsubscribe } from './ipc'

/**
 * How the renderer reaches the backend. The desktop preload implements this with
 * `ipcRenderer`; the web build implements it with HTTP + Server-Sent Events.
 */
export interface Transport {
  invoke(channel: string, ...args: unknown[]): Promise<any>
  subscribe(channel: string, listener: (payload: any) => void): Unsubscribe
}

/** Build the typed `window.amphix` API on top of a transport. */
export function createAmphixApi({ invoke, subscribe }: Transport): AmphixApi {
  return {
    app: {
      getInfo: () => invoke(IpcChannel.AppGetInfo),
    },
    robot: {
      list: () => invoke(IpcChannel.RobotList),
      statuses: () => invoke(IpcChannel.RobotStatuses),
      connect: (robotId) => invoke(IpcChannel.RobotConnect, robotId),
      disconnect: (robotId) => invoke(IpcChannel.RobotDisconnect, robotId),
      command: (robotId, command) => invoke(IpcChannel.RobotCommand, robotId, command),
      getModel: (robotId) => invoke(IpcChannel.RobotModel, robotId),
      imageTopics: (robotId) => invoke(IpcChannel.RobotImageTopics, robotId),
      watchImage: (viewerId, robotId, topic) => invoke(IpcChannel.RobotWatchImage, viewerId, robotId, topic),
      discover: (timeoutMs) => invoke(IpcChannel.RobotDiscover, timeoutMs),
      onListChanged: (listener) => subscribe(IpcChannel.RobotListChanged, listener),
      onStatus: (listener) => subscribe(IpcChannel.RobotStatus, listener),
      onTelemetry: (listener) => subscribe(IpcChannel.TelemetryFrame, listener),
      onPointCloud: (listener) => subscribe(IpcChannel.PointCloudFrame, listener),
      onObjects: (listener) => subscribe(IpcChannel.ObjectsFrame, listener),
      onImage: (listener) => subscribe(IpcChannel.ImageFrame, listener),
    },
    broker: {
      list: () => invoke(IpcChannel.BrokerList),
      add: (config) => invoke(IpcChannel.BrokerAdd, config),
      remove: (brokerId) => invoke(IpcChannel.BrokerRemove, brokerId),
      onChanged: (listener) => subscribe(IpcChannel.BrokerChanged, listener),
    },
    log: {
      history: () => invoke(IpcChannel.LogHistory),
      onEntry: (listener) => subscribe(IpcChannel.LogEntry, listener),
    },
    provision: {
      defaultDir: () => invoke(IpcChannel.ProvisionDefaultDir),
      chooseDir: (current) => invoke(IpcChannel.ProvisionChooseDir, current),
      openDir: (dir) => invoke(IpcChannel.ProvisionOpenDir, dir),
      list: (dir) => invoke(IpcChannel.ProvisionList, dir),
      describe: (dir, name, command) => invoke(IpcChannel.ProvisionDescribe, dir, name, command),
      run: (dir, name, values, command) => invoke(IpcChannel.ProvisionRun, dir, name, values, command),
      stop: (runId) => invoke(IpcChannel.ProvisionStop, runId),
      download: (request) => invoke(IpcChannel.ProvisionDownload, request),
      onDownloadProgress: (listener) => subscribe(IpcChannel.ProvisionDownloadProgress, listener),
      onOutput: (listener) => subscribe(IpcChannel.ProvisionOutput, listener),
      onExit: (listener) => subscribe(IpcChannel.ProvisionExit, listener),
      pendingPasswords: () => invoke(IpcChannel.ProvisionPasswordPending),
      answerPassword: (requestId, password) => invoke(IpcChannel.ProvisionPasswordAnswer, requestId, password),
      onPasswordRequest: (listener) => subscribe(IpcChannel.ProvisionPasswordRequest, listener),
      onPasswordDone: (listener) => subscribe(IpcChannel.ProvisionPasswordDone, listener),
    },
    updater: {
      check: () => invoke(IpcChannel.UpdateCheck),
      download: () => invoke(IpcChannel.UpdateDownload),
      cancel: () => invoke(IpcChannel.UpdateCancel),
      install: () => invoke(IpcChannel.UpdateInstall),
      onAvailable: (listener) => subscribe(IpcChannel.UpdateAvailable, listener),
      onProgress: (listener) => subscribe(IpcChannel.UpdateProgress, listener),
      onError: (listener) => subscribe(IpcChannel.UpdateError, listener),
      onDownloaded: (listener) => subscribe(IpcChannel.UpdateDownloaded, listener),
    },
  }
}
