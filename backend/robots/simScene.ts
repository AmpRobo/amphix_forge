import type { CloudPayload } from './bridgeProtocol'

/**
 * A fake 3D sensor for the simulated robot: the corner of a room with a pillar and a table, and
 * a person walking around the robot so the view visibly updates. Pure (no timers, no I/O), so it
 * can be unit tested. Coordinates are metres in the robot's base frame: x forward, y left, z up.
 * No occlusion: every surface is sampled, as if seen by several sensors.
 */

/** The cloud holds points this close to the robot (m), like a cropped real sensor. */
export const SIM_CLOUD_RANGE_M = 5
/** Metres per coordinate unit: millimetres. */
export const SIM_CLOUD_SCALE = 0.001
/** Centre and radius of the walker's circle around the robot (m). */
export const WALK_RADIUS_M = 1.6
const WALK_SPEED_RAD_S = 0.35
/** Sensor noise, ± m. */
const NOISE_M = 0.008

type Sink = (x: number, y: number, z: number) => void

/** Points every `step` along [a, b], ends included. */
function steps(a: number, b: number, step: number): number[] {
  const n = Math.max(1, Math.round((b - a) / step))
  return Array.from({ length: n + 1 }, (_, i) => a + ((b - a) * i) / n)
}

function floor(add: Sink, radius: number) {
  for (const x of steps(-radius, radius, 0.15)) for (const y of steps(-radius, radius, 0.15)) add(x, y, 0)
}

/** Vertical rectangle from (x0, y0) to (x1, y1), `height` tall. */
function wall(add: Sink, x0: number, y0: number, x1: number, y1: number, height: number) {
  const length = Math.hypot(x1 - x0, y1 - y0)
  for (const s of steps(0, length, 0.08)) {
    const x = x0 + ((x1 - x0) * s) / length
    const y = y0 + ((y1 - y0) * s) / length
    for (const z of steps(0, height, 0.08)) add(x, y, z)
  }
}

/** Upright cylinder surface around (cx, cy) from z0 to z1. */
function cylinder(add: Sink, cx: number, cy: number, r: number, z0: number, z1: number, step = 0.06) {
  const around = Math.max(8, Math.round((2 * Math.PI * r) / step))
  for (let i = 0; i < around; i++) {
    const a = (2 * Math.PI * i) / around
    for (const z of steps(z0, z1, step)) add(cx + r * Math.cos(a), cy + r * Math.sin(a), z)
  }
}

function sphere(add: Sink, cx: number, cy: number, cz: number, r: number, step = 0.05) {
  for (const z of steps(-r, r, step)) {
    const ring = Math.sqrt(Math.max(0, r * r - z * z))
    const around = Math.max(6, Math.round((2 * Math.PI * ring) / step))
    for (let i = 0; i < around; i++) {
      const a = (2 * Math.PI * i) / around
      add(cx + ring * Math.cos(a), cy + ring * Math.sin(a), cz + z)
    }
  }
}

/** Axis-aligned box: top and four sides. */
function box(add: Sink, cx: number, cy: number, sx: number, sy: number, height: number) {
  const [x0, x1, y0, y1] = [cx - sx / 2, cx + sx / 2, cy - sy / 2, cy + sy / 2]
  for (const x of steps(x0, x1, 0.06)) for (const y of steps(y0, y1, 0.06)) add(x, y, height)
  wall(add, x0, y0, x1, y0, height)
  wall(add, x1, y0, x1, y1, height)
  wall(add, x1, y1, x0, y1, height)
  wall(add, x0, y1, x0, y0, height)
}

let room: Float32Array | undefined

/** The static surroundings, sampled once. */
function staticRoom(): Float32Array {
  if (room) return room
  const pts: number[] = []
  const add: Sink = (x, y, z) => pts.push(x, y, z)
  floor(add, SIM_CLOUD_RANGE_M)
  wall(add, 3.2, -2.8, 3.2, 5, 2.4) // in front
  wall(add, -5, -2.8, 3.2, -2.8, 2.4) // to the right
  cylinder(add, -2, 2.2, 0.25, 0, 2.4, 0.07) // pillar
  box(add, TABLE.x, TABLE.y, TABLE.size[0], TABLE.size[1], TABLE.size[2])
  room = Float32Array.from(pts)
  return room
}

