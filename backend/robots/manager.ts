import fs from 'node:fs'
import path from 'node:path'
import {
  IpcChannel,
  type CommandResult,
  type ConnectionState,
  type DiscoveredRobot,
  type RobotAddResult,
  type RobotCommand,
  type RobotDescriptor,
  type RobotStatus,
  type Ros2BridgeTarget,
} from '../../shared/ipc'
import { broadcast } from '../events'
import { createLogger } from '../logger'
import { DEFAULT_BRIDGE_PORT, bridgeRobotId, validateTarget } from './bridgeProtocol'
import { discoverBridges } from './discovery'
import { SimulatedArmDriver, type RobotDriver } from './drivers'
import { Ros2BridgeDriver } from './ros2Bridge'
import { JOINT_LIMITS } from './simulation'

const log = createLogger('robot')

const ARM_JOINTS = ['base', 'shoulder', 'elbow', 'wrist_1', 'wrist_2', 'wrist_3']
const ARM_LIMITS = JOINT_LIMITS.map(([min, max]) => [min, max] as [number, number])

/** One saved ROS 2 bridge robot in `<data-dir>/robots.json`. */
interface SavedBridge {
  host: string
  port: number
  token?: string
  name?: string
  model?: string
}

const STORE_FILE = 'robots.json'

class RobotManager {
  private drivers = new Map<string, RobotDriver>()
  private states = new Map<string, ConnectionState>()
  private storePath: string | null = null

  register(driver: RobotDriver) {
    const { id } = driver.descriptor
    this.drivers.set(id, driver)
    this.states.set(id, 'disconnected')
    driver.onTelemetry((frame) => broadcast(IpcChannel.TelemetryFrame, frame))
    driver.onDescriptorChanged?.(() => {
      if (this.drivers.get(id) !== driver) return
      this.listChanged()
      this.save()
    })
    driver.onLinkLost?.((message) => {
      if (this.drivers.get(id) !== driver) return
      log.warn(`${driver.descriptor.name}: ${message}`)
      this.setState(id, 'error', message)
    })
  }

  /** Load the robots the user added. Call once with the host's data folder. */
  configure(dataDir: string) {
    if (this.storePath) return
    this.storePath = path.join(dataDir, STORE_FILE)
    let saved: SavedBridge[] = []
    try {
      const data = JSON.parse(fs.readFileSync(this.storePath, 'utf8')) as { robots?: unknown }
      saved = Array.isArray(data.robots) ? (data.robots as SavedBridge[]) : []
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') log.warn(`Could not read ${this.storePath}: ${(err as Error).message}`)
    }
    for (const entry of saved) {
      const port = Number(entry?.port ?? DEFAULT_BRIDGE_PORT)
      const host = typeof entry?.host === 'string' ? entry.host.trim() : ''
      if (validateTarget(host, port)) continue
      this.registerBridge(host, port, entry)
    }
    if (saved.length) this.listChanged()
  }

  private registerBridge(host: string, port: number, entry: Omit<SavedBridge, 'host' | 'port'>): Ros2BridgeDriver {
    const driver = new Ros2BridgeDriver(
      {
        id: bridgeRobotId(host, port),
        name: entry.name || host,
        model: entry.model || 'ROS 2 robot',
        transport: 'ros2',
        address: `${host.includes(':') ? `[${host}]` : host}:${port}`,
        jointNames: [],
        jointLimits: [],
        removable: true,
      },
      { host, port, token: entry.token || undefined },
    )
    this.register(driver)
    return driver
  }

  private save() {
    if (!this.storePath) return
    const robots: SavedBridge[] = []
    for (const driver of this.drivers.values()) {
      if (!(driver instanceof Ros2BridgeDriver)) continue
      const { host, port, token } = driver.target
      robots.push({ host, port, token, name: driver.descriptor.name, model: driver.descriptor.model })
    }
    try {
      fs.mkdirSync(path.dirname(this.storePath), { recursive: true })
      // Holds bridge tokens: owner-only.
      fs.writeFileSync(this.storePath, JSON.stringify({ version: 1, robots }, null, 2) + '\n', { mode: 0o600 })
    } catch (err) {
      log.error(`Could not save ${this.storePath}: ${(err as Error).message}`)
    }
  }

  private listChanged() {
    broadcast(IpcChannel.RobotListChanged, this.list())
  }

  async discover(timeoutMs?: number): Promise<DiscoveredRobot[]> {
    const found = await discoverBridges({ timeoutMs: typeof timeoutMs === 'number' ? timeoutMs : undefined })
    log.info(`LAN scan: ${found.length} bridge(s) found`)
    return found.map((robot) => {
      const id = bridgeRobotId(robot.host, robot.port)
      return this.drivers.has(id) ? { ...robot, registeredId: id } : robot
    })
  }

  add(target: Ros2BridgeTarget): RobotAddResult {
    const host = typeof target?.host === 'string' ? target.host.trim().replace(/^\[(.*)\]$/, '$1') : ''
    const port = target?.port === undefined || target.port === null ? DEFAULT_BRIDGE_PORT : Number(target.port)
    const error = validateTarget(host, port)
    if (error) return { ok: false, message: error }
    const token = typeof target.token === 'string' && target.token ? target.token : undefined
    const name = typeof target.name === 'string' ? target.name.trim().slice(0, 120) : ''

    const id = bridgeRobotId(host, port)
    const existing = this.drivers.get(id)
    if (existing instanceof Ros2BridgeDriver) {
      existing.update({ name: name || undefined }, token ?? existing.target.token)
      log.info(`Updated ${existing.descriptor.name} (${existing.descriptor.address})`)
    } else {
      const driver = this.registerBridge(host, port, { token, name })
      log.info(`Added ${driver.descriptor.name} (${driver.descriptor.address})`)
    }
    this.save()
    this.listChanged()
    return { ok: true, robot: this.drivers.get(id)!.descriptor }
  }

  async remove(robotId: string): Promise<CommandResult> {
    const driver = this.drivers.get(robotId)
    if (!driver) return { ok: false, message: `Unknown robot "${robotId}"` }
    if (!driver.descriptor.removable) return { ok: false, message: `${driver.descriptor.name} is built in and cannot be removed.` }
    await driver.disconnect()
    this.drivers.delete(robotId)
    this.states.delete(robotId)
    log.info(`Removed ${driver.descriptor.name}`)
    this.save()
    this.listChanged()
    return { ok: true }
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
    const state = this.states.get(robotId)
    if (state === 'connected' || state === 'connecting') return { robotId, state }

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
