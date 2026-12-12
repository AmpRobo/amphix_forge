import net from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'
import type { RobotDescriptor, TelemetryFrame } from '../shared/ipc'
import {
  LineSplitter,
  broadcastAddresses,
  bridgeRobotId,
  dedupeDiscovered,
  mergeDescriptor,
  parseAnnounce,
  telemetryToFrame,
  validateTarget,
} from '../backend/robots/bridgeProtocol'
import { Ros2BridgeDriver } from '../backend/robots/ros2Bridge'

const base: RobotDescriptor = {
  id: 'ros2:10.0.0.5:47801',
  name: '10.0.0.5',
  model: 'ROS 2 robot',
  transport: 'ros2',
  address: '10.0.0.5:47801',
  jointNames: [],
  jointLimits: [],
  removable: true,
}

describe('bridge protocol helpers', () => {
  it('splits lines across chunks and rejects oversized lines', () => {
    const s = new LineSplitter(16)
    expect(s.push('{"a":1}\n{"b"')).toEqual(['{"a":1}'])
    expect(s.push(':2}\n\n')).toEqual(['{"b":2}'])
    expect(() => s.push('x'.repeat(17))).toThrow('Line too long')
  })

  it('parses discovery replies', () => {
    const reply = JSON.stringify({
      amphix: 'announce', v: 1, id: 'snake', name: 'Snake', model: 'ASR-SDM', host: 'radxa',
      port: 47801, ros_distro: 'jazzy', domain_id: 3, auth: true,
    })
    expect(parseAnnounce(reply, '192.168.1.9')).toEqual({
      id: 'snake', name: 'Snake', model: 'ASR-SDM', host: '192.168.1.9', hostname: 'radxa',
      port: 47801, rosDistro: 'jazzy', domainId: 3, auth: true,
    })
    expect(parseAnnounce('{"amphix":"discover"}', '1.2.3.4')).toBeUndefined()
    expect(parseAnnounce('{"amphix":"announce","id":"x","port":99999}', '1.2.3.4')).toBeUndefined()
    expect(parseAnnounce('garbage', '1.2.3.4')).toBeUndefined()
  })

  it('computes broadcast addresses of external IPv4 interfaces', () => {
    expect(
      broadcastAddresses({
        lo: [{ address: '127.0.0.1', netmask: '255.0.0.0', family: 'IPv4', internal: true }],
        eth0: [
          { address: '192.168.1.20', netmask: '255.255.255.0', family: 'IPv4', internal: false },
          { address: 'fe80::1', netmask: 'ffff:ffff:ffff:ffff::', family: 'IPv6', internal: false },
        ],
        wlan0: [{ address: '10.1.2.3', netmask: '255.255.0.0', family: 4, internal: false }],
        tun0: [{ address: '10.8.0.2', netmask: '255.255.255.255', family: 'IPv4', internal: false }],
      }),
    ).toEqual(['255.255.255.255', '192.168.1.255', '10.1.255.255'])
  })

  it('dedupes the same robot seen on loopback and the LAN', () => {
    const r = parseAnnounce(JSON.stringify({ amphix: 'announce', id: 'a', port: 47801 }), '127.0.0.1')!
    const out = dedupeDiscovered([r, { ...r, host: '192.168.1.9' }, { ...r, id: 'b', name: 'b' }])
    expect(out.map((x) => `${x.id}@${x.host}`)).toEqual(['a@192.168.1.9', 'b@127.0.0.1'])
  })

  it('merges the bridge descriptor and converts telemetry', () => {
    const d = mergeDescriptor(base, {
      name: 'Snake', model: 'ASR-SDM', joint_names: ['j1', 'j2'], joint_limits: [[-90, 90], 'bad'],
      rate_hz: 20, temperature_label: 'CPU temp',
    })
    expect(d).toMatchObject({
      id: base.id, name: 'Snake', jointNames: ['j1', 'j2'], jointLimits: [[-90, 90], [-180, 180]],
      telemetryHz: 20, temperatureLabel: 'CPU temp', removable: true,
    })
    expect(telemetryToFrame('r', { t: 5, joints: [1.5, null], battery: null, temperature: 40, mode: 'running' })).toEqual({
      robotId: 'r', timestamp: 5, joints: [1.5, null], battery: undefined, temperature: 40, mode: 'running',
    })
    expect(telemetryToFrame('r', { joints: 'x' })).toBeUndefined()
    expect(telemetryToFrame('r', { joints: [], mode: 'flying' })?.mode).toBe('idle')
  })

  it('validates targets and builds stable ids', () => {
    expect(validateTarget('', 1)).toBeTruthy()
    expect(validateTarget('robot one', 47801)).toBeTruthy()
    expect(validateTarget('10.0.0.5', 0)).toBeTruthy()
    expect(validateTarget('radxa-zero3.local', 47801)).toBeUndefined()
    expect(bridgeRobotId('Radxa.local', 47801)).toBe('ros2:radxa.local:47801')
  })
})

// ------------------------------------------------------------------ driver vs a fake bridge

interface FakeBridge {
  port: number
  close(): Promise<void>
  /** Drop every client connection. */
  kick(): void
  received: Record<string, unknown>[]
}

