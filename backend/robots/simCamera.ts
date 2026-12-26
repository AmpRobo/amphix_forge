import zlib from 'node:zlib'
import type { ImagePayload } from './bridgeProtocol'

/**
 * Fake cameras for the simulated robot: moving test patterns under the topic names a real camera
 * driver would use, to try the camera view without ROS. Pure (no timers, no I/O).
 */

const COLOR_TOPIC = '/sim_camera/color/image_raw'
const DEPTH_TOPIC = '/sim_camera/depth/image_rect_raw'
export const SIM_IMAGE_TOPICS: readonly string[] = [COLOR_TOPIC, DEPTH_TOPIC]

const WIDTH = 320
const HEIGHT = 240
/** SMPTE-style colour bars. */
const BARS = [0xc0c0c0, 0xc0c000, 0x00c0c0, 0x00c000, 0xc000c0, 0xc00000, 0x0000c0]
const MARKER = 0xf59e0b

/** Colour bars over a strip in which a marker runs from left to right every 4 s. */
function colorAt(x: number, y: number, seconds: number): number {
  if (y < HEIGHT * 0.75) return BARS[Math.floor((x * BARS.length) / WIDTH)]
  const marker = ((seconds / 4) % 1) * WIDTH
  return x >= marker && x < marker + 32 && y > HEIGHT * 0.8 && y < HEIGHT * 0.95 ? MARKER : 0x10161d
}

/** Rings running outwards, as gray. */
function depthAt(x: number, y: number, seconds: number): number {
  const r = Math.hypot(x - WIDTH / 2, y - HEIGHT / 2)
  const v = Math.round(127.5 + 127.5 * Math.cos(r / 12 - seconds * 3))
  return (v << 16) | (v << 8) | v
}

/** One frame of a fake camera at `timeMs` (ms since epoch); `undefined` for topics it does not have. */
export function simulatedImage(topic: string, timeMs: number): ImagePayload | undefined {
  if (!SIM_IMAGE_TOPICS.includes(topic)) return undefined
  const pixel = topic === COLOR_TOPIC ? colorAt : depthAt
  return {
    t: timeMs,
    format: 'image/png',
    width: WIDTH,
    height: HEIGHT,
    encoding: topic === COLOR_TOPIC ? 'rgb8' : '16UC1',
    data: encodePng(WIDTH, HEIGHT, (x, y) => pixel(x, y, timeMs / 1000)),
  }
}

/** A minimal 8-bit RGB PNG; `pixel` gives 0xRRGGBB. */
function encodePng(width: number, height: number, pixel: (x: number, y: number) => number): Uint8Array {
  const stride = 1 + width * 3 // each row starts with its filter type, 0 = none
  const rows = Buffer.alloc(stride * height)
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) rows.writeUIntBE(pixel(x, y), y * stride + 1 + x * 3, 3)
  }
  const header = Buffer.alloc(13)
  header.writeUInt32BE(width, 0)
  header.writeUInt32BE(height, 4)
  header[8] = 8 // bits per channel
  header[9] = 2 // RGB
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type, 'latin1'), data])
    const out = Buffer.alloc(body.length + 8)
    out.writeUInt32BE(data.length, 0)
    body.copy(out, 4)
    out.writeUInt32BE(zlib.crc32(body), body.length + 4)
    return out
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', zlib.deflateSync(rows, { level: 1 })),
    chunk('IEND', Buffer.alloc(0)),
  ])
}
