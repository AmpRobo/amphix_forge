/**
 * Password prompts for provision scripts.
 *
 * Scripts run without a terminal, so `sudo` cannot ask for a password itself.
 * For each run we create a private folder (mode 0700) holding:
 *
 *   - `askpass`  a bash helper for `SUDO_ASKPASS`. sudo runs it with the prompt as
 *                `$1` and reads the password from its stdout. The helper creates a
 *                FIFO, drops a `<id>.req` file with the prompt next to it and
 *                blocks reading the answer from the FIFO.
 *   - `bin/sudo` a shim placed first on the script's PATH that runs the real sudo
 *                with `-A`, so plain `sudo` calls use the helper whatever sudo
 *                would decide on its own (it only falls back to askpass in some
 *                no-terminal setups).
 *
 * The backend watches the folder, broadcasts each request to the UI and writes
 * the user's answer into the FIFO. Passwords are never logged or stored.
 */
import { constants as fsConstants, watch, type FSWatcher } from 'node:fs'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { IpcChannel, type ProvisionPasswordDone, type ProvisionPasswordRequest } from '../shared/ipc'
import { broadcast } from './events'
import { createLogger } from './logger'

const log = createLogger('askpass')

/** How long to keep retrying while the helper has not opened its FIFO yet. */
const OPEN_FIFO_RETRY_MS = 2000