function startFakeBridge(token = ''): Promise<FakeBridge> {
  const received: Record<string, unknown>[] = []
  const sockets = new Set<net.Socket>()
  const server = net.createServer((socket) => {
    sockets.add(socket)
    socket.on('close', () => sockets.delete(socket))
    socket.setEncoding('utf8')
    let buf = ''
    let timer: NodeJS.Timeout | undefined
    socket.on('close', () => clearInterval(timer))
    socket.on('error', () => {})
    const send = (m: unknown) => socket.write(JSON.stringify(m) + '\n')
    socket.on('data', (chunk: string) => {
      buf += chunk
      let i
      while ((i = buf.indexOf('\n')) >= 0) {
        const m = JSON.parse(buf.slice(0, i))
        buf = buf.slice(i + 1)
        received.push(m)
        if (m.op === 'hello') {
          if (token && m.token !== token) {
            send({ op: 'result', id: m.id, ok: false, message: 'Invalid token' })
            socket.end()
            return
          }
          send({ op: 'result', id: m.id, ok: true, robot: { name: 'Fake snake', joint_names: ['j1'], joint_limits: [[-45, 45]], rate_hz: 50 } })
          let n = 0
          timer = setInterval(() => {
            send({ op: 'telemetry', t: Date.now(), joints: [n++], battery: 80, temperature: null, mode: 'idle' })
            if (n === 3) send({ op: 'descriptor', robot: { joint_names: ['j1', 'j2'], joint_limits: [] } })
          }, 20)
        } else if (m.op === 'command') {
          const ok = m.command?.type !== 'run'
          send({ op: 'result', id: m.id, ok, ...(ok ? {} : { message: 'E-stop is latched. Home the robot first.' }) })
        }
      }
    })
  })
  return new Promise((resolve) =>
    server.listen(0, '127.0.0.1', () =>
      resolve({
        port: (server.address() as net.AddressInfo).port,
        received,
        kick: () => sockets.forEach((s) => s.destroy()),
        close: () =>
          new Promise<void>((r) => {
            sockets.forEach((s) => s.destroy())
            server.close(() => r())
          }),
      }),
    ),
  )
}

describe('Ros2BridgeDriver', () => {
  let bridge: FakeBridge | undefined
  let driver: Ros2BridgeDriver | undefined
  afterEach(async () => {
    await driver?.disconnect()
    await bridge?.close()
    bridge = driver = undefined
  })

  it('handshakes, streams telemetry, follows descriptor changes and sends commands', async () => {
    bridge = await startFakeBridge('s3cret')
    driver = new Ros2BridgeDriver(base, { host: '127.0.0.1', port: bridge.port, token: 's3cret' })
    const frames: TelemetryFrame[] = []
    let descriptorChanges = 0
    driver.onTelemetry((f) => frames.push(f))
    driver.onDescriptorChanged(() => descriptorChanges++)

    await driver.connect()
    expect(driver.descriptor).toMatchObject({ name: 'Fake snake', jointNames: ['j1'], jointLimits: [[-45, 45]], telemetryHz: 50 })
    expect(bridge.received[0]).toMatchObject({ op: 'hello', token: 's3cret', v: 1 })

    await expect.poll(() => driver!.descriptor.jointNames, { timeout: 2000 }).toEqual(['j1', 'j2'])
    expect(descriptorChanges).toBe(2)
    expect(frames[0]).toMatchObject({ robotId: base.id, joints: [0], battery: 80, temperature: undefined, mode: 'idle' })

    expect(await driver.command({ type: 'home' })).toEqual({ ok: true })
    expect(await driver.command({ type: 'run' })).toEqual({ ok: false, message: 'E-stop is latched. Home the robot first.' })
  })

  it('reports a wrong token', async () => {
    bridge = await startFakeBridge('right')
    driver = new Ros2BridgeDriver(base, { host: '127.0.0.1', port: bridge.port, token: 'wrong' })
    await expect(driver.connect()).rejects.toThrow('Invalid token')
    expect(await driver.command({ type: 'home' })).toMatchObject({ ok: false })
  })

  it('explains a refused connection', async () => {
    const probe = net.createServer()
    const port = await new Promise<number>((r) => probe.listen(0, '127.0.0.1', () => r((probe.address() as net.AddressInfo).port)))
    await new Promise((r) => probe.close(r))
    driver = new Ros2BridgeDriver(base, { host: '127.0.0.1', port })
    await expect(driver.connect()).rejects.toThrow(/refused the connection/)
  })

  it('reports a dropped link once established, but not a user disconnect', async () => {
    bridge = await startFakeBridge()
    driver = new Ros2BridgeDriver(base, { host: '127.0.0.1', port: bridge.port })
    const lost: string[] = []
    driver.onLinkLost((m) => lost.push(m))
    await driver.connect()
    await driver.disconnect()
    await new Promise((r) => setTimeout(r, 50))
    expect(lost).toEqual([])

    await driver.connect()
    bridge.kick()
    await expect.poll(() => lost.length, { timeout: 2000 }).toBe(1)
    expect(lost[0]).toMatch(/Lost connection/)
  })
})
