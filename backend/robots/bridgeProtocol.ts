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
 *   cloud       QoS 0             binary point cloud around the robot (see `encodeCloud`), like telemetry
 *                                 only while watched; optional: robots without a 3D sensor never send it
 *   objects     QoS 0             {"t", "frame", "objects": [{"id"?, "label", "confidence", "x", "y", "z",
 *                                 "yaw", "size": [l, w, h], "shape", "speed"?}]}: recognised objects in the
 *                                 robot's base frame, nearest first; only while watched, optional
 *   image/<ROS topic>
 *               QoS 1             binary frames of a ROS image topic (see `encodeImage`), e.g.
 *                                 image/camera/color/image_raw; only while a `watch` names it
 *   model/manifest
 *               retained, QoS 1   the robot's 3D model: {"v", "rev", "frame", "urdf": <sha256>,
 *                                 "files": [{"uri", "sha256"}], "blobs": [{"sha256", "size", "gzip", "parts"}],
 *                                 "missing": [uri]}; optional, published after its blobs
 *   model/blob/<sha256>/<part>
 *               retained, QoS 1   URDF, meshes, materials and textures: gzip, cut into `parts` messages,
 *                                 named by the SHA-256 of the uncompressed bytes
 *   watch       QoS 0             {"client", "images": [ROS topic]}: a viewer heartbeat, every
 *                                 WATCH_PERIOD_MS and at once when `images` changes
 *   command     QoS 1             {"id", "reply_to", "command": {"type"}}; never retained
 *   result/<c>  QoS 1             {"id", "ok", "message"?}: reply for client <c>; to the command
 *                                 `list_images` also "topics": [{"topic", "type": "raw" | "compressed"}]
 */
import { randomBytes } from 'node:crypto'
import type {
  DetectedObject,
  DiscoveredRobot,
  ImageFrame,
  ImageTopic,
  ObjectsFrame,
  PointCloudFrame,
  RobotDescriptor,
  RobotLastState,
  RobotMode,
  TelemetryFrame,
} from '../../shared/ipc'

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

export type RobotTopicKind = 'info' | 'status' | 'state' | 'telemetry' | 'cloud' | 'objects' | 'image' | 'model' | 'result'

