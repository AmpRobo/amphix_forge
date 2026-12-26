import { createHash } from 'node:crypto'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import zlib from 'node:zlib'
import { Aedes } from 'aedes'
import mqtt, { type MqttClient } from 'mqtt'
import { afterEach, describe, expect, it } from 'vitest'
import type { ConnectionState, ImageFrame, ObjectsFrame, PointCloudFrame, RobotDescriptor, RobotLastState, TelemetryFrame } from '../shared/ipc'
import {
  CLOUD_HEADER_BYTES,
  broadcastAddresses,
  decodeCloud,
  decodeImage,
  dedupeDiscovered,
  encodeCloud,
  encodeImage,
  isRosTopic,
  isValidPrefix,
  mergeDescriptor,
  normalizeBrokerUrl,
  parseAnnounce,
  parseImageTopics,
  parseModelManifest,
  parseObjects,
  parseRobotTopic,
  parseState,
  robotTopics,
  telemetryToFrame,
} from '../backend/robots/bridgeProtocol'
import { BrokerConnection, describeMqttError, type BrokerListener } from '../backend/robots/mqttBroker'
import { MqttRobotDriver } from '../backend/robots/mqttRobot'
import { ModelStore } from '../backend/robots/modelStore'

const PREFIX = 'amphix/v1'

const base: RobotDescriptor = {
  id: 'mqtt:b1:snake',
  name: 'snake',
  model: 'ROS 2 robot',
  transport: 'mqtt',
  address: 'localhost:1883/snake',
  jointNames: [],
  jointLimits: [],
}

