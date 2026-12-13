import net from 'node:net'
import { Aedes } from 'aedes'
import mqtt, { type MqttClient } from 'mqtt'
import { afterEach, describe, expect, it } from 'vitest'
import type { ConnectionState, RobotDescriptor, RobotLastState, TelemetryFrame } from '../shared/ipc'
import {
  broadcastAddresses,
  dedupeDiscovered,
  isValidPrefix,
  mergeDescriptor,
  normalizeBrokerUrl,
  parseAnnounce,
  parseRobotTopic,
  parseState,
  robotTopics,
  telemetryToFrame,
} from '../backend/robots/bridgeProtocol'
import { BrokerConnection, describeMqttError, type BrokerListener } from '../backend/robots/mqttBroker'
import { MqttRobotDriver } from '../backend/robots/mqttRobot'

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
    expect(parseRobotTopic(PREFIX, t.command)).toBeUndefined()
    expect(parseRobotTopic(PREFIX, 'other/robots/snake/info')).toBeUndefined()
    expect(isValidPrefix('amphix/v1')).toBe(true)
    expect(isValidPrefix('a/+/b')).toBe(false)
    expect(isValidPrefix('')).toBe(false)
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

/** Stand-in for amphix_forge_bridge: same topics, streams only while watched. */
async function startFakeBridge(url: string, robotId = 'snake'): Promise<MqttClient & { kill(): void }> {
  const t = robotTopics(PREFIX, robotId)
  const client = await mqtt.connectAsync(url, {
    clientId: `bridge-${robotId}`,
    reconnectPeriod: 0,
    will: { topic: t.status, payload: Buffer.from('{"online":false}'), qos: 1, retain: true },
  })
  let watchedUntil = 0
  let mode = 'idle'
  let n = 0
  const timer = setInterval(() => {
    if (Date.now() < watchedUntil) {
      client.publish(t.telemetry, JSON.stringify({ t: Date.now(), joints: [n++, null], battery: 80, temperature: null, mode }))
    }
  }, 20)
  client.on('close', () => clearInterval(timer))
  await client.subscribeAsync([t.watch, t.command], { qos: 1 })
  client.on('message', (topic, payload, packet) => {
    const m = JSON.parse(payload.toString())
    if (topic === t.watch) watchedUntil = Date.now() + 6000
    if (topic === t.command && !packet.retain) {
      const type = m.command?.type
      const ok = !(type === 'run' && mode === 'estop')
      if (ok) mode = type === 'estop' ? 'estop' : type === 'home' ? 'homing' : type === 'run' ? 'running' : 'idle'
      client.publish(m.reply_to, JSON.stringify({ id: m.id, ok, ...(ok ? {} : { message: 'E-stop is latched. Home the robot first.' }) }), { qos: 1 })
    }
  })
  await client.publishAsync(t.info, JSON.stringify({ name: 'Fake snake', joint_names: ['j1', 'j2'], joint_limits: [[-45, 45]], rate_hz: 50 }), { qos: 1, retain: true })
  await client.publishAsync(t.status, JSON.stringify({ online: true, t: Date.now() }), { qos: 1, retain: true })
  await client.publishAsync(t.state, JSON.stringify({ mode: 'idle', battery: 80, t: Date.now() }), { qos: 1, retain: true })
  return Object.assign(client, { kill: () => client.stream.destroy() })
}

/** A BrokerConnection wired to one MqttRobotDriver, the way the RobotManager wires them. */
function connectApp(url: string, password?: string) {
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
      const driver = new MqttRobotDriver(robotId, { ...base, id: `mqtt:b1:${robotId}` }, broker)
      driver.updateInfo(info)
      robots.set(robotId, driver)
    },
    robotStatus: (robotId, online) => robots.get(robotId)?.updatePresence(online),
    robotState: (robotId, state) => {
      lastStates.push(state)
      robots.get(robotId)?.updateState(state)
    },
    telemetry: (robotId, payload) => robots.get(robotId)?.handleTelemetry(payload),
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
    robot.onTelemetry((f) => frames.push(f))
    await robot.connect()
    await expect.poll(() => frames.length, { timeout: 2000 }).toBeGreaterThan(3)
    expect(frames[0]).toMatchObject({ robotId: 'mqtt:b1:snake', joints: [expect.any(Number), null], battery: 80 })

    expect(await robot.command({ type: 'estop' })).toEqual({ ok: true })
    expect(await robot.command({ type: 'run' })).toEqual({ ok: false, message: 'E-stop is latched. Home the robot first.' })
    expect(await robot.command({ type: 'home' })).toEqual({ ok: true })

    await robot.disconnect()
    expect(await robot.command({ type: 'home' })).toMatchObject({ ok: false })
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
