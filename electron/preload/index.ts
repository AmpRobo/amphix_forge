import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron'
import { createAmphixApi } from '../../shared/api'
import type { Unsubscribe } from '../../shared/ipc'

/** Subscribe to a main -> renderer push channel; returns an unsubscribe function. */
function subscribe<T>(channel: string, listener: (payload: T) => void): Unsubscribe {
  const handler = (_event: IpcRendererEvent, payload: T) => listener(payload)
  ipcRenderer.on(channel, handler)
  return () => {
    ipcRenderer.off(channel, handler)
  }
}

// Only a narrow, typed surface is exposed to the renderer — never raw ipcRenderer.
const api = createAmphixApi({
  invoke: (channel, ...args) => ipcRenderer.invoke(channel, ...args),
  subscribe,
})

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