describe('MQTT protocol helpers', () => {
  it('builds and parses robot topics', () => {
    const t = robotTopics(PREFIX, 'snake')
    expect(t.info).toBe('amphix/v1/robots/snake/info')
    expect(t.result('c1')).toBe('amphix/v1/robots/snake/result/c1')
    expect(parseRobotTopic(PREFIX, t.telemetry)).toEqual({ robotId: 'snake', kind: 'telemetry' })
    expect(parseRobotTopic(PREFIX, t.result('c1'))).toEqual({ robotId: 'snake', kind: 'result' })
    expect(parseRobotTopic(PREFIX, t.cloud)).toEqual({ robotId: 'snake', kind: 'cloud' })
    expect(parseRobotTopic(PREFIX, t.objects)).toEqual({ robotId: 'snake', kind: 'objects' })
    expect(parseRobotTopic(PREFIX, t.modelManifest)).toEqual({ robotId: 'snake', kind: 'model', rest: ['manifest'] })
    expect(parseRobotTopic(PREFIX, `${t.modelBlob('ab')}/3`)).toEqual({ robotId: 'snake', kind: 'model', rest: ['blob', 'ab', '3'] })
    expect(t.image('/cam/image_raw')).toBe('amphix/v1/robots/snake/image/cam/image_raw')
    expect(parseRobotTopic(PREFIX, t.image('/cam/image_raw'))).toEqual({ robotId: 'snake', kind: 'image', rest: ['cam', 'image_raw'] })
    expect(parseRobotTopic(PREFIX, t.command)).toBeUndefined()
    expect(parseRobotTopic(PREFIX, 'other/robots/snake/info')).toBeUndefined()
    expect(isValidPrefix('amphix/v1')).toBe(true)
    expect(isValidPrefix('a/+/b')).toBe(false)
    expect(isValidPrefix('')).toBe(false)
  })

  it('decodes images and refuses malformed ones', () => {
    const image = { t: 1234, format: 'image/jpeg', width: 640, height: 480, encoding: 'rgb8', data: Uint8Array.of(1, 2, 3) } as const
    const payload = encodeImage(image)
    // The layout the bridge writes (test_protocol.cpp, EncodeImage).
    expect(Buffer.from(payload.subarray(0, 8)).toString('latin1')).toBe('AXIM\x01\x01\x04\x00')
    expect(Buffer.from(payload.subarray(24)).toString('latin1')).toBe('rgb8\x01\x02\x03')
    // MQTT payloads can sit anywhere in a pooled buffer; the frame must not share it.
    const pooled = Buffer.concat([Buffer.alloc(5), payload]).subarray(5)
    const frame = decodeImage('r', '/cam', pooled)!
    expect(frame).toEqual({ robotId: 'r', topic: '/cam', timestamp: 1234, width: 640, height: 480, encoding: 'rgb8', mime: 'image/jpeg', data: Uint8Array.of(1, 2, 3) })
    expect(frame.data.buffer.byteLength).toBe(3)

    const error = decodeImage('r', '/cam', encodeImage({ ...image, format: 'error', data: new TextEncoder().encode('no — 不行') }))
    expect(error).toMatchObject({ error: 'no — 不行', encoding: 'rgb8' })
    expect(error!.data).toHaveLength(0)

    const changed = (at: number, value: number) => Uint8Array.from(payload, (b, i) => (i === at ? value : b))
    for (const bad of [new Uint8Array(), payload.subarray(0, 20), changed(0, 0), changed(4, 9), changed(5, 7), changed(7, 1)]) {
      expect(decodeImage('r', '/cam', bad)).toBeUndefined()
    }
  })

  it('accepts only image topics that are safe to subscribe to', () => {
    for (const ok of ['/a', '/camera/camera/color/image_raw']) expect(isRosTopic(ok)).toBe(true)
    for (const bad of ['', '/', 'a', '/a/', '//a', '/a/#', '/+/a', '/a b', `/${'a'.repeat(300)}`, undefined, 3]) expect(isRosTopic(bad)).toBe(false)
    const topics = [{ topic: '/a', type: 'raw' }, { topic: '/a/compressed', type: 'compressed' }]
    expect(parseImageTopics({ topics: [...topics, { topic: '/#' }, null, 'x', {}] })).toEqual(topics)
    expect(parseImageTopics({})).toEqual([])
  })

  it('normalises broker URLs', () => {
    expect(normalizeBrokerUrl('192.168.1.5')).toEqual({ url: 'mqtt://192.168.1.5:1883' })
    expect(normalizeBrokerUrl('Robot.local:1884')).toEqual({ url: 'mqtt://robot.local:1884' })
    expect(normalizeBrokerUrl('ssl://broker.example.com')).toEqual({ url: 'mqtts://broker.example.com:8883' })
    expect(normalizeBrokerUrl('wss://broker.example.com')).toEqual({ url: 'wss://broker.example.com:443/mqtt' })
    expect(normalizeBrokerUrl('mqtt://[fe80::1]:1883')).toEqual({ url: 'mqtt://[fe80::1]:1883' })
    expect(normalizeBrokerUrl('')).toHaveProperty('error')
    expect(normalizeBrokerUrl('http://x')).toHaveProperty('error')
    expect(normalizeBrokerUrl('mqtt://user:pw@x')).toHaveProperty('error')
  })

  it('parses discovery replies with a robot-local or explicit broker', () => {
    const local = JSON.stringify({ amphix: 'announce', v: 2, id: 'snake', name: 'Snake', host: 'radxa', broker_url: '', broker_port: 1883 })
    expect(parseAnnounce(local, '192.168.1.9')).toMatchObject({
      id: 'snake', name: 'Snake', hostname: 'radxa', address: '192.168.1.9',
      brokerUrl: 'mqtt://192.168.1.9:1883', topicPrefix: 'amphix/v1',
    })
    const remote = JSON.stringify({ amphix: 'announce', id: 'snake', broker_url: 'mqtts://cloud.example.com', topic_prefix: 'fleet/a' })
    expect(parseAnnounce(remote, '10.0.0.2')).toMatchObject({ brokerUrl: 'mqtts://cloud.example.com:8883', topicPrefix: 'fleet/a' })
    expect(parseAnnounce(JSON.stringify({ amphix: 'announce', id: 'bad/id' }), '1.2.3.4')).toBeUndefined()
    expect(parseAnnounce('garbage', '1.2.3.4')).toBeUndefined()
  })

  it('computes broadcast addresses and dedupes replies', () => {
    expect(
      broadcastAddresses({
        lo: [{ address: '127.0.0.1', netmask: '255.0.0.0', family: 'IPv4', internal: true }],
        eth0: [{ address: '192.168.1.20', netmask: '255.255.255.0', family: 'IPv4', internal: false }],
        tun0: [{ address: '10.8.0.2', netmask: '255.255.255.255', family: 'IPv4', internal: false }],
      }),
    ).toEqual(['255.255.255.255', '192.168.1.255'])
    const a = parseAnnounce(JSON.stringify({ amphix: 'announce', id: 'a' }), '127.0.0.1')!
    const out = dedupeDiscovered([a, { ...a, address: '192.168.1.9' }])
    expect(out.map((x) => x.address)).toEqual(['192.168.1.9'])
  })

  it('describes broker errors with the address', () => {
    const err = (code: string | number) => Object.assign(new Error('x'), { code })
    expect(describeMqttError(err('ECONNREFUSED'), 'mqtt://192.168.3.225:1883')).toMatch(/^192\.168\.3\.225:1883 refused the connection.*localhost/)
    expect(describeMqttError(err('ENOTFOUND'), 'mqtt://nope.local:1883')).toBe('Broker host "nope.local:1883" not found.')
    expect(describeMqttError(err(5), 'mqtts://b.example.com:8883')).toBe('b.example.com:8883 refused the user name or password.')
    expect(describeMqttError(err('EWHAT'), 'mqtt://h:1')).toBe('h:1: x')
  })

  it('merges info and converts telemetry / state', () => {
    expect(
      mergeDescriptor(base, { name: 'Snake', joint_names: ['j1', 'j2'], joint_limits: [[-90, 90], 'x'], rate_hz: 20, temperature_label: 'CPU temp' }),
    ).toMatchObject({ name: 'Snake', jointNames: ['j1', 'j2'], jointLimits: [[-90, 90], [-180, 180]], telemetryHz: 20, temperatureLabel: 'CPU temp' })
    expect(telemetryToFrame('r', { t: 5, joints: [1.5, null], battery: null, temperature: 40, cpu: 37.5, memory: 61, mode: 'running' })).toEqual({
      robotId: 'r', timestamp: 5, joints: [1.5, null], battery: undefined, temperature: 40, cpu: 37.5, memory: 61, mode: 'running',
    })
    expect(parseState({ mode: 'estop', battery: 50, t: 9 })).toEqual({ mode: 'estop', battery: 50, temperature: undefined, timestamp: 9 })
    expect(parseState({ mode: 'flying' })).toBeUndefined()
  })
})

