import { app, BrowserWindow, dialog, ipcMain, shell } from 'electron'
import { spawn, type ChildProcess } from 'node:child_process'
import fs from 'node:fs/promises'
import path from 'node:path'
import {
  IpcChannel,
  type ProvisionDownloadRequest,
  type ProvisionDownloadResult,
  type ProvisionExit,
  type ProvisionFolder,
  type ProvisionListResult,
  type ProvisionOutput,
  type ProvisionRunResult,
  type ProvisionScript,
  type ProvisionScriptInfo,
  type ProvisionValues,
} from '../../shared/ipc'
import { downloadFromGitHub, parseGitHubSource } from './github'
import { createLogger } from './logger'
import { HEADER_MAX_BYTES, parseScriptHeader, resolveValues } from '../../shared/scriptHeader'

const log = createLogger('provision')

/** Grace period between SIGTERM and SIGKILL when stopping a script. */
const KILL_GRACE_MS = 3000

interface ActiveRun {
  id: number
  name: string
  child: ChildProcess
  startedAt: number
}

let active: ActiveRun | undefined
let downloading = false
let nextRunId = 1

function broadcast(channel: string, payload: unknown) {
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) win.webContents.send(channel, payload)
  }
}

function defaultDir() {
  return path.join(app.getPath('userData'), 'provision')
}

const byName = (a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name, undefined, { numeric: true })

async function listScripts(rawDir: string): Promise<ProvisionListResult> {
  const dir = path.resolve(rawDir)
  const up = path.dirname(dir)
  const parent = up === dir ? undefined : up
  try {
    const entries = await fs.readdir(dir, { withFileTypes: true })
    const folders: ProvisionFolder[] = []
    const scripts: ProvisionScript[] = []
    for (const entry of entries) {
      const full = path.join(dir, entry.name)
      // Follow symlinks so linked folders/scripts show up too.
      const stat = await fs.stat(full).catch(() => undefined)
      if (!stat) continue
      if (stat.isDirectory()) {
        if (!entry.name.startsWith('.')) folders.push({ name: entry.name, path: full })
      } else if (stat.isFile() && entry.name.endsWith('.sh')) {
        scripts.push({ name: entry.name, path: full, size: stat.size, modified: stat.mtimeMs })
      }
    }
    folders.sort(byName)
    scripts.sort(byName)
    return { ok: true, dir, parent, folders, scripts }
  } catch (err) {
    return { ok: false, dir, parent, folders: [], scripts: [], message: (err as Error).message }
  }
}

/**
 * Resolve `<dir>/<name>` and make sure it is a `.sh` file directly inside `dir`,
 * so the renderer cannot use this channel to run arbitrary paths.
 */
async function resolveScript(dir: string, name: string): Promise<string> {
  if (!name.endsWith('.sh') || path.basename(name) !== name) throw new Error(`Invalid script name: ${name}`)
  const full = path.join(path.resolve(dir), name)
  const stat = await fs.stat(full)
  if (!stat.isFile()) throw new Error(`Not a file: ${full}`)
  return full
}

async function readHeader(script: string): Promise<ProvisionScriptInfo> {
  const handle = await fs.open(script, 'r')
  try {
    const buffer = Buffer.alloc(HEADER_MAX_BYTES)
    const { bytesRead } = await handle.read(buffer, 0, HEADER_MAX_BYTES, 0)
    return parseScriptHeader(buffer.subarray(0, bytesRead).toString('utf8'))
  } finally {
    await handle.close()
  }
}

async function describeScript(dir: string, name: string): Promise<ProvisionScriptInfo> {
  try {
    return await readHeader(await resolveScript(dir, name))
  } catch (err) {
    return { ok: false, options: [], warnings: [], message: (err as Error).message }
  }
}

async function download(req: ProvisionDownloadRequest): Promise<ProvisionDownloadResult> {
  if (active) return { ok: false, message: `${active.name} is still running` }
  if (downloading) return { ok: false, message: 'A download is already in progress' }
  if (!req.destDir) return { ok: false, message: 'No destination folder' }

  downloading = true
  try {
    const source = parseGitHubSource(req.url, req.ref, req.path)
    log.info(`Downloading github.com/${source.owner}/${source.repo}@${source.ref || 'HEAD'}:/${source.path} -> ${req.destDir}`)
    const { commit, files } = await downloadFromGitHub(source, req.destDir, {
      token: req.token,
      onProgress: (message) => broadcast(IpcChannel.ProvisionDownloadProgress, message),
    })
    log.info(`Downloaded ${files.length} file(s) at ${commit.slice(0, 7)}`)
    return { ok: true, commit, files }
  } catch (err) {
    const message = (err as Error).message
    log.warn(`GitHub download failed: ${message}`)
    return { ok: false, message }
  } finally {
    downloading = false
  }
}

