import type { RobotCommand, RobotMode } from '../../../shared/ipc'

/**
 * Pure, side-effect-free kinematic simulation of a 6-DOF arm.
 * Kept free of Electron imports so it can be unit tested directly.
 */

export interface SimState {
  mode: RobotMode
  /** seconds spent in the `running` trajectory */
  phase: number
  joints: number[]
  battery: number
  temperature: number
}

export const JOINT_LIMITS: ReadonlyArray<readonly [number, number]> = [
  [-170, 170],
  [-120, 120],
  [-150, 150],
  [-180, 180],
  [-120, 120],
  [-360, 360],
]

const AMBIENT_C = 25
/** Max joint speed in deg/s (applies to running and homing). */
export const MAX_JOINT_SPEED = 90

export function createSimState(): SimState {
  return {
    mode: 'idle',
    phase: 0,
    joints: JOINT_LIMITS.map(() => 0),
    battery: 100,
    temperature: AMBIENT_C,
  }
}

function clamp(value: number, min: number, max: number) {
  return Math.min(max, Math.max(min, value))
}

/** Step `from` toward `to` by at most `maxStep`. */
function moveToward(from: number, to: number, maxStep: number) {
  const delta = to - from
  return Math.abs(delta) <= maxStep ? to : from + Math.sign(delta) * maxStep
}

/** Target pose of the demo trajectory at time `t` (s). */
export function trajectory(t: number): number[] {
  return JOINT_LIMITS.map(([min, max], i) => {
    // Capped so the demo stays under MAX_JOINT_SPEED and draws smooth sines.
    const amplitude = Math.min((max - min) * 0.2, 60)
    return amplitude * Math.sin(t * (0.4 + i * 0.15) + i)
  })
}

/** Advance the simulation by `dt` seconds. Returns a new state. */
export function stepSimulation(state: SimState, dt: number): SimState {
  const next: SimState = { ...state, joints: [...state.joints] }

  switch (state.mode) {
    case 'running': {
      next.phase = state.phase + dt
      const target = trajectory(next.phase)
      next.joints = state.joints.map((q, i) => moveToward(q, target[i], MAX_JOINT_SPEED * dt))
      next.battery = clamp(state.battery - dt * 0.05, 0, 100)
      next.temperature = Math.min(state.temperature + dt * 0.3, 65)
      if (next.battery <= 0) next.mode = 'idle'
      break
    }
    case 'homing': {
      next.joints = state.joints.map((q) => moveToward(q, 0, MAX_JOINT_SPEED * dt))
      if (next.joints.every((q) => q === 0)) {
        next.mode = 'idle'
        next.phase = 0
      }
      next.temperature = Math.max(state.temperature - dt * 0.1, AMBIENT_C)
      break
    }
    case 'idle':
    case 'estop': {
      next.temperature = Math.max(state.temperature - dt * 0.2, AMBIENT_C)
      break
    }
  }

  next.joints = next.joints.map((q, i) => clamp(q, JOINT_LIMITS[i][0], JOINT_LIMITS[i][1]))
  return next
}

/** Apply an operator command. Returns the new state and an error message if rejected. */
export function applyCommand(state: SimState, command: RobotCommand): { state: SimState; error?: string } {
  switch (command.type) {
    case 'estop':
      return { state: { ...state, mode: 'estop' } }
    case 'stop':
      if (state.mode === 'estop') return { state }
      return { state: { ...state, mode: 'idle' } }
    case 'home':
      return { state: { ...state, mode: 'homing' } }
    case 'run':
      if (state.mode === 'estop') return { state, error: 'E-stop is latched. Home the robot first.' }
      if (state.battery <= 0) return { state, error: 'Battery depleted.' }
      return { state: { ...state, mode: 'running' } }
  }
}