describe('point cloud payloads', () => {
  const xyz = Int16Array.from([1000, -2000, 300, -32768, 32767, 0])

  it('round-trips through the wire format', () => {
    const wire = encodeCloud({ t: 1234.5, scale: 0.001, range: 5, xyz })
    expect(wire.byteLength).toBe(CLOUD_HEADER_BYTES + 12)
    expect(String.fromCharCode(...wire.subarray(0, 4))).toBe('AXPC')
    const frame = decodeCloud('r', wire)!
    expect(frame).toMatchObject({ robotId: 'r', timestamp: 1234.5, count: 2, scale: expect.closeTo(0.001, 9), range: 5 })
    const view = new DataView(frame.points.buffer, frame.points.byteOffset, frame.points.byteLength)
    expect(Array.from({ length: 6 }, (_, i) => view.getInt16(i * 2, true))).toEqual(Array.from(xyz))
  })

  it('copies the points out of a shared buffer', () => {
    // A Buffer inside a larger allocation, like a pooled MQTT payload, at an odd offset.
    const wire = encodeCloud({ t: 1, scale: 0.01, range: 5, xyz })
    const pool = Buffer.alloc(wire.byteLength + 101)
    pool.set(wire, 101)
    const frame = decodeCloud('r', pool.subarray(101))!
    expect(frame.count).toBe(2)
    expect(frame.points.byteOffset).toBe(0)
    expect(frame.points.buffer.byteLength).toBe(12)
    expect(Buffer.isBuffer(frame.points)).toBe(false)
  })

  it('rejects malformed payloads', () => {
    const good = encodeCloud({ t: 1, scale: 0.001, range: 5, xyz })
    const patched = (offset: number, write: (v: DataView) => void) => {
      const copy = good.slice()
      write(new DataView(copy.buffer))
      return decodeCloud('r', copy.subarray(0, offset < 0 ? copy.byteLength + offset : copy.byteLength))
    }
    expect(decodeCloud('r', good.subarray(0, 10))).toBeUndefined()
    expect(patched(0, (v) => v.setUint8(0, 0x42))).toBeUndefined() // magic
    expect(patched(0, (v) => v.setUint8(4, 9))).toBeUndefined() // version
    expect(patched(0, (v) => v.setFloat32(16, 0, true))).toBeUndefined() // scale
    expect(patched(0, (v) => v.setFloat32(20, Number.NaN, true))).toBeUndefined() // range
    expect(patched(0, (v) => v.setUint32(24, 3, true))).toBeUndefined() // count vs length
    expect(patched(-1, () => {})).toBeUndefined() // truncated
    expect(() => encodeCloud({ t: 1, scale: 1, range: 1, xyz: new Int16Array(4) })).toThrow()
  })
})

