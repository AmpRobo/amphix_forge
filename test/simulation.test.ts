import { describe, expect, it } from 'vitest'
import {
  JOINT_LIMITS,
  MAX_JOINT_SPEED,
  applyCommand,
  createSimState,
  stepSimulation,
} from '../backend/robots/simulation'
import { decodeCloud, decodeImage, encodeCloud, encodeImage, isRosTopic, parseObjects } from '../backend/robots/bridgeProtocol'
import { SIM_IMAGE_TOPICS, simulatedImage } from '../backend/robots/simCamera'
import { SIM_CLOUD_RANGE_M, SIM_CLOUD_SCALE, WALK_RADIUS_M, simulatedCloud, simulatedObjects, walkerPosition } from '../backend/robots/simScene'

function run(state: ReturnType<typeof createSimState>, seconds: number, dt = 0.05) {
  for (let t = 0; t < seconds; t += dt) state = stepSimulation(state, dt)
  return state
}

describe('simulated arm', () => {
  it('starts idle at the zero pose', () => {
    const s = createSimState()
    expect(s.mode).toBe('idle')
    expect(s.joints).toEqual(JOINT_LIMITS.map(() => 0))
  })

  it('moves joints and drains battery while running', () => {
    const { state } = applyCommand(createSimState(), { type: 'run' })
    const after = run(state, 2)
    expect(after.joints.some((q) => Math.abs(q) > 1)).toBe(true)
    expect(after.battery).toBeLessThan(100)
    expect(after.temperature).toBeGreaterThan(25)
  })

  it('keeps every joint inside its limits', () => {
    const { state } = applyCommand(createSimState(), { type: 'run' })
    const after = run(state, 60)
    after.joints.forEach((q, i) => {
      expect(q).toBeGreaterThanOrEqual(JOINT_LIMITS[i][0])
      expect(q).toBeLessThanOrEqual(JOINT_LIMITS[i][1])
    })
  })

  it('never exceeds the joint speed limit', () => {
    const dt = 0.05
    let s = applyCommand(createSimState(), { type: 'run' }).state
    for (let k = 0; k < 200; k++) {
      const next = stepSimulation(s, dt)
      next.joints.forEach((q, i) => {
        expect(Math.abs(q - s.joints[i])).toBeLessThanOrEqual(MAX_JOINT_SPEED * dt + 1e-9)
      })
      s = next
    }
  })

  it('homes back to zero and returns to idle', () => {
    let s = run(applyCommand(createSimState(), { type: 'run' }).state, 3)
    s = applyCommand(s, { type: 'home' }).state
    s = run(s, 10)
    expect(s.mode).toBe('idle')
    expect(s.joints.every((q) => q === 0)).toBe(true)
  })

  it('latches e-stop until homed', () => {
    let s = applyCommand(createSimState(), { type: 'estop' }).state
    const rejected = applyCommand(s, { type: 'run' })
    expect(rejected.error).toMatch(/E-stop/)
    expect(applyCommand(s, { type: 'stop' }).state.mode).toBe('estop')

    s = run(applyCommand(s, { type: 'home' }).state, 1)
    expect(applyCommand(s, { type: 'run' }).state.mode).toBe('running')
  })
})

describe('simulated 3D sensor', () => {
  const points = (xyz: Int16Array, scale: number) =>
    Array.from({ length: xyz.length / 3 }, (_, i) => [xyz[i * 3] * scale, xyz[i * 3 + 1] * scale, xyz[i * 3 + 2] * scale])

  it('sends a cropped cloud that fits the wire format', () => {
    const cloud = simulatedCloud(1_000)
    expect(cloud).toMatchObject({ t: 1_000, scale: SIM_CLOUD_SCALE, range: SIM_CLOUD_RANGE_M })
    const pts = points(cloud.xyz, cloud.scale)
    expect(pts.length).toBeGreaterThan(5_000)
    expect(pts.length).toBeLessThan(50_000)
    // Everything within range (plus rounding), and the floor is there.
    expect(Math.max(...pts.map(([x, y, z]) => Math.hypot(x, y, z)))).toBeLessThanOrEqual(SIM_CLOUD_RANGE_M + 0.002)
    expect(pts.filter(([, , z]) => Math.abs(z) < 0.02).length).toBeGreaterThan(1_000)
    expect(decodeCloud('sim', encodeCloud(cloud))?.count).toBe(pts.length)
  })

  it('moves the walker between frames', () => {
    const near = ([wx, wy]: [number, number], xyz: Int16Array) =>
      points(xyz, SIM_CLOUD_SCALE).filter(([x, y, z]) => z > 1.0 && Math.hypot(x - wx, y - wy) < 0.25).length
    const at0 = walkerPosition(0)
    const at5 = walkerPosition(5)
    expect(Math.hypot(at0[0] - at5[0], at0[1] - at5[1])).toBeGreaterThan(1)
    expect(Math.hypot(...at0)).toBeCloseTo(WALK_RADIUS_M)
    // The walker's upper body shows where it is now and is gone from where it was.
    expect(near(at5, simulatedCloud(5_000).xyz)).toBeGreaterThan(50)
    expect(near(at0, simulatedCloud(5_000).xyz)).toBe(0)
  })
})

describe('simulated cameras', () => {
  it('sends moving pictures for its topics only', () => {
    for (const topic of SIM_IMAGE_TOPICS) {
      expect(isRosTopic(topic)).toBe(true)
      const at = (ms: number) => decodeImage('sim', topic, encodeImage(simulatedImage(topic, ms)!))!
      const frame = at(1_000)
      expect(frame).toMatchObject({ topic, timestamp: 1_000, mime: 'image/png', width: 320, height: 240 })
      expect(Buffer.from(frame.data.subarray(1, 4)).toString()).toBe('PNG')
      expect(Buffer.compare(frame.data, at(1_000).data)).toBe(0)
      expect(Buffer.compare(frame.data, at(1_500).data)).not.toBe(0)
    }
    expect(simulatedImage('/other', 0)).toBeUndefined()
  })
})

describe('simulated detector', () => {
  it('recognises the walker where it is, moving, and the table', () => {
    for (const ms of [0, 2_500, 9_000]) {
      const frame = parseObjects('sim', JSON.parse(JSON.stringify(simulatedObjects(ms))))!
      expect(frame.objects.map((o) => o.label).sort()).toEqual(['pedestrian', 'table'])
      const walker = frame.objects.find((o) => o.label === 'pedestrian')!
      const [wx, wy] = walkerPosition(ms / 1000)
      expect(walker).toMatchObject({ id: 'sim-walker-1', shape: 'cylinder' })
      expect(walker.x).toBeCloseTo(wx)
      expect(walker.y).toBeCloseTo(wy)
      expect(walker.speed).toBeGreaterThan(0.3)
      // Heading along the circle: perpendicular to the radius.
      expect(Math.cos(walker.yaw) * wx + Math.sin(walker.yaw) * wy).toBeCloseTo(0)
      expect(walker.confidence).toBeGreaterThan(0.7)
      expect(walker.confidence).toBeLessThanOrEqual(1)
      // Nearest first.
      const d = frame.objects.map((o) => Math.hypot(o.x, o.y, o.z))
      expect(d).toEqual([...d].sort((a, b) => a - b))
    }
  })
})