export function robotTopics(prefix: string, robotId: string) {
  const base = `${prefix}/robots/${robotId}`
  return {
    info: `${base}/info`,
    status: `${base}/status`,
    state: `${base}/state`,
    telemetry: `${base}/telemetry`,
    cloud: `${base}/cloud`,
    objects: `${base}/objects`,
    /** `rosTopic` starts with a slash */
    image: (rosTopic: string) => `${base}/image${rosTopic}`,
    modelManifest: `${base}/model/manifest`,
    modelBlob: (sha256: string) => `${base}/model/blob/${sha256}`,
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

/** Split `<prefix>/robots/<id>/<kind>[/...]`; `undefined` for anything else. `rest`: the levels after `model` or `image`. */
export function parseRobotTopic(prefix: string, topic: string): { robotId: string; kind: RobotTopicKind; rest?: string[] } | undefined {
  const head = `${prefix}/robots/`
  if (!topic.startsWith(head)) return undefined
  const [robotId, kind, ...rest] = topic.slice(head.length).split('/')
  if (!robotId || !isTopicLevel(robotId)) return undefined
  if (kind === 'model' || kind === 'image') return { robotId, kind, rest }
  const kinds: readonly string[] = ['info', 'status', 'state', 'telemetry', 'cloud', 'objects', 'result']
  if (kinds.includes(kind)) {
    return { robotId, kind: kind as RobotTopicKind }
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

// ------------------------------------------------------------------ point clouds

/*
 * `cloud` payload, all little-endian:
 *
 *   offset  size       field
 *        0  4          magic "AXPC"
 *        4  1          version (CLOUD_VERSION)
 *        5  3          reserved, 0
 *        8  8          float64  t: capture time, ms since epoch (robot clock)
 *       16  4          float32  scale: metres per coordinate unit, e.g. 0.001 (mm)
 *       20  4          float32  range: the robot kept the points within this many metres of itself
 *       24  4          uint32   count: number of points
 *       28  6 * count  int16 x, y, z per point, in the robot's base frame (REP 103: x forward, y left, z up)
 *
 * The robot crops to `range`, voxel-downsamples (a few cm) and rate-limits (5-10 Hz) before
 * publishing, so a frame stays around 100 KB.
 */
export const CLOUD_VERSION = 1
export const CLOUD_HEADER_BYTES = 28
/** Larger frames are dropped: 500k points is 3 MB, far more than a cropped, downsampled cloud. */
export const MAX_CLOUD_POINTS = 500_000
const CLOUD_MAGIC = [0x41, 0x58, 0x50, 0x43] // "AXPC"

export interface CloudPayload {
  /** ms since epoch */
  t: number
  /** metres per unit */
  scale: number
  /** metres */
  range: number
  /** x, y, z per point, in `scale` units */
  xyz: Int16Array
}

/** Build a `cloud` payload (the bridge's job; used by tests and the simulator). */
export function encodeCloud({ t, scale, range, xyz }: CloudPayload): Uint8Array {
  if (xyz.length % 3 !== 0) throw new Error('xyz must hold whole points (x, y, z)')
  const out = new Uint8Array(CLOUD_HEADER_BYTES + xyz.length * 2)
  const view = new DataView(out.buffer)
  out.set(CLOUD_MAGIC, 0)
  view.setUint8(4, CLOUD_VERSION)
  view.setFloat64(8, t, true)
  view.setFloat32(16, scale, true)
  view.setFloat32(20, range, true)
  view.setUint32(24, xyz.length / 3, true)
  for (let i = 0; i < xyz.length; i++) view.setInt16(CLOUD_HEADER_BYTES + i * 2, xyz[i], true)
  return out
}

/** A `cloud` payload as a frame for the UI; `undefined` when malformed. */
export function decodeCloud(robotId: string, payload: Uint8Array): PointCloudFrame | undefined {
  if (payload.byteLength < CLOUD_HEADER_BYTES || CLOUD_MAGIC.some((b, i) => payload[i] !== b)) return undefined
  const view = new DataView(payload.buffer, payload.byteOffset, payload.byteLength)
  if (view.getUint8(4) !== CLOUD_VERSION) return undefined
  const t = view.getFloat64(8, true)
  const scale = view.getFloat32(16, true)
  const range = view.getFloat32(20, true)
  const count = view.getUint32(24, true)
  if (!(scale > 0 && Number.isFinite(scale)) || !(range > 0 && Number.isFinite(range))) return undefined
  if (count > MAX_CLOUD_POINTS || payload.byteLength !== CLOUD_HEADER_BYTES + count * 6) return undefined
  // A plain Uint8Array of its own (not `Buffer.slice`, which shares memory): MQTT payloads can sit
  // in a pooled buffer, and IPC would copy that whole buffer to the UI.
  const points = new Uint8Array(count * 6)
  points.set(payload.subarray(CLOUD_HEADER_BYTES))
  return { robotId, timestamp: Number.isFinite(t) ? t : Date.now(), count, points, scale, range }
}

// ------------------------------------------------------------------ objects

/** More objects than this in one frame are dropped (nearest kept). */
export const MAX_OBJECTS = 500
const SHAPES: readonly DetectedObject['shape'][] = ['box', 'cylinder', 'polygon']

/** One `objects` entry; `undefined` when it lacks a position. */
function parseObject(m: unknown): DetectedObject | undefined {
  if (!m || typeof m !== 'object') return undefined
  const o = m as Record<string, unknown>
  const x = num(o.x)
  const y = num(o.y)
  const z = num(o.z)
  if (x === undefined || y === undefined || z === undefined) return undefined
  const size = Array.isArray(o.size) ? o.size.map((v) => Math.max(0, num(v) ?? 0)) : []
  const speed = num(o.speed)
  return {
    ...(typeof o.id === 'string' && o.id ? { id: o.id.slice(0, 64) } : {}),
    label: str(o.label).slice(0, 64) || 'unknown',
    confidence: Math.min(1, Math.max(0, num(o.confidence) ?? 0)),
    x,
    y,
    z,
    yaw: num(o.yaw) ?? 0,
    size: [size[0] ?? 0, size[1] ?? 0, size[2] ?? 0],
    shape: SHAPES.includes(o.shape as DetectedObject['shape']) ? (o.shape as DetectedObject['shape']) : 'box',
    ...(speed !== undefined ? { speed: Math.abs(speed) } : {}),
  }
}

/** An `objects` payload as a frame; `undefined` when it is not one. Malformed entries are skipped. */
export function parseObjects(robotId: string, m: Record<string, unknown>): ObjectsFrame | undefined {
  if (!Array.isArray(m.objects)) return undefined
  const objects = m.objects.slice(0, MAX_OBJECTS).map(parseObject).filter((o): o is DetectedObject => !!o)
  return { robotId, timestamp: num(m.t) ?? Date.now(), frame: str(m.frame) || 'base_link', objects }
}

// ------------------------------------------------------------------ images

/*
 * `image/<ROS topic>` payload, all little-endian:
 *
 *   offset  size  field
 *        0  4     magic "AXIM"
 *        4  1     version (IMAGE_VERSION)
 *        5  1     format: 0 = error, 1 = JPEG, 2 = PNG
 *        6  2     uint16   n: length of the encoding name
 *        8  8     float64  t: when the bridge received the image, ms since epoch (robot clock)
 *       16  4     uint32   width of the ROS image, 0 = see the picture
 *       20  4     uint32   height, likewise
 *       24  n     encoding of the ROS image, e.g. "rgb8", "16UC1"
 *   24 + n  ...   the picture as a file; for an error a text (UTF-8)
 */
export const IMAGE_VERSION = 1
export const IMAGE_HEADER_BYTES = 24
const IMAGE_MAGIC = [0x41, 0x58, 0x49, 0x4d] // "AXIM"
const IMAGE_FORMATS = ['error', 'image/jpeg', 'image/png'] as const

export interface ImagePayload {
  /** ms since epoch */
  t: number
  format: (typeof IMAGE_FORMATS)[number]
  width: number
  height: number
  encoding: string
  data: Uint8Array
}

/** A ROS topic name that can be part of an MQTT topic: `/a/b_c`, no wildcards. */
export function isRosTopic(name: unknown): name is string {
  return typeof name === 'string' && name.length <= 256 && /^(\/[A-Za-z0-9_]+)+$/.test(name)
}

/** Build an `image` payload (the bridge's job; used by tests and the simulator). */
export function encodeImage({ t, format, width, height, encoding, data }: ImagePayload): Uint8Array {
  const name = new TextEncoder().encode(encoding)
  const out = new Uint8Array(IMAGE_HEADER_BYTES + name.length + data.length)
  const view = new DataView(out.buffer)
  out.set(IMAGE_MAGIC, 0)
  view.setUint8(4, IMAGE_VERSION)
  view.setUint8(5, IMAGE_FORMATS.indexOf(format))
  view.setUint16(6, name.length, true)
  view.setFloat64(8, t, true)
  view.setUint32(16, width, true)
  view.setUint32(20, height, true)
  out.set(name, IMAGE_HEADER_BYTES)
  out.set(data, IMAGE_HEADER_BYTES + name.length)
  return out
}

/** An `image` payload as a frame for the UI; `undefined` when malformed. */
export function decodeImage(robotId: string, topic: string, payload: Uint8Array): ImageFrame | undefined {
  if (payload.byteLength < IMAGE_HEADER_BYTES || IMAGE_MAGIC.some((b, i) => payload[i] !== b)) return undefined
  const view = new DataView(payload.buffer, payload.byteOffset, payload.byteLength)
  const format = IMAGE_FORMATS[view.getUint8(5)]
  const dataAt = IMAGE_HEADER_BYTES + view.getUint16(6, true)
  if (view.getUint8(4) !== IMAGE_VERSION || !format || payload.byteLength < dataAt) return undefined
  const t = view.getFloat64(8, true)
  const text = (from: number, to?: number) => new TextDecoder().decode(payload.subarray(from, to))
  const frame = {
    robotId,
    topic,
    timestamp: Number.isFinite(t) ? t : Date.now(),
    width: view.getUint32(16, true),
    height: view.getUint32(20, true),
    encoding: text(IMAGE_HEADER_BYTES, dataAt),
  }
  if (format === 'error') return { ...frame, mime: 'image/jpeg', data: new Uint8Array(), error: text(dataAt) || 'unknown error' }
  // A copy of its own, like for clouds.
  return { ...frame, mime: format, data: Uint8Array.from(payload.subarray(dataAt)) }
}

/** The `topics` of a `list_images` result; malformed entries are skipped. */
export function parseImageTopics(m: Record<string, unknown>): ImageTopic[] {
  if (!Array.isArray(m.topics)) return []
  return m.topics.flatMap((entry: Record<string, unknown> | null): ImageTopic[] =>
    isRosTopic(entry?.topic) ? [{ topic: entry.topic, type: entry.type === 'compressed' ? 'compressed' : 'raw' }] : [],
  )
}

// ------------------------------------------------------------------ 3D model

/** Models past these are refused; the bridge leaves out files beyond the same total. */
export const MAX_MODEL_BYTES = 256 * 1024 * 1024
const MAX_MODEL_FILES = 2000

/** One distinct file content of a model, see `model/blob`. */
export interface ModelBlob {
  /** of the uncompressed bytes */
  sha256: string
  /** uncompressed */
  size: number
  /** compressed, all parts together */
  gzip: number
  parts: number
}

export interface ModelManifest {
  rev: string
  /** the frame the robot's clouds and objects are in; a link of the URDF */
  frame: string
  /** sha256 */
  urdf: string
  files: { uri: string; sha256: string }[]
  blobs: ModelBlob[]
  /** what the URDF uses but the robot could not send */
  missing: string[]
}

/** A `model/manifest` payload; `undefined` when malformed, incomplete or too large. */
export function parseModelManifest(m: Record<string, unknown>): ModelManifest | undefined {
  if (m.v !== 1 || !str(m.rev) || !Array.isArray(m.files) || !Array.isArray(m.blobs)) return undefined
  if (m.files.length > MAX_MODEL_FILES || m.blobs.length > MAX_MODEL_FILES + 1) return undefined
  const count = (v: unknown, max: number) => (Number.isInteger(v) && (v as number) >= 0 && (v as number) <= max ? (v as number) : undefined)
  const blobs = new Map<string, ModelBlob>()
  let total = 0
  for (const entry of m.blobs as Record<string, unknown>[]) {
    const sha256 = str(entry?.sha256)
    const size = count(entry?.size, MAX_MODEL_BYTES)
    // Incompressible data grows a little.
    const gzip = count(entry?.gzip, MAX_MODEL_BYTES + 1024 * 1024)
    const parts = count(entry?.parts, 100_000)
    // The hash becomes a file name and a topic level.
    if (!/^[0-9a-f]{64}$/.test(sha256) || size === undefined || !gzip || !parts || parts > gzip) return undefined
    total += size
    blobs.set(sha256, { sha256, size, gzip, parts })
  }
  if (total > MAX_MODEL_BYTES) return undefined
  const files: ModelManifest['files'] = []
  for (const entry of m.files as Record<string, unknown>[]) {
    const uri = str(entry?.uri)
    const sha256 = str(entry?.sha256)
    if (!uri || !blobs.has(sha256)) return undefined
    files.push({ uri, sha256 })
  }
  const urdf = str(m.urdf)
  if (!blobs.has(urdf)) return undefined
  const missing = Array.isArray(m.missing) ? m.missing.filter((u): u is string => typeof u === 'string') : []
  return { rev: str(m.rev).slice(0, 64), frame: str(m.frame) || 'base_link', urdf, files, blobs: [...blobs.values()], missing }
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