describe('objects payloads', () => {
  it('parses the bridge layout and skips malformed entries', () => {
    const frame = parseObjects('r', {
      t: 7,
      frame: 'base_link',
      objects: [
        { id: 'abc', label: 'pedestrian', confidence: 0.877, x: 1.2, y: -0.5, z: 0.85, yaw: 0.5, size: [0.5, 0.5, 1.7], shape: 'cylinder', speed: 1.2 },
        { label: 'car', confidence: 3, x: 4, y: 0, z: 0.7, size: [4.2, 1.8], shape: 'blob', speed: -2 },
        { label: 'no position' },
        'garbage',
      ],
    })!
    expect(frame).toMatchObject({ robotId: 'r', timestamp: 7, frame: 'base_link' })
    expect(frame.objects).toEqual([
      { id: 'abc', label: 'pedestrian', confidence: 0.877, x: 1.2, y: -0.5, z: 0.85, yaw: 0.5, size: [0.5, 0.5, 1.7], shape: 'cylinder', speed: 1.2 },
      // Clamped confidence, padded size, unknown shape -> box, speed as a magnitude, no id.
      { label: 'car', confidence: 1, x: 4, y: 0, z: 0.7, yaw: 0, size: [4.2, 1.8, 0], shape: 'box', speed: 2 },
    ])
    expect(parseObjects('r', { t: 1, objects: [] })).toMatchObject({ frame: 'base_link', objects: [] })
    expect(parseObjects('r', { t: 1 })).toBeUndefined()
  })
})

// ------------------------------------------------------------------ 3D model

/** A model the way the bridge publishes it: manifest + parts by `<sha256>/<part>`. */
function packModel(rev: string, urdf: string, files: Record<string, string>, partBytes = 16) {
  const blobs = new Map<string, { sha256: string; size: number; gzip: number; parts: number }>()
  const parts = new Map<string, Buffer>()
  const add = (content: string) => {
    const data = Buffer.from(content)
    const sha256 = createHash('sha256').update(data).digest('hex')
    const gzip = zlib.gzipSync(data)
    const count = Math.ceil(gzip.length / partBytes)
    for (let i = 0; i < count; i++) parts.set(`${sha256}/${i}`, gzip.subarray(i * partBytes, (i + 1) * partBytes))
    blobs.set(sha256, { sha256, size: data.length, gzip: gzip.length, parts: count })
    return sha256
  }
  const manifest = {
    v: 1,
    rev,
    frame: 'base_link',
    urdf: add(urdf),
    files: Object.entries(files).map(([uri, content]) => ({ uri, sha256: add(content) })),
    blobs: [...blobs.values()],
    missing: [],
  }
  return { manifest, parts }
}

const MESH = 'package://bot/meshes/a.stl'
const tempDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'amphix-models-'))

describe('3D model', () => {
  it('parses the manifest and refuses unsafe ones', () => {
    const { manifest } = packModel('r1', '<robot/>', { [MESH]: 'solid' })
    expect(parseModelManifest(manifest)).toMatchObject({ rev: 'r1', frame: 'base_link', files: [{ uri: MESH }], missing: [] })
    const blob = manifest.blobs[0]
    const bad = [
      { ...manifest, v: 2 },
      { ...manifest, rev: '' },
      { ...manifest, urdf: 'f'.repeat(64) }, // not among the blobs
      { ...manifest, files: [{ uri: MESH, sha256: 'f'.repeat(64) }] },
      { ...manifest, blobs: [{ ...blob, sha256: '../../../etc/passwd' }, ...manifest.blobs] },
      { ...manifest, blobs: [{ ...blob, size: 1e12 }, ...manifest.blobs.slice(1)] },
      { ...manifest, blobs: [{ ...blob, parts: 0 }, ...manifest.blobs.slice(1)] },
      { ...manifest, blobs: 'x' },
    ]
    for (const m of bad) expect(parseModelManifest(m)).toBeUndefined()
  })

  it('keeps files on disk, checks them and drops the least recently used', async () => {
    const dir = tempDir()
    const store = new ModelStore(dir, 60)
    const packed = packModel('r1', '<robot/>', { [MESH]: 'solid' }, 1 << 20)
    const manifest = parseModelManifest(packed.manifest)!
    const fetched: string[] = []
    const fetch = async ({ sha256 }: { sha256: string }) => {
      fetched.push(sha256)
      return packed.parts.get(`${sha256}/0`)!
    }
    expect(await store.sync(manifest, fetch)).toBeGreaterThan(0)
    expect(fetched).toHaveLength(2)
    expect(await store.sync(manifest, fetch)).toBe(0) // cached
    const model = await store.load(manifest)
    expect(model).toMatchObject({ rev: 'r1', frame: 'base_link', urdf: '<robot/>' })
    expect(model.files.map((f) => [f.uri, zlib.gunzipSync(f.gzip).toString()])).toEqual([[MESH, 'solid']])
    expect(Buffer.isBuffer(model.files[0].gzip)).toBe(false)

    // Over the 60 byte budget: the old model's files go, the new one's stay.
    const next = packModel('r2', '<robot name="2"/>', { [MESH]: 'solid 2' }, 1 << 20)
    await store.sync(parseModelManifest(next.manifest)!, async ({ sha256 }) => next.parts.get(`${sha256}/0`)!)
    expect(fs.readdirSync(dir).sort()).toEqual(next.manifest.blobs.map((b) => `${b.sha256}.gz`).sort())

    // Damaged or wrong content never reaches the cache.
    const other = packModel('r3', '<robot name="3"/>', {}, 1 << 20)
    const wanted = parseModelManifest(other.manifest)!
    await expect(store.sync(wanted, async () => Buffer.from('junk'))).rejects.toThrow(/damaged/)
    await expect(store.sync(wanted, async () => zlib.gzipSync('x'.repeat(wanted.blobs[0].size)))).rejects.toThrow(/checksum/)
    await expect(store.sync(wanted, async () => zlib.gzipSync('x'.repeat(1e6)))).rejects.toThrow(/damaged/)
    expect(fs.existsSync(path.join(dir, `${wanted.urdf}.gz`))).toBe(false)
    fs.rmSync(dir, { recursive: true })
  })
})

