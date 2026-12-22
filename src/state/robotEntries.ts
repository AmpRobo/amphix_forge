// Pure store updates for `robots.tsx`, kept free of React and DOM so unit tests can load them.
// Relative import (not `@shared`) for the same reason: the node-side test config has no alias.
import type { ConnectionState, RobotDescriptor, RobotStatus, TelemetryFrame } from '../../shared/ipc'

export interface RobotEntry {
  descriptor: RobotDescriptor
  state: ConnectionState
  message?: string
  latest?: TelemetryFrame
  history: TelemetryFrame[]
}

export type RobotEntries = Record<string, RobotEntry>

/** Entries for a freshly loaded robot list, in the connection state the backend reports for each. */
export function seedEntries(list: RobotDescriptor[], statuses: RobotStatus[]): RobotEntries {
  const byId = new Map(statuses.map((s) => [s.robotId, s]))
  return Object.fromEntries(
    list.map((d) => {
      const status = byId.get(d.id)
      return [d.id, { descriptor: d, state: status?.state ?? 'disconnected', message: status?.message, history: [] }]
    }),
  )
}

/** Apply a robot's connection status; `entries` is returned unchanged for a robot it does not hold. */
export function withStatus(entries: RobotEntries, status: RobotStatus): RobotEntries {
  const entry = entries[status.robotId]
  if (!entry) return entries
  // A lost link ('error') must not leave stale readings on screen.
  const disconnected = status.state === 'disconnected' || status.state === 'error'
  return {
    ...entries,
    [status.robotId]: {
      ...entry,
      state: status.state,
      message: status.message,
      latest: disconnected ? undefined : entry.latest,
      history: disconnected ? [] : entry.history,
    },
  }
}
