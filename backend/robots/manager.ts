import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import {
  IMAGE_WATCH_PERIOD_MS,
  IpcChannel,
  type BrokerAddResult,
  type BrokerConfig,
  type BrokerInfo,
  type CommandResult,
  type ConnectionState,
  type DiscoveredRobot,
  type ImageTopicsResult,
  type RobotCommand,
  type RobotDescriptor,
  type RobotLastState,
  type RobotModel,
  type RobotStatus,
} from '../../shared/ipc'
import { broadcast } from '../events'
import { createLogger } from '../logger'
import { DEFAULT_TOPIC_PREFIX, isRosTopic, isValidPrefix, normalizeBrokerUrl } from './bridgeProtocol'
import { discoverBridges } from './discovery'
import { SimulatedArmDriver, type RobotDriver } from './drivers'
import { ModelStore } from './modelStore'
import { BrokerConnection, type BrokerSettings } from './mqttBroker'
import { MqttRobotDriver } from './mqttRobot'
import { JOINT_LIMITS } from './simulation'

const log = createLogger('robot')

const ARM_JOINTS = ['base', 'shoulder', 'elbow', 'wrist_1', 'wrist_2', 'wrist_3']
const ARM_LIMITS = JOINT_LIMITS.map(([min, max]) => [min, max] as [number, number])

const STORE_FILE = 'brokers.json'
const MODELS_DIR = 'models'

interface BrokerEntry {
  connection: BrokerConnection
  state: ConnectionState
  message?: string
  /** robot id on the broker -> driver */
  robots: Map<string, MqttRobotDriver>
  /** Presence / state that arrived before the robot's info. */
  early: Map<string, { online?: boolean; state?: RobotLastState }>
}

/** Stable id for a broker URL + prefix, so robot ids survive restarts. */
function brokerIdFor(url: string, prefix: string) {
  return 'b' + createHash('sha1').update(`${url}|${prefix}`).digest('hex').slice(0, 8)
}

class RobotManager {
  private drivers = new Map<string, RobotDriver>()
  /** Last connection status of each registered robot, keyed by robot id. */
  private status = new Map<string, RobotStatus>()
  private brokers = new Map<string, BrokerEntry>()
  /** Who looks at which image topic, by viewer id. Forgotten unless renewed: a closed browser tab says nothing. */
  private imageViewers = new Map<string, { robotId: string; topic: string; expiry: NodeJS.Timeout }>()
  private storePath: string | null = null
  private models: ModelStore | undefined
  private listTimer: NodeJS.Timeout | null = null
  private brokerTimer: NodeJS.Timeout | null = null

  register(driver: RobotDriver) {
    const { id } = driver.descriptor
    this.drivers.set(id, driver)
    this.status.set(id, { robotId: id, state: 'disconnected' })
    driver.onTelemetry((frame) => broadcast(IpcChannel.TelemetryFrame, frame))
    driver.onPointCloud?.((frame) => broadcast(IpcChannel.PointCloudFrame, frame))
    driver.onObjects?.((frame) => broadcast(IpcChannel.ObjectsFrame, frame))
    driver.onImage?.((frame) => broadcast(IpcChannel.ImageFrame, frame))
    driver.onDescriptorChanged?.(() => {
      if (this.drivers.get(id) === driver) this.listChanged()
    })
    driver.onLinkLost?.((message) => {
      if (this.drivers.get(id) !== driver) return
      log.warn(`${driver.descriptor.name}: ${message}`)
      this.setState(id, 'error', message)
    })
  }

  /** Remove `driver` (only if it is still the one registered under its id) and stop it. */
  private async unregister(driver: RobotDriver) {
    const { id } = driver.descriptor
    if (this.drivers.get(id) !== driver) {
      await driver.disconnect()
      return
    }
    this.drivers.delete(id)
    this.status.delete(id)
    await driver.disconnect()
    broadcast(IpcChannel.RobotStatus, { robotId: id, state: 'disconnected' } satisfies RobotStatus)
    this.listChanged()
  }

  list(): RobotDescriptor[] {
    return [...this.drivers.values()].map((d) => d.descriptor)
  }

  /** Current connection status of every robot, in `list()` order. */
  statuses(): RobotStatus[] {
    return [...this.drivers.keys()].map((robotId) => this.status.get(robotId) ?? { robotId, state: 'disconnected' })
  }

  /** Coalesce list broadcasts: presence / state updates can come in bursts. */
  private listChanged() {
    if (this.listTimer) return
    this.listTimer = setTimeout(() => {
      this.listTimer = null
      broadcast(IpcChannel.RobotListChanged, this.list())
    }, 50)
  }

  private brokersChanged() {
    if (this.brokerTimer) return
    this.brokerTimer = setTimeout(() => {
      this.brokerTimer = null
      broadcast(IpcChannel.BrokerChanged, this.listBrokers())
    }, 50)
  }