// ------------------------------------------------------------------ against a real (in-process) broker

interface TestBroker {
  url: string
  close(): Promise<void>
}

async function startBroker(password?: string): Promise<TestBroker> {
  const aedes = await Aedes.createBroker()
  if (password) {
    aedes.authenticate = (_client, user, pw, done) => done(null, user === 'forge' && pw?.toString() === password)
  }
  const server = net.createServer(aedes.handle)
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  const port = (server.address() as net.AddressInfo).port
  return {
    url: `mqtt://127.0.0.1:${port}`,
    close: () =>
      new Promise<void>((r) => {
        server.close()
        aedes.close(() => r())
      }),
  }
}

/** Stand-in for amphix_forge_bridge: same topics, streams only while watched. `old`: from before there were images. */
async function startFakeBridge(url: string, robotId = 'snake', old = false): Promise<MqttClient & { kill(): void; images(): string[] }> {
  const t = robotTopics(PREFIX, robotId)
  const client = await mqtt.connectAsync(url, {
    clientId: `bridge-${robotId}`,
    reconnectPeriod: 0,
    will: { topic: t.status, payload: Buffer.from('{"online":false}'), qos: 1, retain: true },
  })
  let watchedUntil = 0
  let mode = 'idle'
  let n = 0
  let images: string[] = []
  const timer = setInterval(() => {
    if (Date.now() < watchedUntil) {
      for (const topic of images) {
        const data = new TextEncoder().encode(topic)
        client.publish(t.image(topic), Buffer.from(encodeImage({ t: Date.now(), format: 'image/jpeg', width: 4, height: 2, encoding: 'rgb8', data })), { qos: 1 })
      }
      client.publish(t.telemetry, JSON.stringify({ t: Date.now(), joints: [n++, null], battery: 80, temperature: null, mode }))
      client.publish(t.cloud, Buffer.from(encodeCloud({ t: Date.now(), scale: 0.001, range: 5, xyz: Int16Array.from([n, 0, 0, 0, n, 0]) })))
      client.publish(t.objects, JSON.stringify({ t: Date.now(), frame: 'base_link', objects: [{ label: 'pedestrian', confidence: 0.9, x: 1, y: 0, z: 0.8, yaw: 0, size: [0.5, 0.5, 1.7], shape: 'cylinder' }] }))
    }
  }, 20)
  client.on('close', () => clearInterval(timer))
  await client.subscribeAsync([t.watch, t.command], { qos: 1 })
  client.on('message', (topic, payload, packet) => {
    const m = JSON.parse(payload.toString())
    if (topic === t.watch) {
      watchedUntil = Date.now() + 6000
      images = m.images ?? []
    }
    if (topic === t.command && !packet.retain) {
      const type = m.command?.type
      if (type === 'list_images') {
        const reply = old ? { ok: false, message: 'Unknown command "list_images"' } : { ok: true, topics: [{ topic: '/cam/color', type: 'raw' }, { topic: '/cam/color/compressed', type: 'compressed' }] }
        client.publish(m.reply_to, JSON.stringify({ id: m.id, ...reply }), { qos: 1 })
        return
      }
      const ok = !(type === 'run' && mode === 'estop')
      if (ok) mode = type === 'estop' ? 'estop' : type === 'home' ? 'homing' : type === 'run' ? 'running' : 'idle'
      client.publish(m.reply_to, JSON.stringify({ id: m.id, ok, ...(ok ? {} : { message: 'E-stop is latched. Home the robot first.' }) }), { qos: 1 })
    }
  })
  await client.publishAsync(t.info, JSON.stringify({ name: 'Fake snake', joint_names: ['j1', 'j2'], joint_limits: [[-45, 45]], rate_hz: 50 }), { qos: 1, retain: true })
  await client.publishAsync(t.status, JSON.stringify({ online: true, t: Date.now() }), { qos: 1, retain: true })
  await client.publishAsync(t.state, JSON.stringify({ mode: 'idle', battery: 80, t: Date.now() }), { qos: 1, retain: true })
  return Object.assign(client, { kill: () => client.stream.destroy(), images: () => images })
}

