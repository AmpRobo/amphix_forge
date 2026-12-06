/// <reference types="vite/client" />

interface Window {
  /** Typed bridge: exposed by `electron/preload/index.ts` (desktop) or `src/platform.ts` (web). */
  amphix: import('@shared/ipc').AmphixApi
}
