import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import type {
  CommandResult,
  ConnectionState,
  RobotCommand,
  RobotDescriptor,
  TelemetryFrame,
} from '@shared/ipc'

/** How many telemetry frames to keep per robot for charts (~10 s at 20 Hz). */
export const HISTORY_LENGTH = 200

export interface RobotEntry {
  descriptor: RobotDescriptor
  state: ConnectionState
  message?: string
  latest?: TelemetryFrame
  history: TelemetryFrame[]
}

interface RobotsContextValue {
  robots: RobotEntry[]
  selected: RobotEntry | undefined
  select(robotId: string): void
  connect(robotId: string): Promise<void>
  disconnect(robotId: string): Promise<void>
  remove(robotId: string): Promise<CommandResult>
  command(robotId: string, command: RobotCommand): Promise<CommandResult>
}

const RobotsContext = createContext<RobotsContextValue | null>(null)

export function RobotsProvider({ children }: { children: ReactNode }) {
  const [robots, setRobots] = useState<Record<string, RobotEntry>>({})
  const [order, setOrder] = useState<string[]>([])
  const [selectedId, setSelectedId] = useState<string>()

  // Telemetry arrives at 20 Hz per robot; buffer frames and flush once per animation frame.
  const pending = useRef<TelemetryFrame[]>([])
  const raf = useRef<number | null>(null)

  useEffect(() => {
    let cancelled = false
    window.amphix.robot.list().then((list) => {
      if (cancelled) return
      setRobots(Object.fromEntries(list.map((d) => [d.id, { descriptor: d, state: 'disconnected', history: [] }])))
      setOrder(list.map((d) => d.id))
      setSelectedId((id) => id ?? list[0]?.id)
    })

    const offList = window.amphix.robot.onListChanged((list) => {
      setRobots((prev) =>
        Object.fromEntries(
          list.map((d) => [d.id, prev[d.id] ? { ...prev[d.id], descriptor: d } : { descriptor: d, state: 'disconnected' as const, history: [] }]),
        ),
      )
      setOrder(list.map((d) => d.id))
      setSelectedId((id) => (id && list.some((d) => d.id === id) ? id : list[0]?.id))
    })

    const offStatus = window.amphix.robot.onStatus((status) => {
      setRobots((prev) => {
        const entry = prev[status.robotId]
        if (!entry) return prev
        // A lost link ('error') must not leave stale readings on screen.
        const disconnected = status.state === 'disconnected' || status.state === 'error'
        return {
          ...prev,
          [status.robotId]: {
            ...entry,
            state: status.state,
            message: status.message,
            latest: disconnected ? undefined : entry.latest,
            history: disconnected ? [] : entry.history,
          },
        }
      })
    })

    const flush = () => {
      raf.current = null
      const frames = pending.current
      pending.current = []
      setRobots((prev) => {
        const next = { ...prev }
        for (const frame of frames) {
          const entry = next[frame.robotId]
          if (!entry || entry.state !== 'connected') continue
          const history = entry.history.length >= HISTORY_LENGTH ? entry.history.slice(1) : entry.history.slice()
          history.push(frame)
          next[frame.robotId] = { ...entry, latest: frame, history }
        }
        return next
      })
    }

    const offTelemetry = window.amphix.robot.onTelemetry((frame) => {
      pending.current.push(frame)
      if (raf.current === null) raf.current = requestAnimationFrame(flush)
    })

    return () => {
      cancelled = true
      offList()
      offStatus()
      offTelemetry()
      if (raf.current !== null) cancelAnimationFrame(raf.current)
    }
  }, [])

  const connect = useCallback(async (robotId: string) => {
    await window.amphix.robot.connect(robotId)
  }, [])
  const disconnect = useCallback(async (robotId: string) => {
    await window.amphix.robot.disconnect(robotId)
  }, [])
  const remove = useCallback((robotId: string) => window.amphix.robot.remove(robotId), [])
  const command = useCallback(
    (robotId: string, cmd: RobotCommand) => window.amphix.robot.command(robotId, cmd),
    [],
  )

  const value = useMemo<RobotsContextValue>(() => {
    const list = order.map((id) => robots[id]).filter(Boolean)
    return {
      robots: list,
      selected: selectedId ? robots[selectedId] : undefined,
      select: setSelectedId,
      connect,
      disconnect,
      remove,
      command,
    }
  }, [robots, order, selectedId, connect, disconnect, remove, command])

  return <RobotsContext.Provider value={value}>{children}</RobotsContext.Provider>
}

export function useRobots() {
  const ctx = useContext(RobotsContext)
  if (!ctx) throw new Error('useRobots must be used inside <RobotsProvider>')
  return ctx
}