/** A BrokerConnection wired to one MqttRobotDriver, the way the RobotManager wires them. */
function connectApp(url: string, password?: string, models?: ModelStore) {
  const states: ConnectionState[] = []
  const messages: (string | undefined)[] = []
  const lastStates: RobotLastState[] = []
  const robots = new Map<string, MqttRobotDriver>()
  let broker: BrokerConnection
  const listener: BrokerListener = {
    connection: (state, message) => {
      states.push(state)
      messages.push(message)
      if (state !== 'connected') robots.forEach((r) => r.brokerLost('broker lost'))
    },
    robotInfo: (robotId, info) => {
      if (!info) return void robots.delete(robotId)
      const existing = robots.get(robotId)
      if (existing) return existing.updateInfo(info)
      const driver = new MqttRobotDriver(robotId, { ...base, id: `mqtt:b1:${robotId}` }, broker, models)
      driver.updateInfo(info)
      robots.set(robotId, driver)
    },
    robotStatus: (robotId, online) => robots.get(robotId)?.updatePresence(online),
    robotState: (robotId, state) => {
      lastStates.push(state)
      robots.get(robotId)?.updateState(state)
    },
    telemetry: (robotId, payload) => robots.get(robotId)?.handleTelemetry(payload),
    cloud: (robotId, payload) => robots.get(robotId)?.handleCloud(payload),
    objects: (robotId, payload) => robots.get(robotId)?.handleObjects(payload),
    image: (robotId, rosTopic, payload) => robots.get(robotId)?.handleImage(rosTopic, payload),
    modelManifest: (robotId, payload) => void robots.get(robotId)?.handleModelManifest(payload),
  }
  broker = new BrokerConnection(
    { id: 'b1', name: 'test', url, topicPrefix: PREFIX, username: password ? 'forge' : undefined, password },
    listener,
  )
  broker.start()
  return { broker, robots, states, messages, lastStates }
}

