import { useCallback, useState } from 'react'

/** What the camera view of one robot shows. */
export interface VideoView {
  /** ROS image topic; empty = none */
  topic: string
  /** Quarter turns clockwise, 0..3 */
  turns: number
}

const STORAGE_KEY = 'amphix.video.views'

/** Views by robot id, saved on this computer. */
function load(): Record<string, Partial<VideoView>> {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '{}')
    return raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, Partial<VideoView>>) : {}
  } catch {
    return {}
  }
}

/** The camera view of a robot as last left, and a function to change it. Remount for another robot. */
export function useVideoView(robotId: string): [VideoView, (change: Partial<VideoView>) => void] {
  const [view, setView] = useState<VideoView>(() => {
    const saved = load()[robotId]
    return {
      topic: typeof saved?.topic === 'string' ? saved.topic : '',
      turns: saved?.turns === 1 || saved?.turns === 2 || saved?.turns === 3 ? saved.turns : 0,
    }
  })
  const change = useCallback(
    (part: Partial<VideoView>) => {
      const next = { ...view, ...part }
      setView(next)
      localStorage.setItem(STORAGE_KEY, JSON.stringify({ ...load(), [robotId]: next }))
    },
    [robotId, view],
  )
  return [view, change]
}
