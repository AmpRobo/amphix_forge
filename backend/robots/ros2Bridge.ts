import net from 'node:net'
import type { CommandResult, RobotCommand, RobotDescriptor, TelemetryFrame } from '../../shared/ipc'
import {
  LineSplitter,
  PROTOCOL_VERSION,
  encodeLine,
  mergeDescriptor,
  parseLine,
  telemetryToFrame,
} from './bridgeProtocol'
import type { RobotDriver } from './drivers'

const CONNECT_TIMEOUT_MS = 5000
const REQUEST_TIMEOUT_MS = 3000
/** The bridge streams telemetry continuously; silence this long means the link is gone. */
const SILENCE_TIMEOUT_MS = 3000

export interface BridgeConnection {
  host: string
  port: number
  token?: string
}

interface Pending {
  resolve(message: Record<string, unknown>): void
  reject(err: Error): void
  timer: NodeJS.Timeout
}

/**
 * Talks to an `amphix_forge_bridge` node on a robot over one TCP connection
 * (line-delimited JSON, see `bridgeProtocol.ts`).
 */
export class Ros2BridgeDriver implements RobotDriver {
  private current: RobotDescriptor
  private socket: net.Socket | null = null
  private nextId = 1
  private pending = new Map<number, Pending>()
  private silenceTimer: NodeJS.Timeout | null = null
  private telemetryListener: ((frame: TelemetryFrame) => void) | null = null
  private descriptorListener: (() => void) | null = null
  private linkLostListener: ((message: string) => void) | null = null

  constructor(
    descriptor: RobotDescriptor,
    private connection: BridgeConnection,
  ) {
    this.current = descriptor
  }

  get descriptor(): RobotDescriptor {
    return this.current
  }

  /** New name / token from the Add robot dialog; used from the next connect. */
  update(descriptor: Partial<Pick<RobotDescriptor, 'name'>>, token: string | undefined) {
    if (descriptor.name) this.current = { ...this.current, name: descriptor.name }
    this.connection = { ...this.connection, token }
  }

  /** Where this robot is reached (saved to `robots.json`). */
  get target(): Readonly<BridgeConnection> {
    return this.connection
  }

  async connect() {
    await this.disconnect()
    const { host, port, token } = this.connection
    const socket = await openSocket(host, port)
    this.socket = socket
    socket.setEncoding('utf8')
    socket.setNoDelay(true)
    socket.setKeepAlive(true, 2000)

    let established = false
    const splitter = new LineSplitter()
    socket.on('data', (chunk: string) => {
      this.armSilenceTimer()
      let lines: string[]
      try {
        lines = splitter.push(chunk)
      } catch (err) {
        socket.destroy(err as Error)
        return
      }
      for (const line of lines) {
        const message = parseLine(line)
        if (message) this.handle(message)
      }
    })
    socket.on('error', () => {
      // 'close' follows and reports the loss.
    })
    socket.on('close', () => {
      if (this.socket !== socket) return // replaced or closed by disconnect()
      this.teardown(new Error('Connection closed'))
      if (established) this.linkLostListener?.(`Lost connection to ${host}:${port}`)
    })

    try {
      const reply = await this.request({ op: 'hello', v: PROTOCOL_VERSION, token: token ?? '' })
      if (reply.ok !== true) throw new Error(typeof reply.message === 'string' ? reply.message : 'Bridge refused the connection')
      this.current = mergeDescriptor(this.current, reply.robot)
      this.descriptorListener?.()
      this.armSilenceTimer()
      established = true
    } catch (err) {
      await this.disconnect()
      throw err
    }
  }

  async disconnect() {
    const socket = this.socket
    if (!socket) return
    this.teardown(new Error('Disconnected'))
    socket.destroy()
  }

  async command(command: RobotCommand): Promise<CommandResult> {
    if (!this.socket) return { ok: false, message: 'Robot is not connected.' }
    try {
      const reply = await this.request({ op: 'command', command })
      return reply.ok === true
        ? { ok: true }
        : { ok: false, message: typeof reply.message === 'string' ? reply.message : 'Command rejected' }
    } catch (err) {
      return { ok: false, message: (err as Error).message }
    }
  }

  onTelemetry(listener: (frame: TelemetryFrame) => void) {
    this.telemetryListener = listener
  }

  onDescriptorChanged(listener: () => void) {
    this.descriptorListener = listener
  }

  onLinkLost(listener: (message: string) => void) {
    this.linkLostListener = listener
  }

  // ------------------------------------------------------------ internals

  private handle(message: Record<string, unknown>) {
    switch (message.op) {
      case 'telemetry': {
        const frame = telemetryToFrame(this.current.id, message)
        if (frame) this.telemetryListener?.(frame)
        break
      }
      case 'descriptor':
        this.current = mergeDescriptor(this.current, message.robot)
        this.descriptorListener?.()
        break
      case 'result': {
        const id = typeof message.id === 'number' ? message.id : 0
        const pending = this.pending.get(id)
        if (pending) {
          this.pending.delete(id)
          clearTimeout(pending.timer)
          pending.resolve(message)
        } else if (message.ok === false && typeof message.message === 'string') {
          // Unsolicited refusal (e.g. "Too many clients") before the socket closes.
          this.socket?.destroy(new Error(message.message))
        }
        break
      }
    }
  }

  private request(body: Record<string, unknown>): Promise<Record<string, unknown>> {
    const socket = this.socket
    if (!socket) return Promise.reject(new Error('Robot is not connected.'))
    const id = this.nextId++
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(new Error(`No reply from the robot within ${REQUEST_TIMEOUT_MS / 1000} s`))
      }, REQUEST_TIMEOUT_MS)
      this.pending.set(id, { resolve, reject, timer })
      socket.write(encodeLine({ ...body, id }))
    })
  }

  private armSilenceTimer() {
    if (this.silenceTimer) clearTimeout(this.silenceTimer)
    const socket = this.socket
    this.silenceTimer = setTimeout(() => {
      socket?.destroy(new Error('Link timed out'))
    }, SILENCE_TIMEOUT_MS)
  }

  private teardown(reason: Error) {
    this.socket = null
    if (this.silenceTimer) clearTimeout(this.silenceTimer)
    this.silenceTimer = null
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer)
      pending.reject(reason)
    }
    this.pending.clear()
  }
}

function openSocket(host: string, port: number): Promise<net.Socket> {
  return new Promise((resolve, reject) => {
    const socket = net.connect({ host, port })
    const fail = (err: Error) => {
      socket.destroy()
      reject(new Error(describeSocketError(err, host, port)))
    }
    socket.setTimeout(CONNECT_TIMEOUT_MS, () => fail(Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' })))
    socket.once('error', fail)
    socket.once('connect', () => {
      socket.setTimeout(0)
      socket.off('error', fail)
      resolve(socket)
    })
  })
}

function describeSocketError(err: Error, host: string, port: number): string {
  const code = (err as NodeJS.ErrnoException).code
  const where = `${host}:${port}`
  switch (code) {
    case 'ECONNREFUSED':
      return `${where} refused the connection. Is amphix_forge_bridge running on the robot?`
    case 'ETIMEDOUT':
      return `${where} did not answer within ${CONNECT_TIMEOUT_MS / 1000} s (robot off, wrong address, or a firewall).`
    case 'EHOSTUNREACH':
    case 'ENETUNREACH':
      return `${where} is unreachable from this computer.`
    case 'ENOTFOUND':
    case 'EAI_AGAIN':
      return `Host "${host}" not found.`
    default:
      return `${where}: ${err.message}`
  }
}