describe('MQTT link (app <-> broker <-> bridge)', () => {
  const cleanups: (() => Promise<unknown> | void)[] = []
  afterEach(async () => {
    for (const fn of cleanups.reverse()) await fn()
    cleanups.length = 0
  })

  it('discovers the robot, streams on demand and carries commands', async () => {
    const tb = await startBroker()
    cleanups.push(() => tb.close())
    const bridge = await startFakeBridge(tb.url)
    cleanups.push(() => bridge.endAsync(true))
    const app = connectApp(tb.url)
    cleanups.push(() => app.broker.stop())

    await expect.poll(() => app.robots.get('snake')?.descriptor.online, { timeout: 3000 }).toBe(true)
    const robot = app.robots.get('snake')!
    expect(robot.descriptor).toMatchObject({ name: 'Fake snake', jointNames: ['j1', 'j2'], jointLimits: [[-45, 45], [-180, 180]], telemetryHz: 50 })
    expect(robot.descriptor.lastState).toMatchObject({ mode: 'idle', battery: 80 })

    const frames: TelemetryFrame[] = []
    const clouds: PointCloudFrame[] = []
    const objects: ObjectsFrame[] = []
    robot.onTelemetry((f) => frames.push(f))
    robot.onPointCloud((f) => clouds.push(f))
    robot.onObjects((f) => objects.push(f))
    await robot.connect()
    await expect.poll(() => frames.length, { timeout: 2000 }).toBeGreaterThan(3)
    expect(frames[0]).toMatchObject({ robotId: 'mqtt:b1:snake', joints: [expect.any(Number), null], battery: 80 })
    await expect.poll(() => clouds.length, { timeout: 2000 }).toBeGreaterThan(1)
    expect(clouds[0]).toMatchObject({ robotId: 'mqtt:b1:snake', count: 2, range: 5 })
    await expect.poll(() => objects.length, { timeout: 2000 }).toBeGreaterThan(1)
    expect(objects[0]).toMatchObject({ robotId: 'mqtt:b1:snake', frame: 'base_link', objects: [{ label: 'pedestrian', shape: 'cylinder' }] })

    expect(await robot.command({ type: 'estop' })).toEqual({ ok: true })
    expect(await robot.command({ type: 'run' })).toEqual({ ok: false, message: 'E-stop is latched. Home the robot first.' })
    expect(await robot.command({ type: 'home' })).toEqual({ ok: true })

    await robot.disconnect()
    expect(await robot.command({ type: 'home' })).toMatchObject({ ok: false })
    // Unwatched: no more clouds or objects reach the app.
    const seen = [clouds.length, objects.length]
    await new Promise((r) => setTimeout(r, 200))
    expect([clouds.length, objects.length]).toEqual(seen)
  })

  it('lists image topics and streams the chosen ones', async () => {
    const tb = await startBroker()
    cleanups.push(() => tb.close())
    const bridge = await startFakeBridge(tb.url)
    cleanups.push(() => bridge.endAsync(true))
    const app = connectApp(tb.url)
    cleanups.push(() => app.broker.stop())
    await expect.poll(() => app.robots.get('snake')?.descriptor.online, { timeout: 3000 }).toBe(true)
    const robot = app.robots.get('snake')!
    let frames: ImageFrame[] = []
    robot.onImage((f) => frames.push(f))
    const seen = () => [...new Set(frames.map((f) => f.topic))].sort()

    expect(await robot.imageTopics()).toMatchObject({ ok: false, topics: [] }) // not connected
    robot.watchImages(['/cam/color']) // chosen before connecting: counts from then on
    await robot.connect()
    expect(await robot.imageTopics()).toEqual({
      ok: true,
      topics: [{ topic: '/cam/color', type: 'raw' }, { topic: '/cam/color/compressed', type: 'compressed' }],
    })
    await expect.poll(() => frames.length, { timeout: 2000 }).toBeGreaterThan(2)
    expect(frames[0]).toMatchObject({ robotId: 'mqtt:b1:snake', topic: '/cam/color', width: 4, height: 2, mime: 'image/jpeg' })
    expect(new TextDecoder().decode(frames[0].data)).toBe('/cam/color')

    // Another topic instead, at once and not with the next heartbeat.
    robot.watchImages(['/cam/depth'])
    await expect.poll(() => bridge.images(), { timeout: 1000 }).toEqual(['/cam/depth'])
    frames = []
    await expect.poll(seen, { timeout: 1000 }).toEqual(['/cam/depth'])

    robot.watchImages([])
    await expect.poll(() => bridge.images(), { timeout: 1000 }).toEqual([])
    frames = []
    await new Promise((r) => setTimeout(r, 200))
    expect(frames).toEqual([])

    // A reconnect picks the choice up again.
    robot.watchImages(['/cam/color'])
    await robot.disconnect()
    await robot.connect()
    frames = []
    await expect.poll(seen, { timeout: 1000 }).toEqual(['/cam/color'])
  })

  it('tells when the bridge is too old for images', async () => {
    const tb = await startBroker()
    cleanups.push(() => tb.close())
    const bridge = await startFakeBridge(tb.url, 'snake', true)
    cleanups.push(() => bridge.endAsync(true))
    const app = connectApp(tb.url)
    cleanups.push(() => app.broker.stop())
    await expect.poll(() => app.robots.get('snake')?.descriptor.online, { timeout: 3000 }).toBe(true)
    const robot = app.robots.get('snake')!
    await robot.connect()
    expect(await robot.imageTopics()).toMatchObject({ ok: false, unsupported: true })
  })

  it('downloads the 3D model once, follows changes and survives a broken one', async () => {
    const tb = await startBroker()
    cleanups.push(() => tb.close())
    const bridge = await startFakeBridge(tb.url)
    cleanups.push(() => bridge.endAsync(true))
    const t = robotTopics(PREFIX, 'snake')
    const retain = { qos: 1, retain: true } as const
    const publish = async ({ manifest, parts }: ReturnType<typeof packModel>) => {
      for (const [key, data] of parts) await bridge.publishAsync(t.modelBlob(key), data, retain)
      await bridge.publishAsync(t.modelManifest, JSON.stringify(manifest), retain)
    }
    await publish(packModel('r1', '<robot name="snake"/>', { [MESH]: 'solid '.repeat(50) }))

    const dir = tempDir()
    cleanups.push(() => fs.rmSync(dir, { recursive: true }))
    const app = connectApp(tb.url, undefined, new ModelStore(dir))
    cleanups.push(() => app.broker.stop())
    await expect.poll(() => app.robots.get('snake')?.descriptor.online, { timeout: 3000 }).toBe(true)
    const robot = app.robots.get('snake')!
    expect(robot.descriptor.modelRev).toBeUndefined() // only downloaded for a robot someone looks at
    expect(await robot.getModel()).toBeUndefined()

    await robot.connect()
    await expect.poll(() => robot.descriptor.modelRev, { timeout: 3000 }).toBe('r1')
    const model = (await robot.getModel())!
    expect(model.urdf).toBe('<robot name="snake"/>')
    expect(zlib.gunzipSync(model.files[0].gzip).toString()).toBe('solid '.repeat(50))

    // Changed while connected.
    await publish(packModel('r2', '<robot name="snake2"/>', { [MESH]: 'solid 2' }))
    await expect.poll(() => robot.descriptor.modelRev, { timeout: 3000 }).toBe('r2')
    expect((await robot.getModel())!.urdf).toBe('<robot name="snake2"/>')

    // A model that does not match its checksums is refused; the last good one stays.
    const broken = packModel('r3', '<robot name="snake3"/>', {}, 1 << 20)
    for (const key of broken.parts.keys()) broken.parts.set(key, zlib.gzipSync('<robot name="other3"/>'))
    broken.manifest.blobs[0].gzip = [...broken.parts.values()][0].length
    await publish(broken)
    await new Promise((r) => setTimeout(r, 200))
    expect(robot.descriptor.modelRev).toBe('r2')

    // Withdrawn.
    await bridge.publishAsync(t.modelManifest, '', retain)
    await expect.poll(() => robot.descriptor.modelRev, { timeout: 3000 }).toBeUndefined()
    expect(await robot.getModel()).toBeUndefined()
  })

  it('reports the bridge dropping off through its last will', async () => {
    const tb = await startBroker()
    cleanups.push(() => tb.close())
    const bridge = await startFakeBridge(tb.url)
    const app = connectApp(tb.url)
    cleanups.push(() => app.broker.stop())
    await expect.poll(() => app.robots.get('snake')?.descriptor.online, { timeout: 3000 }).toBe(true)
    const robot = app.robots.get('snake')!
    const lost: string[] = []
    robot.onLinkLost((m) => lost.push(m))
    await robot.connect()

    bridge.kill()
    await expect.poll(() => robot.descriptor.online, { timeout: 3000 }).toBe(false)
    expect(lost[0]).toMatch(/went offline/)
    await expect(robot.connect()).rejects.toThrow(/offline/)
  })

  it('refuses to connect when the robot sends no telemetry', async () => {
    const tb = await startBroker()
    cleanups.push(() => tb.close())
    // A robot that announced itself but whose bridge is not answering `watch`.
    const t = robotTopics(PREFIX, 'mute')
    const pub = await mqtt.connectAsync(tb.url, { reconnectPeriod: 0 })
    cleanups.push(() => pub.endAsync(true))
    await pub.publishAsync(t.info, JSON.stringify({ name: 'Mute' }), { qos: 1, retain: true })
    const app = connectApp(tb.url)
    cleanups.push(() => app.broker.stop())
    await expect.poll(() => app.robots.has('mute'), { timeout: 3000 }).toBe(true)
    await expect(app.robots.get('mute')!.connect()).rejects.toThrow(/No telemetry/)
  }, 10_000)

  it('reports a rejected password', async () => {
    const tb = await startBroker('right')
    cleanups.push(() => tb.close())
    const app = connectApp(tb.url, 'wrong')
    cleanups.push(() => app.broker.stop())
    await expect.poll(() => app.states.includes('error'), { timeout: 3000 }).toBe(true)
    expect(app.messages.find(Boolean)).toMatch(/user name or password|Not authorized|Bad username/i)
  })

  it('removes a robot whose retained info is cleared', async () => {
    const tb = await startBroker()
    cleanups.push(() => tb.close())
    const bridge = await startFakeBridge(tb.url)
    cleanups.push(() => bridge.endAsync(true))
    const app = connectApp(tb.url)
    cleanups.push(() => app.broker.stop())
    await expect.poll(() => app.robots.has('snake'), { timeout: 3000 }).toBe(true)
    await bridge.publishAsync(robotTopics(PREFIX, 'snake').info, '', { qos: 1, retain: true })
    await expect.poll(() => app.robots.has('snake'), { timeout: 3000 }).toBe(false)
  })
})
