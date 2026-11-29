import { BrowserWindow } from 'electron'
import {
  IpcChannel,
  type CommandResult,
  type ConnectionState,
  type RobotCommand,
  type RobotDescriptor,
  type RobotStatus,
} from '../../../shared/ipc'
import { createLogger } from '../logger'
import { SimulatedArmDriver, type RobotDriver } from './drivers'
import { JOINT_LIMITS } from './simulation'

const log = createLogger('robot')

const ARM_JOINTS = ['base', 'shoulder', 'elbow', 'wrist_1', 'wrist_2', 'wrist_3']
const ARM_LIMITS = JOINT_LIMITS.map(([min, max]) => [min, max] as [number, number])

function broadcast(channel: string, payload: unknown) {
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) win.webContents.send(channel, payload)
  }
}

class RobotManager {
  private drivers = new Map<string, RobotDriver>()
  private states = new Map<string, ConnectionState>()

  register(driver: RobotDriver) {
    const { id } = driver.descriptor
    this.drivers.set(id, driver)
    this.states.set(id, 'disconnected')
    driver.onTelemetry((frame) => broadcast(IpcChannel.TelemetryFrame, frame))
  }

  list(): RobotDescriptor[] {
    return [...this.drivers.values()].map((d) => d.descriptor)
  }

  private setState(robotId: string, state: ConnectionState, message?: string): RobotStatus {
    this.states.set(robotId, state)
    const status: RobotStatus = { robotId, state, message }
    broadcast(IpcChannel.RobotStatus, status)
    return status
  }

  async connect(robotId: string): Promise<RobotStatus> {
    const driver = this.drivers.get(robotId)
    if (!driver) return { robotId, state: 'error', message: `Unknown robot "${robotId}"` }
    if (this.states.get(robotId) === 'connected') return { robotId, state: 'connected' }

    this.setState(robotId, 'connecting')
    log.info(`Connecting to ${driver.descriptor.name} (${driver.descriptor.address})`)
    try {
      await driver.connect()
      log.info(`Connected to ${driver.descriptor.name}`)
      return this.setState(robotId, 'connected')
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      log.error(`Failed to connect to ${driver.descriptor.name}: ${message}`)
      return this.setState(robotId, 'error', message)
    }
  }

  async disconnect(robotId: string): Promise<RobotStatus> {
    const driver = this.drivers.get(robotId)
    if (!driver) return { robotId, state: 'error', message: `Unknown robot "${robotId}"` }
    await driver.disconnect()
    log.info(`Disconnected from ${driver.descriptor.name}`)
    return this.setState(robotId, 'disconnected')
  }

  async command(robotId: string, command: RobotCommand): Promise<CommandResult> {
    const driver = this.drivers.get(robotId)
    if (!driver) return { ok: false, message: `Unknown robot "${robotId}"` }
    const result = await driver.command(command)
    if (result.ok) log.info(`${driver.descriptor.name} <- ${command.type}`)
    else log.warn(`${driver.descriptor.name} rejected ${command.type}: ${result.message}`)
    return result
  }

  async disconnectAll() {
    await Promise.all([...this.drivers.values()].map((d) => d.disconnect()))
  }
}

export const robotManager = new RobotManager()

// Demo fleet. Replace / extend with discovered hardware.
robotManager.register(
  new SimulatedArmDriver({
    id: 'sim-arm-01',
    name: 'AmphiX Arm (Sim)',
    model: 'AX-6 simulated',
    transport: 'simulated',
    address: 'sim://localhost/arm-01',
    jointNames: ARM_JOINTS,
    jointLimits: ARM_LIMITS,
  }),
)
robotManager.register(
  new SimulatedArmDriver({
    id: 'sim-arm-02',
    name: 'AmphiX Arm B (Sim)',
    model: 'AX-6 simulated',
    transport: 'simulated',
    address: 'sim://localhost/arm-02',
    jointNames: ARM_JOINTS,
    jointLimits: ARM_LIMITS,
  }),
)
