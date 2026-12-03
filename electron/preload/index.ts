import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron'
import { IpcChannel, type AmphixApi, type Unsubscribe } from '../../shared/ipc'

/** Subscribe to a main -> renderer push channel; returns an unsubscribe function. */
function subscribe<T>(channel: string, listener: (payload: T) => void): Unsubscribe {
  const handler = (_event: IpcRendererEvent, payload: T) => listener(payload)
  ipcRenderer.on(channel, handler)
  return () => {
    ipcRenderer.off(channel, handler)
  }
}

// Only a narrow, typed surface is exposed to the renderer — never raw ipcRenderer.
const api: AmphixApi = {
  app: {
    getInfo: () => ipcRenderer.invoke(IpcChannel.AppGetInfo),
  },
  robot: {
    list: () => ipcRenderer.invoke(IpcChannel.RobotList),
    connect: (robotId) => ipcRenderer.invoke(IpcChannel.RobotConnect, robotId),
    disconnect: (robotId) => ipcRenderer.invoke(IpcChannel.RobotDisconnect, robotId),
    command: (robotId, command) => ipcRenderer.invoke(IpcChannel.RobotCommand, robotId, command),
    onStatus: (listener) => subscribe(IpcChannel.RobotStatus, listener),
    onTelemetry: (listener) => subscribe(IpcChannel.TelemetryFrame, listener),
  },
  log: {
    history: () => ipcRenderer.invoke(IpcChannel.LogHistory),
    onEntry: (listener) => subscribe(IpcChannel.LogEntry, listener),
  },
  provision: {
    defaultDir: () => ipcRenderer.invoke(IpcChannel.ProvisionDefaultDir),
    chooseDir: (current) => ipcRenderer.invoke(IpcChannel.ProvisionChooseDir, current),
    openDir: (dir) => ipcRenderer.invoke(IpcChannel.ProvisionOpenDir, dir),
    list: (dir) => ipcRenderer.invoke(IpcChannel.ProvisionList, dir),
    describe: (dir, name) => ipcRenderer.invoke(IpcChannel.ProvisionDescribe, dir, name),
    run: (dir, name, values) => ipcRenderer.invoke(IpcChannel.ProvisionRun, dir, name, values),
    stop: (runId) => ipcRenderer.invoke(IpcChannel.ProvisionStop, runId),
    download: (request) => ipcRenderer.invoke(IpcChannel.ProvisionDownload, request),
    onDownloadProgress: (listener) => subscribe(IpcChannel.ProvisionDownloadProgress, listener),
    onOutput: (listener) => subscribe(IpcChannel.ProvisionOutput, listener),
    onExit: (listener) => subscribe(IpcChannel.ProvisionExit, listener),
  },
  updater: {
    check: () => ipcRenderer.invoke(IpcChannel.UpdateCheck),
    download: () => ipcRenderer.invoke(IpcChannel.UpdateDownload),
    cancel: () => ipcRenderer.invoke(IpcChannel.UpdateCancel),
    install: () => ipcRenderer.invoke(IpcChannel.UpdateInstall),
    onAvailable: (listener) => subscribe(IpcChannel.UpdateAvailable, listener),
    onProgress: (listener) => subscribe(IpcChannel.UpdateProgress, listener),
    onError: (listener) => subscribe(IpcChannel.UpdateError, listener),
    onDownloaded: (listener) => subscribe(IpcChannel.UpdateDownloaded, listener),
  },
}

contextBridge.exposeInMainWorld('amphix', api)

// ---------------------------------------------------------------- splash
// A minimal boot splash shown until the renderer posts `removeLoading`.

function domReady(): Promise<void> {
  return new Promise((resolve) => {
    if (document.readyState !== 'loading') resolve()
    else document.addEventListener('DOMContentLoaded', () => resolve(), { once: true })
  })
}

const style = document.createElement('style')
style.textContent = `
@keyframes amphix-pulse { 0%,100% { opacity: .35; transform: scale(.92) } 50% { opacity: 1; transform: scale(1) } }
.amphix-splash { position: fixed; inset: 0; display: flex; flex-direction: column; gap: 14px;
  align-items: center; justify-content: center; background: #0b0f14; z-index: 9999;
  color: #8b98a9; font: 500 12px/1 ui-sans-serif, system-ui, sans-serif; letter-spacing: .3em; }
.amphix-splash > div { width: 42px; height: 42px; border-radius: 10px; border: 2px solid #f59e0b;
  animation: amphix-pulse 1.2s ease-in-out infinite; }
`
const splash = document.createElement('div')
splash.className = 'amphix-splash'
splash.innerHTML = '<div></div><span>AMPHIX FORGE</span>'

function removeSplash() {
  style.remove()
  splash.remove()
}

domReady().then(() => {
  document.head.appendChild(style)
  document.body.appendChild(splash)
})

window.addEventListener('message', (ev) => {
  if (ev.data?.payload === 'removeLoading') removeSplash()
})
setTimeout(removeSplash, 5000)