/** Single-quote a string for bash. */
function bashQuote(value: string) {
  return `'${value.replace(/'/g, `'\\''`)}'`
}

function helperScript(dir: string) {
  return `#!/bin/bash
# AmphiX Forge askpass helper (SUDO_ASKPASS). sudo runs it with the prompt as $1
# and reads the password from stdout; the app shows the prompt in a dialog and
# answers through a FIFO. Exits 1 when the dialog is cancelled.
dir=${bashQuote(dir)}
id="$$-$RANDOM$RANDOM"
fifo="$dir/$id.fifo"
trap 'rm -f "$fifo" "$dir/$id.tmp" "$dir/$id.req"' EXIT
mkfifo -m 600 "$fifo" || exit 1
printf '%s' "\${1:-Password:}" >"$dir/$id.tmp" && mv -f "$dir/$id.tmp" "$dir/$id.req" || exit 1
{ IFS= read -r status && IFS= read -r password; } <"$fifo" || exit 1
[[ "$status" == ok ]] || exit 1
printf '%s\\n' "$password"
`
}

function sudoShim(realSudo: string) {
  return `#!/bin/bash
# AmphiX Forge: run sudo with -A so password prompts use the app's dialog
# (SUDO_ASKPASS). Left as-is when the caller reads the password from stdin (-S),
# which sudo does not allow together with -A.
real=${bashQuote(realSudo)}
args=("$@")
i=0
while (( i < \${#args[@]} )); do
  a="\${args[i]}"
  case "$a" in
    --) break ;;
    --stdin) exec "$real" "$@" ;;
    --*=*) ;;
    --close-from|--chdir|--group|--host|--prompt|--chroot|--role|--type|--command-timeout|--other-user|--user)
      i=$((i + 1)) ;;
    --*) ;;
    -?*)
      opts="\${a#-}"
      flags="\${opts%%[CDghpRrTtUu]*}"   # letters before the first option that takes a value
      [[ "$flags" == *S* ]] && exec "$real" "$@"
      # The value is the next word when the option letter ends the cluster (-u root).
      [[ "$flags" != "$opts" && \${#opts} -eq $(( \${#flags} + 1 )) ]] && i=$((i + 1))
      ;;
    *) break ;;
  esac
  i=$((i + 1))
done
exec "$real" -A "$@"
`
}

async function findOnPath(command: string, pathVar: string | undefined): Promise<string | undefined> {
  for (const dir of (pathVar ?? '').split(path.delimiter)) {
    if (!dir) continue
    const full = path.join(dir, command)
    try {
      await fs.access(full, fsConstants.X_OK)
      if ((await fs.stat(full)).isFile()) return full
    } catch {
      // not here
    }
  }
  return undefined
}

interface Pending {
  request: ProvisionPasswordRequest
  fifo: string
}

/** Requests waiting for an answer, across all runs (only one runs at a time). */
const pending = new Map<string, Pending>()

export interface AskpassSession {
  /** Environment to merge into the script's environment. */
  env: Record<string, string>
  /** Cancel open prompts and delete the session folder. */
  close(): Promise<void>
}

function finishRequest(requestId: string) {
  if (pending.delete(requestId)) broadcast(IpcChannel.ProvisionPasswordDone, { requestId } satisfies ProvisionPasswordDone)
}

/**
 * Set up password prompts for one script run. Resolves `undefined` where this is
 * not supported (Windows) or the folder could not be created.
 */
export async function createAskpassSession(runId: number, name: string): Promise<AskpassSession | undefined> {
  if (process.platform === 'win32') return undefined

  let dir: string | undefined
  try {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'amphix-askpass-'))
    await fs.chmod(dir, 0o700)
    const helper = path.join(dir, 'askpass')
    await fs.writeFile(helper, helperScript(dir), { mode: 0o700 })

    const env: Record<string, string> = { SUDO_ASKPASS: helper }
    const realSudo = await findOnPath('sudo', process.env.PATH)
    if (realSudo) {
      const bin = path.join(dir, 'bin')
      await fs.mkdir(bin, { mode: 0o700 })
      await fs.writeFile(path.join(bin, 'sudo'), sudoShim(realSudo), { mode: 0o700 })
      env.PATH = [bin, process.env.PATH].filter(Boolean).join(path.delimiter)
    }

    const sessionDir = dir
    const ids = new Set<string>()
    const seen = new Set<string>()
    const onRequest = async (file: string) => {
      const match = /^(\d+-\d+)\.req$/.exec(file)
      if (!match || seen.has(file)) return
      seen.add(file)
      const reqFile = path.join(sessionDir, file)
      let prompt: string
      try {
        prompt = await fs.readFile(reqFile, 'utf8')
      } catch {
        seen.delete(file) // an event for a file that is not there (yet / any more)
        return
      }
      await fs.rm(reqFile, { force: true })
      const requestId = `${runId}:${match[1]}`
      const request: ProvisionPasswordRequest = { runId, requestId, name, prompt: prompt.slice(0, 500) }
      pending.set(requestId, { request, fifo: path.join(sessionDir, `${match[1]}.fifo`) })
      ids.add(requestId)
      log.info(`${name} asks for a password`)
      broadcast(IpcChannel.ProvisionPasswordRequest, request)
    }
    const watcher: FSWatcher = watch(sessionDir, (_event, file) => {
      if (file) void onRequest(String(file))
    })
    watcher.on('error', (err) => log.warn(`Password prompt watcher failed: ${err.message}`))

    return {
      env,
      async close() {
        watcher.close()
        for (const id of ids) finishRequest(id)
        await fs.rm(sessionDir, { recursive: true, force: true }).catch(() => undefined)
      },
    }
  } catch (err) {
    log.warn(`Password prompts unavailable: ${(err as Error).message}`)
    if (dir) await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined)
    return undefined
  }
}

/** Open prompts, e.g. for a window that opened while a script was waiting. */
export function pendingPasswordRequests(): ProvisionPasswordRequest[] {
  return [...pending.values()].map((p) => p.request)
}

/**
 * Answer a prompt. `password === undefined` cancels it, which makes this sudo
 * attempt fail. Resolves `false` when the prompt is no longer open.
 */
export async function answerPasswordRequest(requestId: string, password?: string): Promise<boolean> {
  const entry = pending.get(requestId)
  if (!entry) return false
  finishRequest(requestId)

  const answer = password === undefined ? 'cancel\n' : `ok\n${password.replace(/[\r\n]/g, '')}\n`
  // Non-blocking open: fails with ENXIO instead of hanging if the helper is gone.
  const deadline = Date.now() + OPEN_FIFO_RETRY_MS
  for (;;) {
    try {
      const handle = await fs.open(entry.fifo, fsConstants.O_WRONLY | fsConstants.O_NONBLOCK)
      try {
        await handle.write(answer)
      } finally {
        await handle.close()
      }
      return true
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code
      if (code !== 'ENXIO' || Date.now() > deadline) {
        log.warn(`Could not answer password prompt: ${code ?? (err as Error).message}`)
        return false
      }
      await new Promise((resolve) => setTimeout(resolve, 50))
    }
  }
}
