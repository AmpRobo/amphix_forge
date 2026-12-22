import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { IpcChannel, type RobotDescriptor, type RobotStatus, type TelemetryFrame } from '../shared/ipc'
import { addEventSink } from '../backend/events'
import { createCoreHandlers, shutdownBackend } from '../backend/handlers'
import { seedEntries, withStatus, type RobotEntries } from '../src/state/robotEntries'

const SIM = 'sim-arm-01'

const descriptor = (id: string): RobotDescriptor => ({
  id,
  name: id,
  model: 'test',
  transport: 'simulated',
  address: `sim://${id}`,
  jointNames: [],
  jointLimits: [],
})

const frame = (robotId: string): TelemetryFrame => ({ robotId, timestamp: 1, joints: [], mode: 'idle' })

describe('robot connection state after a UI reload', () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'amphix-robot-status-'))
  const handlers = createCoreHandlers({ appInfo: () => ({}) as never, dataDir })
  const call = <T>(channel: string, ...args: unknown[]) => handlers[channel](...args) as Promise<T>

  afterAll(async () => {
    await shutdownBackend()
    fs.rmSync(dataDir, { recursive: true, force: true })
  })

  it('reports the state of a robot connected before the UI loaded', async () => {
    expect(await call<RobotStatus[]>(IpcChannel.RobotStatuses)).toContainEqual({ robotId: SIM, state: 'disconnected' })
    expect(await call<RobotStatus>(IpcChannel.RobotConnect, SIM)).toMatchObject({ robotId: SIM, state: 'connected' })

    // A reloaded renderer seeds its store from list + statuses.
    const list = await call<RobotDescriptor[]>(IpcChannel.RobotList)
    const statuses = await call<RobotStatus[]>(IpcChannel.RobotStatuses)
    expect(statuses.map((s) => s.robotId)).toEqual(list.map((d) => d.id))
    expect(seedEntries(list, statuses)[SIM].state).toBe('connected')
  })

  it('answers connect for an already connected robot with its state, without a status event', async () => {
    const events: unknown[] = []
    const remove = addEventSink((channel, payload) => {
      if (channel === IpcChannel.RobotStatus) events.push(payload)
    })
    try {
      expect(await call<RobotStatus>(IpcChannel.RobotConnect, SIM)).toEqual({ robotId: SIM, state: 'connected' })
      expect(events).toEqual([])
    } finally {
      remove()
    }
  })

  it('reports disconnected after a disconnect', async () => {
    expect(await call<RobotStatus>(IpcChannel.RobotDisconnect, SIM)).toMatchObject({ state: 'disconnected' })
    expect(await call<RobotStatus[]>(IpcChannel.RobotStatuses)).toContainEqual(
      expect.objectContaining({ robotId: SIM, state: 'disconnected' }),
    )
  })
})

describe('renderer robot entries', () => {
  it('seeds each robot with its reported state, defaulting to disconnected', () => {
    const entries = seedEntries(
      [descriptor('a'), descriptor('b'), descriptor('c')],
      [
        { robotId: 'a', state: 'connected' },
        { robotId: 'b', state: 'error', message: 'link lost' },
        { robotId: 'gone', state: 'connected' },
      ],
    )
    expect(Object.keys(entries)).toEqual(['a', 'b', 'c'])
    expect(entries.a).toMatchObject({ state: 'connected', history: [] })
    expect(entries.b).toMatchObject({ state: 'error', message: 'link lost' })
    expect(entries.c.state).toBe('disconnected')
  })

  it('applies a status: keeps readings while connected, drops them on disconnect or error', () => {
    const f = frame('a')
    const entries: RobotEntries = { a: { descriptor: descriptor('a'), state: 'connected', latest: f, history: [f] } }

    const same = withStatus(entries, { robotId: 'a', state: 'connected' })
    expect(same.a).toMatchObject({ state: 'connected', latest: f, history: [f] })

    for (const state of ['disconnected', 'error'] as const) {
      const next = withStatus(entries, { robotId: 'a', state, message: 'x' })
      expect(next.a).toMatchObject({ state, message: 'x', latest: undefined, history: [] })
    }
  })

  it('leaves the entries unchanged for an unknown robot', () => {
    const entries: RobotEntries = { a: { descriptor: descriptor('a'), state: 'disconnected', history: [] } }
    expect(withStatus(entries, { robotId: 'zzz', state: 'connected' })).toBe(entries)
  })
})