/** Walker body: radius and height (m), head included. */
const WALKER_RADIUS_M = 0.18
const WALKER_HEIGHT_M = 1.72
/** The table: centre (x, y) and size (m). */
const TABLE = { x: 2, y: 1.9, size: [1.2, 0.6, 0.75] as [number, number, number] }

/** Where the walker is at `seconds` (x, y). */
export function walkerPosition(seconds: number): [number, number] {
  const a = seconds * WALK_SPEED_RAD_S
  return [WALK_RADIUS_M * Math.cos(a), WALK_RADIUS_M * Math.sin(a)]
}

/** Deterministic noise source (mulberry32). */
function random(seed: number) {
  let s = seed >>> 0
  return () => {
    s = (s + 0x6d2b79f5) >>> 0
    let t = s
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/** One frame of the fake sensor at `timeMs` (ms since epoch), cropped to `SIM_CLOUD_RANGE_M`. */
export function simulatedCloud(timeMs: number): CloudPayload {
  const pts = Array.from(staticRoom())
  const add: Sink = (x, y, z) => pts.push(x, y, z)
  const [wx, wy] = walkerPosition(timeMs / 1000)
  cylinder(add, wx, wy, WALKER_RADIUS_M, 0, 1.45) // body
  sphere(add, wx, wy, 1.6, 0.12) // head

  const rand = random(Math.floor(timeMs))
  const xyz = new Int16Array(pts.length)
  const r2 = SIM_CLOUD_RANGE_M * SIM_CLOUD_RANGE_M
  let n = 0
  for (let i = 0; i < pts.length; i += 3) {
    const x = pts[i] + (rand() * 2 - 1) * NOISE_M
    const y = pts[i + 1] + (rand() * 2 - 1) * NOISE_M
    const z = pts[i + 2] + (rand() * 2 - 1) * NOISE_M
    if (x * x + y * y + z * z > r2) continue
    xyz[n++] = Math.round(x / SIM_CLOUD_SCALE)
    xyz[n++] = Math.round(y / SIM_CLOUD_SCALE)
    xyz[n++] = Math.round(z / SIM_CLOUD_SCALE)
  }
  return { t: timeMs, scale: SIM_CLOUD_SCALE, range: SIM_CLOUD_RANGE_M, xyz: xyz.slice(0, n) }
}

/**
 * What a detector on the simulated robot recognises at `timeMs`: the walker (tracked, moving)
 * and the table, as the bridge's `objects` payload (see `parseObjects`), nearest first.
 */
export function simulatedObjects(timeMs: number) {
  const seconds = timeMs / 1000
  const [wx, wy] = walkerPosition(seconds)
  const heading = seconds * WALK_SPEED_RAD_S + Math.PI / 2 // along the circle, counter-clockwise
  const objects = [
    {
      id: 'sim-walker-1',
      label: 'pedestrian',
      confidence: 0.86 + 0.08 * Math.sin(seconds * 1.3),
      x: wx,
      y: wy,
      z: WALKER_HEIGHT_M / 2,
      yaw: Math.atan2(Math.sin(heading), Math.cos(heading)),
      size: [2 * WALKER_RADIUS_M, 2 * WALKER_RADIUS_M, WALKER_HEIGHT_M],
      shape: 'cylinder',
      speed: WALK_RADIUS_M * WALK_SPEED_RAD_S,
    },
    {
      id: 'sim-table-1',
      label: 'table',
      confidence: 0.91 + 0.03 * Math.sin(seconds * 0.7),
      x: TABLE.x,
      y: TABLE.y,
      z: TABLE.size[2] / 2,
      yaw: 0,
      size: TABLE.size,
      shape: 'box',
      speed: 0,
    },
  ]
  objects.sort((a, b) => Math.hypot(a.x, a.y, a.z) - Math.hypot(b.x, b.y, b.z))
  return { t: timeMs, frame: 'base_link', objects }
}
