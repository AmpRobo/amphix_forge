/**
 * MQTT layout of the `amphix_forge_bridge` ROS 2 node (asr_sdm_tools/amphix_forge_bridge), as
 * pure functions so they can be unit tested. The robot side documents the same layout in
 * `include/amphix_forge_bridge/protocol.hpp`; keep both in sync.
 *
 * Every robot owns `<prefix>/robots/<robot_id>/`:
 *
 *   info        retained, QoS 1   descriptor: name, model, joints, limits, rate, host details
 *   status      retained, QoS 1   {"online": bool, "t"}; the bridge's last will sets online=false
 *   state       retained, QoS 1   {"mode", "battery", "temperature", "t"}: last known, on change
 *   telemetry   QoS 0             {"t", "joints", "battery", "temperature", "cpu", "memory", "mode"} at rate_hz,
 *                                 only while some client sent `watch` in the last few seconds
 *   watch       QoS 0             {"client"}: a viewer heartbeat, every WATCH_PERIOD_MS
 *   command     QoS 1             {"id", "reply_to", "command": {"type"}}; never retained
 *   result/<c>  QoS 1             {"id", "ok", "message"?}: reply for client <c>
 */
import { randomBytes } from 'node:crypto'
import type { DiscoveredRobot, RobotDescriptor, RobotLastState, RobotMode, TelemetryFrame } from '../../shared/ipc'

export const PROTOCOL_VERSION = 2
export const DEFAULT_TOPIC_PREFIX = 'amphix/v1'
export const DISCOVERY_PORT = 47800
export const DEFAULT_MQTT_PORT = 1883
export const DEFAULT_MQTTS_PORT = 8883
/** How often a viewer repeats `watch`; the bridge streams for 3x this after the last one. */
export const WATCH_PERIOD_MS = 2000

const MODES: readonly RobotMode[] = ['idle', 'running', 'homing', 'estop']

export const DISCOVER_MESSAGE = JSON.stringify({ amphix: 'discover', v: PROTOCOL_VERSION }) + '\n'

const str = (v: unknown, fallback = '') => (typeof v === 'string' ? v : fallback)
const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : undefined)

/** A JSON object payload, or `undefined`. */
export function parseJsonObject(data: string | Buffer): Record<string, unknown> | undefined {
  try {
    const value: unknown = JSON.parse(data.toString())
    return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined
  } catch {
    return undefined
  }
}

// ------------------------------------------------------------------ topics

/** One topic level: what robot ids and client ids may contain. */
export function isTopicLevel(value: string): boolean {
  return /^[A-Za-z0-9._-]{1,64}$/.test(value)
}

export function isValidPrefix(prefix: string): boolean {
  return prefix.length > 0 && prefix.length <= 128 && prefix.split('/').every(isTopicLevel)
}

export type RobotTopicKind = 'info' | 'status' | 'state' | 'telemetry' | 'result'

export function robotTopics(prefix: string, robotId: string) {
  const base = `${prefix}/robots/${robotId}`
  return {
    info: `${base}/info`,
    status: `${base}/status`,
    state: `${base}/state`,
    telemetry: `${base}/telemetry`,
    watch: `${base}/watch`,
    command: `${base}/command`,
    result: (clientId: string) => `${base}/result/${clientId}`,
  }
}

/** Wildcard subscriptions a broker connection keeps for every robot. */
export function fleetSubscriptions(prefix: string, clientId: string): string[] {
  return [
    `${prefix}/robots/+/info`,
    `${prefix}/robots/+/status`,
    `${prefix}/robots/+/state`,
    `${prefix}/robots/+/result/${clientId}`,
  ]
}

/** Split `<prefix>/robots/<id>/<kind>[/...]`; `undefined` for anything else. */
export function parseRobotTopic(prefix: string, topic: string): { robotId: string; kind: RobotTopicKind } | undefined {
  const head = `${prefix}/robots/`
  if (!topic.startsWith(head)) return undefined
  const [robotId, kind] = topic.slice(head.length).split('/')
  if (!robotId || !isTopicLevel(robotId)) return undefined
  if (kind === 'info' || kind === 'status' || kind === 'state' || kind === 'telemetry' || kind === 'result') {
    return { robotId, kind }
  }
  return undefined
}

export function newClientId(): string {
  return `amphix-forge-${randomBytes(6).toString('hex')}`
}

// ------------------------------------------------------------------ payloads

/** `info` payload merged into `base` (absent fields keep their value). */
export function mergeDescriptor(base: RobotDescriptor, info: Record<string, unknown>): RobotDescriptor {
  const names = Array.isArray(info.joint_names) ? info.joint_names.filter((n): n is string => typeof n === 'string') : undefined
  const rawLimits = Array.isArray(info.joint_limits) ? info.joint_limits : []
  const limits = names?.map((_, i): [number, number] => {
    const pair = rawLimits[i]
    const min = Array.isArray(pair) ? num(pair[0]) : undefined
    const max = Array.isArray(pair) ? num(pair[1]) : undefined
    return min !== undefined && max !== undefined && max > min ? [min, max] : [-180, 180]
  })
  return {
    ...base,
    name: str(info.name) || base.name,
    model: str(info.model) || base.model,
    jointNames: names ?? base.jointNames,
    jointLimits: limits ?? base.jointLimits,
    telemetryHz: num(info.rate_hz) ?? base.telemetryHz,
    temperatureLabel: str(info.temperature_label) || base.temperatureLabel,
  }
}

export function parseStatus(payload: Record<string, unknown>): boolean {
  return payload.online === true
}

export function parseState(payload: Record<string, unknown>): RobotLastState | undefined {
  if (!MODES.includes(payload.mode as RobotMode)) return undefined
  return {
    mode: payload.mode as RobotMode,
    battery: num(payload.battery),
    temperature: num(payload.temperature),
    timestamp: num(payload.t) ?? Date.now(),
  }
}

