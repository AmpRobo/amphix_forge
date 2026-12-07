import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { answerPasswordRequest, pendingPasswordRequests } from '../backend/askpass'
import { addEventSink } from '../backend/events'
import { runScript } from '../backend/provision'
import { IpcChannel, type ProvisionExit, type ProvisionOutput, type ProvisionPasswordRequest } from '../shared/ipc'

const posix = process.platform !== 'win32'

let tmp: string
let savedPath: string | undefined

beforeAll(async () => {
  tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'amphix-askpass-test-'))
  // A stand-in for the real sudo, found first on PATH, that just prints its arguments.
  const fakeBin = path.join(tmp, 'fakebin')
  await fs.mkdir(fakeBin)
  await fs.writeFile(path.join(fakeBin, 'sudo'), '#!/bin/bash\necho "sudo-args: $*"\n', { mode: 0o755 })
  savedPath = process.env.PATH
  process.env.PATH = `${fakeBin}${path.delimiter}${process.env.PATH}`
})

afterAll(async () => {
  process.env.PATH = savedPath
  await fs.rm(tmp, { recursive: true, force: true })
})

/** Run `body` as a provision script; `onPrompt` answers each password request. */
/** `onPrompt` returning `null` leaves the request unanswered. */
async function run(body: string, onPrompt: (req: ProvisionPasswordRequest) => string | undefined | null = () => undefined) {
  const name = `t${Math.random().toString(36).slice(2)}.sh`
  await fs.writeFile(path.join(tmp, name), `#!/usr/bin/env bash\n${body}\n`)
  let out = ''
  const prompts: ProvisionPasswordRequest[] = []
  const done: string[] = []
  let runId: number | undefined
  const exited = new Promise<ProvisionExit>((resolve) => {
    const off = addEventSink((channel, payload) => {
      if (channel === IpcChannel.ProvisionOutput) out += (payload as ProvisionOutput).data
      if (channel === IpcChannel.ProvisionPasswordDone) done.push((payload as { requestId: string }).requestId)
      if (channel === IpcChannel.ProvisionPasswordRequest) {
        const req = payload as ProvisionPasswordRequest
        prompts.push(req)
        const answer = onPrompt(req)
        if (answer !== null) void answerPasswordRequest(req.requestId, answer)
      }
      if (channel === IpcChannel.ProvisionExit && (payload as ProvisionExit).runId === runId) {
        off()
        resolve(payload as ProvisionExit)
      }
    })
  })
  const result = await runScript(tmp, name, {})
  expect(result.ok).toBe(true)
  runId = result.runId
  const exit = await exited
  return { out, exit, prompts, done }
}

describe.runIf(posix)('sudo password prompts', () => {
  it('passes the dialog answer to the askpass caller', async () => {
    const { out, exit, prompts, done } = await run('printf "got:%s\\n" "$("$SUDO_ASKPASS" "[sudo] password for test: ")"', () => 'p@ss w0rd\\$`"\'')
    expect(exit.code).toBe(0)
    expect(out).toBe('got:p@ss w0rd\\$`"\'\n')
    expect(prompts).toHaveLength(1)
    expect(prompts[0]).toMatchObject({ prompt: '[sudo] password for test: ' })
    expect(done).toEqual([prompts[0].requestId])
    expect(pendingPasswordRequests()).toEqual([])
  })

  it('makes the askpass helper fail when cancelled', async () => {
    const { out, exit } = await run('"$SUDO_ASKPASS" "Password:" && echo answered || echo cancelled', () => undefined)
    expect(exit.code).toBe(0)
    expect(out).toBe('cancelled\n')
  })

  it('asks again for each attempt', async () => {
    let n = 0
    const { out } = await run('for i in 1 2; do "$SUDO_ASKPASS" "try $i"; done', () => `pw${++n}`)
    expect(out).toBe('pw1\npw2\n')
  })

  it('adds -A to plain sudo calls, except with -S', async () => {
    const { out } = await run(
      [
        'sudo ip link set can0 up',
        'sudo -S true',
        'sudo -nS true',
        'sudo -u root -S true',
        'sudo --stdin true',
        'sudo -p "Say:" true',
        'sudo -u Sam true',
      ].join('\n'),
    )
    expect(out.trim().split('\n')).toEqual([
      'sudo-args: -A ip link set can0 up',
      'sudo-args: -S true',
      'sudo-args: -nS true',
      'sudo-args: -u root -S true',
      'sudo-args: --stdin true',
      'sudo-args: -A -p Say: true',
      'sudo-args: -A -u Sam true',
    ])
  })

  it('closes open prompts when the script ends', async () => {
    const { out, exit, prompts, done } = await run('"$SUDO_ASKPASS" "Password:" >/dev/null 2>&1 & echo $!; sleep 0.5', () => null)
    process.kill(Number(out.trim())) // the orphaned helper; Stop would kill the whole process group
    expect(exit.code).toBe(0)
    expect(prompts).toHaveLength(1)
    expect(done).toEqual([prompts[0].requestId])
    expect(pendingPasswordRequests()).toEqual([])
    expect(await answerPasswordRequest(prompts[0].requestId, 'late')).toBe(false)
  })

  it('removes the askpass folder after the run', async () => {
    const { out } = await run('echo "$SUDO_ASKPASS"')
    const helper = out.trim()
    expect(helper).toMatch(/amphix-askpass-.*\/askpass$/)
    // Cleanup runs right after the exit event.
    await expect.poll(() => fs.stat(path.dirname(helper)).then(() => 'present', () => 'gone')).toBe('gone')
  })
})
