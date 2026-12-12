import dgram from 'node:dgram'
import os from 'node:os'
import type { DiscoveredRobot } from '../../shared/ipc'
import { DISCOVER_MESSAGE, DISCOVERY_PORT, broadcastAddresses, dedupeDiscovered, parseAnnounce } from './bridgeProtocol'

export interface DiscoverOptions {
  timeoutMs?: number
  port?: number
  /** Extra unicast targets (e.g. `127.0.0.1` for a bridge on this machine). */
  extraTargets?: string[]
}

/**
 * Broadcast a discovery probe on every IPv4 interface and collect the
 * `amphix_forge_bridge` nodes that answer within `timeoutMs`.
 */
export function discoverBridges({
  timeoutMs = 1500,
  port = DISCOVERY_PORT,
  extraTargets = ['127.0.0.1'],
}: DiscoverOptions = {}): Promise<DiscoveredRobot[]> {
  const timeout = Math.max(200, Math.min(10_000, timeoutMs))
  const targets = [...broadcastAddresses(os.networkInterfaces()), ...extraTargets]
  const found: DiscoveredRobot[] = []

  return new Promise((resolve, reject) => {
    const socket = dgram.createSocket({ type: 'udp4', reuseAddr: true })
    const timers: NodeJS.Timeout[] = []
    let settled = false
    const finish = (err?: Error) => {
      if (settled) return
      settled = true
      timers.forEach(clearTimeout)
      socket.close()
      if (err) reject(err)
      else resolve(dedupeDiscovered(found))
    }

    socket.on('error', (err) => finish(err))
    socket.on('message', (data, rinfo) => {
      if (data.length > 4096) return
      const robot = parseAnnounce(data.toString('utf8'), rinfo.address)
      if (robot) found.push(robot)
    })

    socket.bind(0, () => {
      socket.setBroadcast(true)
      const probe = Buffer.from(DISCOVER_MESSAGE)
      const send = () => {
        for (const target of targets) {
          // Unreachable interfaces fail individually; the others still go out.
          socket.send(probe, port, target, () => {})
        }
      }
      // A second probe covers a dropped datagram on Wi-Fi.
      send()
      timers.push(setTimeout(send, Math.min(400, timeout / 3)))
      timers.push(setTimeout(() => finish(), timeout))
    })
  })
}
