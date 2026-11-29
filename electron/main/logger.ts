import { BrowserWindow } from 'electron'
import { IpcChannel, type LogEntry, type LogLevel } from '../../shared/ipc'

const MAX_ENTRIES = 1000

const history: LogEntry[] = []
let nextId = 1

function push(level: LogLevel, source: string, message: string): LogEntry {
  const entry: LogEntry = { id: nextId++, timestamp: Date.now(), level, source, message }
  history.push(entry)
  if (history.length > MAX_ENTRIES) history.shift()

  const line = `[${new Date(entry.timestamp).toISOString()}] ${level.toUpperCase()} (${source}) ${message}`
  if (level === 'error') console.error(line)
  else if (level === 'warn') console.warn(line)
  else console.log(line)

  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) win.webContents.send(IpcChannel.LogEntry, entry)
  }
  return entry
}

/** Create a logger bound to a source tag, e.g. `createLogger('robot')`. */
export function createLogger(source: string) {
  return {
    debug: (message: string) => push('debug', source, message),
    info: (message: string) => push('info', source, message),
    warn: (message: string) => push('warn', source, message),
    error: (message: string) => push('error', source, message),
  }
}

export function getLogHistory(): LogEntry[] {
  return [...history]
}
