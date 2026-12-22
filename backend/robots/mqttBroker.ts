import { randomUUID } from 'node:crypto'
import mqtt, { type IClientOptions, type MqttClient } from 'mqtt'
import type { CommandResult, ConnectionState, RobotCommand, RobotLastState } from '../../shared/ipc'
import {
  WATCH_PERIOD_MS,
  commandPayload,
  fleetSubscriptions,
  newClientId,
  parseJsonObject,
  parseRobotTopic,
  parseState,
  parseStatus,
  robotTopics,
} from './bridgeProtocol'

const REQUEST_TIMEOUT_MS = 3000
const CONNECT_TIMEOUT_MS = 8000
const RECONNECT_PERIOD_MS = 3000

export interface BrokerSettings {
  id: string
  name: string
  url: string
  username?: string
  password?: string
  topicPrefix: string
}

/** What a broker connection reports to the robot manager. */
export interface BrokerListener {
  connection(state: ConnectionState, message?: string): void
  /** Retained `info`; `undefined` when it was cleared (robot withdrawn from the broker). */
  robotInfo(robotId: string, info: Record<string, unknown> | undefined): void
  robotStatus(robotId: string, online: boolean): void
  robotState(robotId: string, state: RobotLastState): void
  telemetry(robotId: string, payload: Record<string, unknown>): void
  /** Binary `cloud` payload of a watched robot (see `decodeCloud`). */
  cloud(robotId: string, payload: Buffer): void
  /** `objects` payload of a watched robot (see `parseObjects`). */
  objects(robotId: string, payload: Record<string, unknown>): void
}

interface Pending {
  resolve(result: CommandResult): void
  timer: NodeJS.Timeout
}

/**
 * One MQTT connection, shared by every robot on that broker. Keeps the fleet-wide
 * subscriptions (info / status / state / own results), streams telemetry for watched
 * robots and carries command requests. mqtt.js reconnects and re-subscribes by itself.
 */
export class BrokerConnection {
  readonly clientId = newClientId()
  private client: MqttClient | null = null
  private watched = new Set<string>()
  private watchTimer: NodeJS.Timeout | null = null
  private pending = new Map<string, Pending>()
  private state: ConnectionState = 'disconnected'
  private lastError: string | undefined

  constructor(
    readonly settings: BrokerSettings,
    private readonly listener: BrokerListener,
    private readonly connectFn: typeof mqtt.connect = mqtt.connect,
  ) {}

  get connected() {
    return this.state === 'connected'
  }

  start() {
    if (this.client) return
    const { url, username, password } = this.settings
    const options: IClientOptions = {
      clientId: this.clientId,
      username: username || undefined,
      password: password || undefined,
      clean: true,
      keepalive: 15,
      connectTimeout: CONNECT_TIMEOUT_MS,
      reconnectPeriod: RECONNECT_PERIOD_MS,
      resubscribe: true,
      protocolVersion: 4,
    }
    this.setState('connecting')
    const client = this.connectFn(url, options)
    this.client = client

    client.on('connect', () => {
      // Clean session: subscribe again on every (re)connect. Retained info/status/state follow.
      const topics = [...fleetSubscriptions(this.settings.topicPrefix, this.clientId)]
      for (const robotId of this.watched) topics.push(...this.streamTopics(robotId))
      client.subscribe(topics, { qos: 1 }, (err) => {
        if (err) this.setState('error', `Subscribe failed: ${err.message}`)
      })
      this.setState('connected')
      this.sendWatch()
    })
    client.on('reconnect', () => this.setState('connecting', this.lastError))
    client.on('close', () => {
      if (this.state === 'connected') this.setState('connecting', 'Connection to the broker lost; retrying')
    })
    client.on('error', (err) => {
      this.lastError = describeMqttError(err, this.settings.url)
      this.setState('error', this.lastError)
    })
    client.on('message', (topic, payload, packet) => this.handle(topic, payload, packet.retain))
  }

  async stop() {
    this.watched.clear()
    this.updateWatchTimer()
    for (const [id, p] of this.pending) {
      clearTimeout(p.timer)
      p.resolve({ ok: false, message: 'Broker removed' })
      this.pending.delete(id)
    }
    const client = this.client
    this.client = null
    if (client) await client.endAsync(true).catch(() => {})
    this.setState('disconnected')
  }

  /** Stream `robotId`'s telemetry until `unwatch`. */
  watch(robotId: string) {
    if (this.watched.has(robotId)) return
    this.watched.add(robotId)
    this.client?.subscribe(this.streamTopics(robotId), { qos: 0 })
    this.sendWatch(robotId)
    this.updateWatchTimer()
  }

