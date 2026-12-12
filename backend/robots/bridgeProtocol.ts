/**
 * Wire format of the `amphix_forge_bridge` ROS 2 node (asr_sdm_tools/amphix_forge_bridge),
 * as pure functions so they can be unit tested. The robot side documents the protocol in
 * `include/amphix_forge_bridge/protocol.hpp`; keep both in sync.
 */
import type { DiscoveredRobot, RobotDescriptor, RobotMode, TelemetryFrame } from '../../shared/ipc'

export const PROTOCOL_VERSION = 1
export const DISCOVERY_PORT = 47800
export const DEFAULT_BRIDGE_PORT = 47801
export const MAX_LINE_BYTES = 64 * 1024

const MODES: readonly RobotMode[] = ['idle', 'running', 'homing', 'estop']

export const DISCOVER_MESSAGE = JSON.stringify({ amphix: 'discover', v: PROTOCOL_VERSION }) + '\n'

/** Splits a TCP byte stream into lines; throws when a line exceeds `maxBytes`. */
export class LineSplitter {
  private buffer = ''

  constructor(private readonly maxBytes = MAX_LINE_BYTES) {}

  push(chunk: string): string[] {
    this.buffer += chunk
    const parts = this.buffer.split('\n')
    this.buffer = parts.pop() ?? ''
    if (this.buffer.length > this.maxBytes) {
      this.buffer = ''
      throw new Error('Line too long')
    }
    return parts.filter((line) => line.trim() !== '')
  }
}

/** A received line as a JSON object, or `undefined`. */
export function parseLine(line: string): Record<string, unknown> | undefined {
  try {
    const value: unknown = JSON.parse(line)
    return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined
  } catch {
    return undefined
  }
}

export function encodeLine(message: unknown): string {
  return JSON.stringify(message) + '\n'
}

const str = (v: unknown, fallback = '') => (typeof v === 'string' ? v : fallback)
const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : undefined)

/** Parse a discovery reply. `address` is where the datagram came from. */
export function parseAnnounce(data: string, address: string): DiscoveredRobot | undefined {
  const m = parseLine(data.trim())
  if (!m || m.amphix !== 'announce') return undefined
  const port = num(m.port)
  const id = str(m.id)
  if (!id || port === undefined || port < 1 || port > 65535) return undefined
  return {
    id,
    name: str(m.name, id),
    model: str(m.model),
    host: address,
    hostname: str(m.host),
    port,
    rosDistro: str(m.ros_distro),
    domainId: num(m.domain_id) ?? 0,
    auth: m.auth === true,
  }
}

/** Fields of the bridge's `robot` object (hello reply / `descriptor` message) merged into `base`. */
export function mergeDescriptor(base: RobotDescriptor, robot: unknown): RobotDescriptor {
  if (!robot || typeof robot !== 'object') return base
  const r = robot as Record<string, unknown>
  const names = Array.isArray(r.joint_names) ? r.joint_names.filter((n): n is string => typeof n === 'string') : undefined
  const rawLimits = Array.isArray(r.joint_limits) ? r.joint_limits : []
  const limits = names?.map((_, i): [number, number] => {
    const pair = rawLimits[i]
    const min = Array.isArray(pair) ? num(pair[0]) : undefined
    const max = Array.isArray(pair) ? num(pair[1]) : undefined
    return min !== undefined && max !== undefined && max > min ? [min, max] : [-180, 180]
  })
  return {
    ...base,
    name: str(r.name) || base.name,
    model: str(r.model) || base.model,
    jointNames: names ?? base.jointNames,
    jointLimits: limits ?? base.jointLimits,
    telemetryHz: num(r.rate_hz) ?? base.telemetryHz,
    temperatureLabel: str(r.temperature_label) || base.temperatureLabel,
  }
}

/** A `telemetry` message as a frame; `undefined` when malformed. */
export function telemetryToFrame(robotId: string, m: Record<string, unknown>): TelemetryFrame | undefined {
  if (!Array.isArray(m.joints)) return undefined
  const mode = MODES.includes(m.mode as RobotMode) ? (m.mode as RobotMode) : 'idle'
  return {
    robotId,
    timestamp: num(m.t) ?? Date.now(),
    joints: m.joints.map((v) => num(v) ?? null),
    battery: num(m.battery),
    temperature: num(m.temperature),
    mode,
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
    const key = `${robot.id}:${robot.port}`
    const prev = byId.get(key)
    if (!prev || (prev.host.startsWith('127.') && !robot.host.startsWith('127.'))) byId.set(key, robot)
  }
  return [...byId.values()].sort((a, b) => a.name.localeCompare(b.name) || a.host.localeCompare(b.host))
}

/** Registry id of a bridge robot: stable for an address, so re-adding it updates the entry. */
export function bridgeRobotId(host: string, port: number) {
  return `ros2:${host.toLowerCase()}:${port}`
}

/** Check a user-entered host / port; returns an error message or `undefined`. */
export function validateTarget(host: string, port: number): string | undefined {
  if (!host) return 'Enter the robot\'s IP address or host name.'
  if (host.length > 253 || !/^[A-Za-z0-9.\-:_]+$/.test(host)) return `Invalid host "${host}".`
  if (!Number.isInteger(port) || port < 1 || port > 65535) return `Invalid port "${port}".`
  return undefined
}