async function runScript(dir: string, name: string, values?: ProvisionValues): Promise<ProvisionRunResult> {
  if (active) return { ok: false, message: `${active.name} is still running` }
  if (downloading) return { ok: false, message: 'Wait for the download to finish' }

  let script: string
  let optionEnv: ProvisionValues
  try {
    script = await resolveScript(dir, name)
    // Re-read the header so values are checked against the script as it is now.
    const { env, errors } = resolveValues((await readHeader(script)).options, values)
    if (errors.length) return { ok: false, message: `Invalid options:\n  ${errors.join('\n  ')}` }
    optionEnv = env
  } catch (err) {
    return { ok: false, message: (err as Error).message }
  }

  const id = nextRunId++
  const startedAt = Date.now()
  const child = spawn('bash', [script], {
    cwd: path.dirname(script),
    env: { ...process.env, ...optionEnv, AMPHIX_PROVISION_DIR: path.dirname(script) },
    stdio: ['ignore', 'pipe', 'pipe'],
    // Own process group on POSIX so Stop also reaches the script's children.
    detached: process.platform !== 'win32',
  })
  active = { id, name, child, startedAt }
  const optionSummary = Object.entries(optionEnv).map(([k, v]) => `${k}=${JSON.stringify(v)}`).join(' ')
  log.info(`Running ${script}${optionSummary ? ` with ${optionSummary}` : ''}`)

  const forward = (stream: ProvisionOutput['stream']) => (chunk: Buffer) =>
    broadcast(IpcChannel.ProvisionOutput, { runId: id, stream, data: chunk.toString('utf8') } satisfies ProvisionOutput)
  child.stdout?.on('data', forward('stdout'))
  child.stderr?.on('data', forward('stderr'))

  let finished = false
  const finish = (code: number | null, signal: string | null) => {
    if (finished) return
    finished = true
    if (active?.id === id) active = undefined
    const durationMs = Date.now() - startedAt
    const summary = signal ? `killed by ${signal}` : `exited with code ${code}`
    if (code === 0) log.info(`${name} ${summary} (${durationMs} ms)`)
    else log.warn(`${name} ${summary} (${durationMs} ms)`)
    broadcast(IpcChannel.ProvisionExit, { runId: id, code, signal, durationMs } satisfies ProvisionExit)
  }

  child.on('error', (err) => {
    log.error(`Failed to start ${name}: ${err.message}`)
    broadcast(IpcChannel.ProvisionOutput, {
      runId: id,
      stream: 'stderr',
      data: `Failed to start bash: ${err.message}\n`,
    } satisfies ProvisionOutput)
    finish(null, null)
  })
  child.on('close', finish)

  return { ok: true, runId: id }
}

function killRun(run: ActiveRun, signal: NodeJS.Signals) {
  const pid = run.child.pid
  if (pid === undefined || run.child.exitCode !== null) return
  try {
    if (process.platform === 'win32') run.child.kill(signal)
    else process.kill(-pid, signal)
  } catch {
    // already gone
  }
}

function stopRun(runId: number) {
  const run = active
  if (!run || run.id !== runId) return
  log.info(`Stopping ${run.name}`)
  killRun(run, 'SIGTERM')
  setTimeout(() => {
    if (active?.id === run.id) killRun(run, 'SIGKILL')
  }, KILL_GRACE_MS).unref()
}

/** Called on app quit so a running script does not outlive the app. */
export function stopActiveProvisionRun() {
  if (active) killRun(active, 'SIGTERM')
}

export function registerProvisionHandlers() {
  ipcMain.handle(IpcChannel.ProvisionDefaultDir, async () => {
    const dir = defaultDir()
    await fs.mkdir(dir, { recursive: true })
    return dir
  })

  ipcMain.handle(IpcChannel.ProvisionChooseDir, async (event, current?: string) => {
    const win = BrowserWindow.fromWebContents(event.sender)
    const options: Electron.OpenDialogOptions = {
      title: 'Choose provision scripts folder',
      defaultPath: current || defaultDir(),
      properties: ['openDirectory', 'createDirectory'],
    }
    const result = win ? await dialog.showOpenDialog(win, options) : await dialog.showOpenDialog(options)
    return result.canceled ? undefined : result.filePaths[0]
  })

  ipcMain.handle(IpcChannel.ProvisionOpenDir, async (_e, dir: string) => {
    const error = await shell.openPath(dir)
    if (error) log.warn(`Could not open ${dir}: ${error}`)
  })

  ipcMain.handle(IpcChannel.ProvisionList, (_e, dir: string) => listScripts(dir))
  ipcMain.handle(IpcChannel.ProvisionDescribe, (_e, dir: string, name: string) => describeScript(dir, name))
  ipcMain.handle(IpcChannel.ProvisionRun, (_e, dir: string, name: string, values?: ProvisionValues) =>
    runScript(dir, name, values),
  )
  ipcMain.handle(IpcChannel.ProvisionStop, (_e, runId: number) => stopRun(runId))
  ipcMain.handle(IpcChannel.ProvisionDownload, (_e, req: ProvisionDownloadRequest) => download(req))
}