  unwatch(robotId: string) {
    if (!this.watched.delete(robotId)) return
    this.client?.unsubscribe(this.streamTopics(robotId))
    this.updateWatchTimer()
  }

  /** Publish a command and wait for the bridge's result. */
  request(robotId: string, command: RobotCommand): Promise<CommandResult> {
    const client = this.client
    if (!client || !this.connected) return Promise.resolve({ ok: false, message: `Broker ${this.settings.name} is not connected.` })
    const topics = robotTopics(this.settings.topicPrefix, robotId)
    const id = randomUUID()
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        resolve({ ok: false, message: `No reply from the robot within ${REQUEST_TIMEOUT_MS / 1000} s` })
      }, REQUEST_TIMEOUT_MS)
      this.pending.set(id, { resolve, timer })
      // Never retained: a retained command would run again whenever the bridge reconnects.
      client.publish(topics.command, commandPayload(id, topics.result(this.clientId), command.type), { qos: 1, retain: false })
    })
  }

  // ------------------------------------------------------------ internals

  /** What a watched robot streams. */
  private streamTopics(robotId: string) {
    const t = robotTopics(this.settings.topicPrefix, robotId)
    return [t.telemetry, t.cloud, t.objects]
  }

  private handle(topic: string, payload: Buffer, retained: boolean) {
    const parsed = parseRobotTopic(this.settings.topicPrefix, topic)
    if (!parsed) return
    const { robotId, kind } = parsed
    if (kind === 'cloud') {
      // Binary, not JSON.
      if (!retained && this.watched.has(robotId)) this.listener.cloud(robotId, payload)
      return
    }
    if (kind === 'info' && payload.length === 0) {
      this.listener.robotInfo(robotId, undefined)
      return
    }
    const message = parseJsonObject(payload)
    if (!message) return
    switch (kind) {
      case 'info':
        this.listener.robotInfo(robotId, message)
        break
      case 'status':
        this.listener.robotStatus(robotId, parseStatus(message))
        break
      case 'state': {
        const state = parseState(message)
        if (state) this.listener.robotState(robotId, state)
        break
      }
      case 'telemetry':
        if (!retained && this.watched.has(robotId)) this.listener.telemetry(robotId, message)
        break
      case 'objects':
        if (!retained && this.watched.has(robotId)) this.listener.objects(robotId, message)
        break
      case 'result': {
        const id = typeof message.id === 'string' ? message.id : ''
        const pending = this.pending.get(id)
        if (!pending) return
        this.pending.delete(id)
        clearTimeout(pending.timer)
        pending.resolve(
          message.ok === true
            ? { ok: true }
            : { ok: false, message: typeof message.message === 'string' ? message.message : 'Command rejected' },
        )
        break
      }
    }
  }

  private sendWatch(only?: string) {
    const client = this.client
    if (!client || !this.connected) return
    const payload = JSON.stringify({ client: this.clientId })
    for (const robotId of only ? [only] : this.watched) {
      client.publish(robotTopics(this.settings.topicPrefix, robotId).watch, payload, { qos: 0, retain: false })
    }
  }

  private updateWatchTimer() {
    if (this.watched.size > 0 && !this.watchTimer) {
      this.watchTimer = setInterval(() => this.sendWatch(), WATCH_PERIOD_MS)
    } else if (this.watched.size === 0 && this.watchTimer) {
      clearInterval(this.watchTimer)
      this.watchTimer = null
    }
  }

  private setState(state: ConnectionState, message?: string) {
    if (state === 'connected') this.lastError = undefined
    this.state = state
    this.listener.connection(state, message)
  }
}

/** A broker connection error in words, naming the address that failed. */
export function describeMqttError(err: Error, url: string): string {
  let where = url
  try {
    where = new URL(url).host
  } catch {
    // keep the raw URL
  }
  // Socket errors carry a string code, CONNACK refusals a numeric reason code.
  const code: unknown = (err as { code?: unknown }).code
  switch (code) {
    case 'ECONNREFUSED':
      return (
        `${where} refused the connection: is the broker running and listening on this address? ` +
        '(mosquitto 2 only listens on localhost until a listener is configured, see the bridge README.)'
      )
    case 'ENOTFOUND':
    case 'EAI_AGAIN':
      return `Broker host "${where}" not found.`
    case 'ETIMEDOUT':
    case 'EHOSTUNREACH':
    case 'ENETUNREACH':
      return `${where} is unreachable from this computer (wrong address, firewall, or another network).`
    case 'ECONNRESET':
      return `${where} closed the connection: is this an MQTT port (mqtts:// needs TLS, mqtt:// does not)?`
    case 4:
    case 5:
    case 134:
    case 135:
      return `${where} refused the user name or password.`
    default:
      return `${where}: ${err.message}`
  }
}
