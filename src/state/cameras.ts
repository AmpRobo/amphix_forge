import { useCallback, useEffect, useState } from 'react'

/**
 * How a camera is played:
 * - `whep`:  WebRTC over WHEP (MediaMTX, go2rtc, GStreamer whepsink…): low latency
 * - `mjpeg`: an HTTP MJPEG stream or still image, e.g. ROS `web_video_server`
 * - `video`: a file or stream the browser plays natively (MP4, WebM)
 * - `test`:  a generated test pattern, to check the page without a camera
 */
export type CameraKind = 'whep' | 'mjpeg' | 'video' | 'test'

export const CAMERA_KINDS: CameraKind[] = ['whep', 'mjpeg', 'video', 'test']

export interface Camera {
  id: string
  name: string
  kind: CameraKind
  /** Unused for `test`. */
  url: string
}

/** Cameras per robot id, saved on this computer (they are not part of the robot's descriptor). */
type CameraMap = Record<string, Camera[]>

const STORAGE_KEY = 'amphix.video.cameras'
const CHANGED = 'amphix:cameras-changed'

function isCamera(value: unknown): value is Camera {
  const c = value as Camera
  return (
    !!c &&
    typeof c.id === 'string' &&
    typeof c.name === 'string' &&
    typeof c.url === 'string' &&
    CAMERA_KINDS.includes(c.kind)
  )
}

function load(): CameraMap {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '{}')
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
    return Object.fromEntries(
      Object.entries(raw).map(([robotId, list]) => [robotId, Array.isArray(list) ? list.filter(isCamera) : []]),
    )
  } catch {
    return {}
  }
}

function save(map: CameraMap) {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(map))
  window.dispatchEvent(new Event(CHANGED))
}

export function newCameraId() {
  return crypto.randomUUID()
}

/** The cameras configured for one robot, and functions to change them. */
export function useCameras(robotId: string | undefined) {
  const [map, setMap] = useState<CameraMap>(load)

  useEffect(() => {
    const reload = () => setMap(load())
    window.addEventListener(CHANGED, reload)
    // Another window or tab of the web build.
    const onStorage = (e: StorageEvent) => e.key === STORAGE_KEY && reload()
    window.addEventListener('storage', onStorage)
    return () => {
      window.removeEventListener(CHANGED, reload)
      window.removeEventListener('storage', onStorage)
    }
  }, [])

  const update = useCallback(
    (change: (list: Camera[]) => Camera[]) => {
      if (!robotId) return
      const next = load()
      next[robotId] = change(next[robotId] ?? [])
      if (next[robotId].length === 0) delete next[robotId]
      save(next)
    },
    [robotId],
  )

  const upsert = useCallback(
    (camera: Camera) =>
      update((list) =>
        list.some((c) => c.id === camera.id) ? list.map((c) => (c.id === camera.id ? camera : c)) : [...list, camera],
      ),
    [update],
  )
  const remove = useCallback((id: string) => update((list) => list.filter((c) => c.id !== id)), [update])

  return { cameras: (robotId && map[robotId]) || [], upsert, remove }
}
