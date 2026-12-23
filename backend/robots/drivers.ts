import type { CommandResult, ObjectsFrame, PointCloudFrame, RobotCommand, RobotDescriptor, RobotModel, TelemetryFrame } from '../../shared/ipc'
import { decodeCloud, encodeCloud, parseObjects } from './bridgeProtocol'
import { simulatedCloud, simulatedObjects } from './simScene'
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
  /** Optional: register the point cloud sink, for robots with a 3D sensor. Called once by the RobotManager. */
  onPointCloud?(listener: (frame: PointCloudFrame) => void): void
  /** Optional: register the recognised-objects sink. Called once by the RobotManager. */
  onObjects?(listener: (frame: ObjectsFrame) => void): void
  /** Optional: the 3D model `descriptor.modelRev` names, for robots that send one. */
  getModel?(): Promise<RobotModel | undefined>
  /** Optional: `descriptor` changed (the robot reported its name or joints). */
  onDescriptorChanged?(listener: () => void): void
  /** Optional: an established link dropped without `disconnect()` being called. */
  onLinkLost?(listener: (message: string) => void): void
}

const TELEMETRY_HZ = 20
/** The fake 3D sensor sends a cloud every this many telemetry frames (10 Hz). */
const CLOUD_EVERY = 2

export class SimulatedArmDriver implements RobotDriver {
  private state: SimState = createSimState()
  private timer: NodeJS.Timeout | null = null
  private listener: ((frame: TelemetryFrame) => void) | null = null
  private cloudListener: ((frame: PointCloudFrame) => void) | null = null
  private objectsListener: ((frame: ObjectsFrame) => void) | null = null

  constructor(readonly descriptor: RobotDescriptor) {}

  async connect() {
    // Emulate link negotiation latency.
    await new Promise((resolve) => setTimeout(resolve, 400))
    this.state = createSimState()
    const dt = 1 / TELEMETRY_HZ
    let tick = 0
    this.timer = setInterval(() => {
      this.state = stepSimulation(this.state, dt)
      if (tick++ % CLOUD_EVERY === 0) {
        // Through the wire formats, so the simulator exercises the same decoders as real robots.
        const now = Date.now()
        const cloud = this.cloudListener && decodeCloud(this.descriptor.id, encodeCloud(simulatedCloud(now)))
        if (cloud) this.cloudListener?.(cloud)
        const objects = this.objectsListener && parseObjects(this.descriptor.id, JSON.parse(JSON.stringify(simulatedObjects(now))))
        if (objects) this.objectsListener?.(objects)
      }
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

  onPointCloud(listener: (frame: PointCloudFrame) => void) {
    this.cloudListener = listener
  }

  onObjects(listener: (frame: ObjectsFrame) => void) {
    this.objectsListener = listener
  }
}
