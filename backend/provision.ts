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
} from '../shared/ipc'
import { createAskpassSession } from './askpass'
import { broadcast } from './events'
import { downloadFromGitHub, parseGitHubSource } from './github'
import { createLogger } from './logger'
import { buildInvocation, forCommand, HEADER_MAX_BYTES, parseScriptHeader } from '../shared/scriptHeader'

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

/** `<dataDir>/provision`, created if missing. */
export async function defaultProvisionDir(dataDir: string): Promise<string> {
  const dir = path.join(dataDir, 'provision')
  await fs.mkdir(dir, { recursive: true })
  return dir
}

const byName = (a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name, undefined, { numeric: true })

export async function listScripts(rawDir: string): Promise<ProvisionListResult> {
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

/** Read the header from disk, with the options `command` uses (default: the first command). */
export async function describeScript(dir: string, name: string, command?: string): Promise<ProvisionScriptInfo> {
  try {
    return forCommand(await readHeader(await resolveScript(dir, name)), command)
  } catch (err) {
    return { ok: false, options: [], warnings: [], message: (err as Error).message }
  }
}

export async function downloadScripts(req: ProvisionDownloadRequest): Promise<ProvisionDownloadResult> {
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

export async function runScript(dir: string, name: string, values?: ProvisionValues, command?: string): Promise<ProvisionRunResult> {
  if (active) return { ok: false, message: `${active.name} is still running` }
  if (downloading) return { ok: false, message: 'Wait for the download to finish' }

  let script: string
  let optionEnv: ProvisionValues
  let args: string[]
  try {
    script = await resolveScript(dir, name)
    // Re-read the header so values are checked against the script as it is now.
    const invocation = buildInvocation(await readHeader(script), command, values)
    if (invocation.errors.length) return { ok: false, message: `Invalid options:\n  ${invocation.errors.join('\n  ')}` }
    optionEnv = invocation.env
    args = invocation.args
  } catch (err) {
    return { ok: false, message: (err as Error).message }
  }

  const id = nextRunId++
  // No terminal to type into: sudo password prompts go to a dialog in the UI.
  const askpass = await createAskpassSession(id, name)
  if (active) {
    // Another run started while the askpass folder was being created.
    await askpass?.close()
    return { ok: false, message: `${(active as ActiveRun).name} is still running` }
  }
  const startedAt = Date.now()
  const child = spawn('bash', [script, ...args], {
    cwd: path.dirname(script),
    env: { ...process.env, ...optionEnv, ...askpass?.env, AMPHIX_PROVISION_DIR: path.dirname(script) },
    stdio: ['ignore', 'pipe', 'pipe'],
    // Own process group on POSIX so Stop also reaches the script's children.
    detached: process.platform !== 'win32',
  })
  active = { id, name, child, startedAt }
  const optionSummary = Object.entries(optionEnv).map(([k, v]) => `${k}=${JSON.stringify(v)}`).join(' ')
  log.info(`Running ${[script, ...args].join(' ')}${optionSummary ? ` with ${optionSummary}` : ''}`)

  const forward = (stream: ProvisionOutput['stream']) => (chunk: Buffer) =>
    broadcast(IpcChannel.ProvisionOutput, { runId: id, stream, data: chunk.toString('utf8') } satisfies ProvisionOutput)
  child.stdout?.on('data', forward('stdout'))
  child.stderr?.on('data', forward('stderr'))

  let finished = false
  const finish = (code: number | null, signal: string | null) => {
    if (finished) return
    finished = true
    if (active?.id === id) active = undefined
    void askpass?.close()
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

export function stopRun(runId: number) {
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
