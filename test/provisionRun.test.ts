import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { addEventSink } from '../backend/events'
import { describeScript, runScript } from '../backend/provision'
import { IpcChannel, type ProvisionExit, type ProvisionOutput } from '../shared/ipc'

const SCRIPT = `#!/usr/bin/env bash
# @command read   "Read"
# @command apply  "Apply" args:
#
# @option volts  number:0..50 "Volts" for:apply required arg:set-volts:={}
# @option canid  select:00|07 "can_id" 07 arg:canid:={}
# @option HOST   string Host "robot 1"
set -euo pipefail
printf '<%s>' "$@"
echo " HOST=$HOST"
`

let dir: string

beforeAll(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'amphix-run-test-'))
  await fs.writeFile(path.join(dir, 'tool.sh'), SCRIPT)
})

afterAll(async () => {
  await fs.rm(dir, { recursive: true, force: true })
})

async function run(values: Record<string, string>, command?: string) {
  let out = ''
  let runId: number | undefined
  const exited = new Promise<ProvisionExit>((resolve) => {
    const off = addEventSink((channel, payload) => {
      if (channel === IpcChannel.ProvisionOutput) out += (payload as ProvisionOutput).data
      if (channel === IpcChannel.ProvisionExit && (payload as ProvisionExit).runId === runId) {
        off()
        resolve(payload as ProvisionExit)
      }
    })
  })
  const result = await runScript(dir, 'tool.sh', values, command)
  if (!result.ok) return { result, out: '' }
  runId = result.runId
  await exited
  return { result, out }
}

describe('runScript with @command', () => {
  it('describes only the options of the requested command', async () => {
    expect((await describeScript(dir, 'tool.sh')).options.map((o) => o.name)).toEqual(['canid', 'HOST'])
    const apply = await describeScript(dir, 'tool.sh', 'apply')
    expect(apply.command).toBe('apply')
    expect(apply.options.map((o) => o.name)).toEqual(['volts', 'canid', 'HOST'])
  })

  it('passes the built arguments and environment to the script', async () => {
    expect((await run({ canid: '00', volts: '9' }, 'read')).out).toBe('<read><canid:=00> HOST=robot 1\n')
    expect((await run({ volts: '26.5' }, 'apply')).out).toBe('<set-volts:=26.5><canid:=07> HOST=robot 1\n')
  })

  it('refuses a run with missing required values', async () => {
    const { result } = await run({}, 'apply')
    expect(result).toMatchObject({ ok: false, message: expect.stringMatching(/Volts \(volts\) is required/) })
  })
})