/** A `telemetry` payload as a frame; `undefined` when malformed. */
export function telemetryToFrame(robotId: string, m: Record<string, unknown>): TelemetryFrame | undefined {
  if (!Array.isArray(m.joints)) return undefined
  const mode = MODES.includes(m.mode as RobotMode) ? (m.mode as RobotMode) : 'idle'
  return {
    robotId,
    timestamp: num(m.t) ?? Date.now(),
    joints: m.joints.map((v) => num(v) ?? null),
    battery: num(m.battery),
    temperature: num(m.temperature),
    cpu: num(m.cpu),
    memory: num(m.memory),
    mode,
  }
}

export function commandPayload(id: string, replyTo: string, type: string): string {
  return JSON.stringify({ id, reply_to: replyTo, command: { type } })
}

// ------------------------------------------------------------------ broker URLs

/**
 * Normalise a user-entered broker address to `scheme://host:port`.
 * Accepts `host`, `host:port`, `[v6]:port` and `mqtt` / `mqtts` / `tcp` / `ssl` / `ws` / `wss` URLs.
 */
export function normalizeBrokerUrl(input: string): { url: string } | { error: string } {
  let text = input.trim()
  if (!text) return { error: 'Enter the broker address, e.g. mqtt://192.168.1.42:1883.' }
  if (!/^[a-z]+:\/\//i.test(text)) text = `mqtt://${text}`
  let u: URL
  try {
    u = new URL(text)
  } catch {
    return { error: `Invalid broker address "${input}".` }
  }
  const scheme = u.protocol.replace(/:$/, '').toLowerCase()
  const mapped = scheme === 'tcp' ? 'mqtt' : scheme === 'ssl' || scheme === 'tls' ? 'mqtts' : scheme
  if (!['mqtt', 'mqtts', 'ws', 'wss'].includes(mapped)) return { error: `Unsupported scheme "${scheme}://".` }
  if (!u.hostname) return { error: `Invalid broker address "${input}".` }
  if (u.username || u.password) return { error: 'Put the user name and password in their own fields, not in the URL.' }
  const defaults: Record<string, number> = { mqtt: DEFAULT_MQTT_PORT, mqtts: DEFAULT_MQTTS_PORT, ws: 80, wss: 443 }
  const port = u.port ? Number(u.port) : defaults[mapped]
  const path = mapped === 'ws' || mapped === 'wss' ? (u.pathname === '/' ? '/mqtt' : u.pathname) : ''
  return { url: `${mapped}://${u.hostname.toLowerCase()}:${port}${path}` }
}

// ------------------------------------------------------------------ LAN discovery

/** Parse a discovery reply. `address` is where the datagram came from. */
export function parseAnnounce(data: string, address: string): DiscoveredRobot | undefined {
  const m = parseJsonObject(data.trim())
  if (!m || m.amphix !== 'announce') return undefined
  const id = str(m.id)
  if (!id || !isTopicLevel(id)) return undefined
  const prefix = str(m.topic_prefix, DEFAULT_TOPIC_PREFIX)
  if (!isValidPrefix(prefix)) return undefined
  // An empty broker_url means "the broker runs on this robot": reach it at the reply's address.
  const port = num(m.broker_port) ?? DEFAULT_MQTT_PORT
  const host = address.includes(':') ? `[${address}]` : address
  const normalized = normalizeBrokerUrl(str(m.broker_url) || `mqtt://${host}:${port}`)
  if ('error' in normalized) return undefined
  return {
    id,
    name: str(m.name, id),
    model: str(m.model),
    hostname: str(m.host),
    address,
    rosDistro: str(m.ros_distro),
    domainId: num(m.domain_id) ?? 0,
    brokerUrl: normalized.url,
    topicPrefix: prefix,
  }
}

export interface NetInterfaceInfo {
  address: string
  netmask: string
  family: string | number
  internal: boolean
}

function ipv4ToInt(ip: string): number | undefined {
  const parts = ip.split('.').map(Number)
  if (parts.length !== 4 || parts.some((p) => !Number.isInteger(p) || p < 0 || p > 255)) return undefined
  return ((parts[0] << 24) | (parts[1] << 16) | (parts[2] << 8) | parts[3]) >>> 0
}

function intToIpv4(n: number): string {
  return [n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255].join('.')
}

/** Directed broadcast address of every external IPv4 interface, plus 255.255.255.255. */
export function broadcastAddresses(interfaces: Record<string, NetInterfaceInfo[] | undefined>): string[] {
  const out = new Set<string>(['255.255.255.255'])
  for (const list of Object.values(interfaces)) {
    for (const info of list ?? []) {
      if (info.internal || (info.family !== 'IPv4' && info.family !== 4)) continue
      const ip = ipv4ToInt(info.address)
      const mask = ipv4ToInt(info.netmask)
      if (ip === undefined || mask === undefined || mask === 0xffffffff) continue
      out.add(intToIpv4((ip | ~mask) >>> 0))
    }
  }
  return [...out]
}

/** Same robot seen on several interfaces: keep one reply, preferring a non-loopback address. */
export function dedupeDiscovered(found: DiscoveredRobot[]): DiscoveredRobot[] {
  const byId = new Map<string, DiscoveredRobot>()
  for (const robot of found) {
    const key = `${robot.id}|${robot.topicPrefix}`
    const prev = byId.get(key)
    if (!prev || (prev.address.startsWith('127.') && !robot.address.startsWith('127.'))) byId.set(key, robot)
  }
  return [...byId.values()].sort((a, b) => a.name.localeCompare(b.name) || a.address.localeCompare(b.address))
}
