import { describe, expect, it } from 'vitest'
import {
  JOINT_LIMITS,
  MAX_JOINT_SPEED,
  applyCommand,
  createSimState,
  stepSimulation,
} from '../electron/main/robots/simulation'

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