  private setState(robotId: string, state: ConnectionState, message?: string): RobotStatus {
    const status: RobotStatus = { robotId, state, message }
    this.status.set(robotId, status)
    broadcast(IpcChannel.RobotStatus, status)
    return status
  }

  async connect(robotId: string): Promise<RobotStatus> {
    const driver = this.drivers.get(robotId)
    if (!driver) return { robotId, state: 'error', message: `Unknown robot "${robotId}"` }
    const state = this.status.get(robotId)?.state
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

  /** A robot's 3D model; `undefined` when it has none (`descriptor.modelRev` is unset). */
  async getModel(robotId: string): Promise<RobotModel | undefined> {
    return this.drivers.get(robotId)?.getModel?.()
  }

  async imageTopics(robotId: string): Promise<ImageTopicsResult> {
    const driver = this.drivers.get(robotId)
    if (!driver) return { ok: false, topics: [], message: `Unknown robot "${robotId}"` }
    return (await driver.imageTopics?.()) ?? { ok: true, topics: [] }
  }

  /** `viewerId` looks at this image topic for the next 3 watch periods, or at none. */
  watchImage(viewerId: string, robotId: string, topic?: string) {
    const before = this.imageViewers.get(viewerId)
    clearTimeout(before?.expiry)
    this.imageViewers.delete(viewerId)
    // The name becomes part of an MQTT subscription.
    if (isRosTopic(topic)) {
      const expiry = setTimeout(() => this.watchImage(viewerId, robotId), 3 * IMAGE_WATCH_PERIOD_MS)
      this.imageViewers.set(viewerId, { robotId, topic, expiry })
    }
    for (const id of new Set([before?.robotId ?? robotId, robotId])) {
      const topics = [...this.imageViewers.values()].filter((v) => v.robotId === id).map((v) => v.topic)
      this.drivers.get(id)?.watchImages?.([...new Set(topics)])
    }
  }

  async disconnectAll() {
    await Promise.all([...this.drivers.values()].map((d) => d.disconnect()))
    await Promise.all([...this.brokers.values()].map((b) => b.connection.stop()))
  }

  // ------------------------------------------------------------ brokers

  /** Load and connect the saved brokers. Call once with the host's data folder. */
  configure(dataDir: string) {
    if (this.storePath) return
    this.storePath = path.join(dataDir, STORE_FILE)
    this.models = new ModelStore(path.join(dataDir, MODELS_DIR))
    let saved: unknown[] = []
    try {
      const data = JSON.parse(fs.readFileSync(this.storePath, 'utf8')) as { brokers?: unknown }
      saved = Array.isArray(data.brokers) ? data.brokers : []
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') log.warn(`Could not read ${this.storePath}: ${(err as Error).message}`)
    }
    for (const entry of saved) {
      const settings = this.validate(entry as BrokerConfig)
      if ('error' in settings) log.warn(`Skipping saved broker: ${settings.error}`)
      else this.startBroker(settings)
    }
  }

  listBrokers(): BrokerInfo[] {
    return [...this.brokers.entries()].map(([id, b]) => {
      const { name, url, username, topicPrefix } = b.connection.settings
      return { id, name, url, username, topicPrefix, state: b.state, message: b.message, robotCount: b.robots.size }
    })
  }

  async addBroker(config: BrokerConfig): Promise<BrokerAddResult> {
    const settings = this.validate(config)
    if ('error' in settings) return { ok: false, message: settings.error }
    const existing = this.brokers.get(settings.id)
    if (existing) {
      // Keep the saved password when the form left it empty.
      if (!config.password) settings.password = existing.connection.settings.password
      await this.stopBroker(settings.id)
      log.info(`Updated broker ${settings.name} (${settings.url})`)
    } else {
      log.info(`Added broker ${settings.name} (${settings.url})`)
    }
    this.startBroker(settings)
    this.save()
    return { ok: true, broker: this.listBrokers().find((b) => b.id === settings.id) }
  }

  async removeBroker(brokerId: string): Promise<CommandResult> {
    const entry = this.brokers.get(brokerId)
    if (!entry) return { ok: false, message: `Unknown broker "${brokerId}"` }
    await this.stopBroker(brokerId)
    log.info(`Removed broker ${entry.connection.settings.name}`)
    this.save()
    this.brokersChanged()
    return { ok: true }
  }

  async discover(timeoutMs?: number): Promise<DiscoveredRobot[]> {
    const found = await discoverBridges({ timeoutMs: typeof timeoutMs === 'number' ? timeoutMs : undefined })
    log.info(`LAN scan: ${found.length} bridge(s) found`)
    return found.map((robot) => {
      const id = brokerIdFor(robot.brokerUrl, robot.topicPrefix)
      return this.brokers.has(id) ? { ...robot, registeredBrokerId: id } : robot
    })
  }

  private validate(config: BrokerConfig): BrokerSettings | { error: string } {
    if (!config || typeof config.url !== 'string') return { error: 'Missing broker URL.' }
    const normalized = normalizeBrokerUrl(config.url)
    if ('error' in normalized) return normalized
    const topicPrefix = (typeof config.topicPrefix === 'string' && config.topicPrefix.trim()) || DEFAULT_TOPIC_PREFIX
    if (!isValidPrefix(topicPrefix)) return { error: `Invalid topic prefix "${topicPrefix}".` }
    const text = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '')
    return {
      id: brokerIdFor(normalized.url, topicPrefix),
      url: normalized.url,
      topicPrefix,
      name: text(config.name, 120) || new URL(normalized.url).hostname,
      username: text(config.username, 256) || undefined,
      password: typeof config.password === 'string' && config.password ? config.password : undefined,
    }
  }

