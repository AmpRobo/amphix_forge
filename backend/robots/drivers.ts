import type { CommandResult, RobotCommand, RobotDescriptor, TelemetryFrame } from '../../shared/ipc'
import { applyCommand, createSimState, stepSimulation, type SimState } from './simulation'

/**
 * A driver talks to one physical (or simulated) robot.
 * Real transports (serial, TCP, ROS 2 bridge, ...) implement this same interface.
 */
export interface RobotDriver {
  readonly descriptor: RobotDescriptor
  connect(): Promise<void>
  disconnect(): Promise<void>
  command(command: RobotCommand): Promise<CommandResult>
  /** Register the telemetry sink. Called once by the RobotManager. */
  onTelemetry(listener: (frame: TelemetryFrame) => void): void
  /** Optional: `descriptor` changed (the robot reported its name or joints). */
  onDescriptorChanged?(listener: () => void): void
  /** Optional: an established link dropped without `disconnect()` being called. */
  onLinkLost?(listener: (message: string) => void): void
}

const TELEMETRY_HZ = 20

export class SimulatedArmDriver implements RobotDriver {
  private state: SimState = createSimState()
  private timer: NodeJS.Timeout | null = null
  private listener: ((frame: TelemetryFrame) => void) | null = null

  constructor(readonly descriptor: RobotDescriptor) {}

  async connect() {
    // Emulate link negotiation latency.
    await new Promise((resolve) => setTimeout(resolve, 400))
    this.state = createSimState()
    const dt = 1 / TELEMETRY_HZ
    this.timer = setInterval(() => {
      this.state = stepSimulation(this.state, dt)
      this.listener?.({
        robotId: this.descriptor.id,
        timestamp: Date.now(),
        joints: this.state.joints,
        battery: this.state.battery,
        temperature: this.state.temperature,
        mode: this.state.mode,
      })
    }, dt * 1000)
  }

  async disconnect() {
    if (this.timer) clearInterval(this.timer)
    this.timer = null
  }

  async command(command: RobotCommand): Promise<CommandResult> {
    if (!this.timer) return { ok: false, message: 'Robot is not connected.' }
    const { state, error } = applyCommand(this.state, command)
    this.state = state
    return error ? { ok: false, message: error } : { ok: true }
  }

  onTelemetry(listener: (frame: TelemetryFrame) => void) {
    this.listener = listener
  }
}
