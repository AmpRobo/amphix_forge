import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { addEventSink } from '../backend/events'
import type { RobotDriver } from '../backend/robots/drivers'
import { robotManager } from '../backend/robots/manager'
import { IMAGE_WATCH_PERIOD_MS, IpcChannel, type ImageFrame } from '../shared/ipc'

/** A robot that only records which image topics are asked of it. */
function fakeRobot(id: string) {
  const asked: string[][] = []
  let send: (frame: ImageFrame) => void = () => {}
  const driver: RobotDriver = {
    descriptor: { id, name: id, model: '', transport: 'mqtt', address: '', jointNames: [], jointLimits: [] },
    connect: async () => {},
    disconnect: async () => {},
    command: async () => ({ ok: true }),
    onTelemetry: () => {},
    watchImages: (topics) => void asked.push([...topics].sort()),
    onImage: (listener) => (send = listener),
  }
  robotManager.register(driver)
  return { now: () => asked.at(-1), send: (frame: ImageFrame) => send(frame) }
}

describe('image viewers', () => {
  beforeEach(() => void vi.useFakeTimers())
  afterEach(() => void vi.useRealTimers())

  it('asks each robot for what its viewers look at', () => {
    const a = fakeRobot('a')
    const b = fakeRobot('b')
    robotManager.watchImage('v1', 'a', '/front')
    robotManager.watchImage('v2', 'a', '/rear')
    robotManager.watchImage('v3', 'a', '/front')
    expect(a.now()).toEqual(['/front', '/rear'])
    robotManager.watchImage('v1', 'a') // v3 still looks at it
    expect(a.now()).toEqual(['/front', '/rear'])
    robotManager.watchImage('v3', 'b', '/front')
    expect([a.now(), b.now()]).toEqual([['/rear'], ['/front']])
    robotManager.watchImage('v2', 'a', '/#') // not a topic name: nothing
    expect(a.now()).toEqual([])
    robotManager.watchImage('v3', 'b')
    expect(b.now()).toEqual([])
  })

  it('forgets a viewer that falls silent', () => {
    const c = fakeRobot('c')
    robotManager.watchImage('v1', 'c', '/front')
    for (let i = 0; i < 5; i++) {
      vi.advanceTimersByTime(IMAGE_WATCH_PERIOD_MS)
      robotManager.watchImage('v1', 'c', '/front')
    }
    expect(c.now()).toEqual(['/front'])
    vi.advanceTimersByTime(3 * IMAGE_WATCH_PERIOD_MS)
    expect(c.now()).toEqual([])
  })

  it('passes frames on to the UI', () => {
    const d = fakeRobot('d')
    const events: [string, unknown][] = []
    const off = addEventSink((channel, payload) => events.push([channel, payload]))
    const frame: ImageFrame = { robotId: 'd', topic: '/front', timestamp: 1, width: 1, height: 1, encoding: 'rgb8', mime: 'image/png', data: Uint8Array.of(1) }
    d.send(frame)
    off()
    expect(events).toEqual([[IpcChannel.ImageFrame, frame]])
  })
})