  private startBroker(settings: BrokerSettings) {
    const entry: BrokerEntry = { connection: null!, state: 'disconnected', robots: new Map(), early: new Map() }
    const robotKey = (robotId: string) => `mqtt:${settings.id}:${robotId}`
    entry.connection = new BrokerConnection(settings, {
      connection: (state, message) => {
        if (this.brokers.get(settings.id) !== entry) return
        const was = entry.state
        entry.state = state
        entry.message = message
        if (was === 'connected' && state !== 'connected') {
          log.warn(`Broker ${settings.name}: ${message ?? 'disconnected'}`)
          for (const robot of entry.robots.values()) robot.brokerLost(`Lost the broker connection (${settings.name}).`)
        } else if (state === 'connected' && was !== 'connected') {
          log.info(`Broker ${settings.name} connected`)
        }
        this.brokersChanged()
      },
      robotInfo: (robotId, info) => {
        if (this.brokers.get(settings.id) !== entry) return
        const existing = entry.robots.get(robotId)
        if (!info) {
          entry.early.delete(robotId)
          if (existing) {
            entry.robots.delete(robotId)
            void this.unregister(existing)
            this.brokersChanged()
          }
          return
        }
        if (existing) {
          existing.updateInfo(info)
          return
        }
        const host = new URL(settings.url).host
        const driver = new MqttRobotDriver(
          robotId,
          {
            id: robotKey(robotId),
            name: robotId,
            model: 'ROS 2 robot',
            transport: 'mqtt',
            address: `${host}/${robotId}`,
            jointNames: [],
            jointLimits: [],
            brokerId: settings.id,
          },
          entry.connection,
          this.models,
        )
        driver.updateInfo(info)
        const early = entry.early.get(robotId)
        entry.early.delete(robotId)
        if (early?.online !== undefined) driver.updatePresence(early.online)
        if (early?.state) driver.updateState(early.state)
        entry.robots.set(robotId, driver)
        this.register(driver)
        this.listChanged()
        this.brokersChanged()
        log.info(`${driver.descriptor.name} announced on ${settings.name}`)
      },
      robotStatus: (robotId, online) => {
        const robot = entry.robots.get(robotId)
        if (robot) robot.updatePresence(online)
        else entry.early.set(robotId, { ...entry.early.get(robotId), online })
      },
      robotState: (robotId, state) => {
        const robot = entry.robots.get(robotId)
        if (robot) robot.updateState(state)
        else entry.early.set(robotId, { ...entry.early.get(robotId), state })
      },
      telemetry: (robotId, payload) => entry.robots.get(robotId)?.handleTelemetry(payload),
      cloud: (robotId, payload) => entry.robots.get(robotId)?.handleCloud(payload),
      objects: (robotId, payload) => entry.robots.get(robotId)?.handleObjects(payload),
      image: (robotId, rosTopic, payload) => entry.robots.get(robotId)?.handleImage(rosTopic, payload),
      modelManifest: (robotId, payload) => void entry.robots.get(robotId)?.handleModelManifest(payload),
    })
    this.brokers.set(settings.id, entry)
    entry.connection.start()
    this.brokersChanged()
  }

  private async stopBroker(brokerId: string) {
    const entry = this.brokers.get(brokerId)
    if (!entry) return
    this.brokers.delete(brokerId)
    for (const robot of entry.robots.values()) await this.unregister(robot)
    await entry.connection.stop()
  }

  private save() {
    if (!this.storePath) return
    const brokers = [...this.brokers.values()].map(({ connection: { settings: s } }) => ({
      name: s.name,
      url: s.url,
      username: s.username,
      password: s.password,
      topicPrefix: s.topicPrefix,
    }))
    try {
      fs.mkdirSync(path.dirname(this.storePath), { recursive: true })
      // Holds broker passwords: owner-only.
      fs.writeFileSync(this.storePath, JSON.stringify({ version: 1, brokers }, null, 2) + '\n', { mode: 0o600 })
    } catch (err) {
      log.error(`Could not save ${this.storePath}: ${(err as Error).message}`)
    }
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
