/// <reference types="vite/client" />

interface Window {
  /** Typed bridge exposed by `electron/preload/index.ts`. */
  amphix: import('@shared/ipc').AmphixApi
}
