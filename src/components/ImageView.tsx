import { useEffect, useRef, useState, type RefObject } from 'react'
import { IMAGE_WATCH_PERIOD_MS, type ImageFrame } from '@shared/ipc'

/** Without a new image for this long, the picture shown is marked as old. */
const STALE_MS = 3000
/** The frame rate is measured over this long, and the state refreshed at this rate. */
const RATE_WINDOW_MS = 2000
const REFRESH_MS = 500

export interface ImageState {
  /** `waiting`: nothing came yet; `stale`: the images stopped coming; `error`: see `message` */
  phase: 'waiting' | 'live' | 'stale' | 'error'
  message?: string
  /** Of the ROS image; 0 = no image yet */
  width: number
  height: number
  encoding: string
  fps: number
}

export const NO_IMAGE: ImageState = { phase: 'waiting', width: 0, height: 0, encoding: '', fps: 0 }

/**
 * Shows an image topic of a connected robot on `canvas`, turned by `turns` quarter turns clockwise.
 * The topic is sent only while this is mounted. Pictures go straight to the canvas, never through
 * React state; when they come faster than they decode, the ones in between are skipped.
 */
export function ImageView({
  canvas,
  robotId,
  topic,
  turns,
  onState,
}: {
  canvas: RefObject<HTMLCanvasElement | null>
  robotId: string
  topic: string
  turns: number
  onState(state: ImageState): void
}) {
  const [picture, setPicture] = useState<{ draw(turns: number): void }>()
  const turned = useRef(turns)
  turned.current = turns

  // Turn the picture that is there; the next may be long in coming.
  useEffect(() => picture?.draw(turns), [picture, turns])

  useEffect(() => {
    const viewer = `view-${Math.random().toString(36).slice(2)}`
    let closed = false
    let bitmap: ImageBitmap | undefined
    let decoding = false
    let next: ImageFrame | undefined
    let last: ImageFrame | undefined
    let failed: string | undefined
    let arrivals: number[] = []

    // ---- ask for the topic, again and again (see `watchImage`)
    const watch = () => void window.amphix.robot.watchImage(viewer, robotId, topic).catch(() => {})
    const onVisible = () => document.visibilityState === 'visible' && watch()
    watch()
    const watchTimer = setInterval(watch, IMAGE_WATCH_PERIOD_MS)
    // Browsers slow the timers of hidden tabs down until the watch lapses.
    document.addEventListener('visibilitychange', onVisible)

    // ---- draw
    const draw = (quarter: number) => {
      const ctx = canvas.current?.getContext('2d')
      if (!ctx || !bitmap) return
      const { width, height } = bitmap
      const [w, h] = quarter % 2 ? [height, width] : [width, height]
      if (ctx.canvas.width !== w) ctx.canvas.width = w
      if (ctx.canvas.height !== h) ctx.canvas.height = h
      ctx.setTransform(1, 0, 0, 1, w / 2, h / 2)
      ctx.rotate((quarter * Math.PI) / 2)
      ctx.drawImage(bitmap, -width / 2, -height / 2)
    }
    setPicture({ draw })

    const show = async (frame: ImageFrame) => {
      decoding = true
      try {
        const decoded = await createImageBitmap(new Blob([frame.data as Uint8Array<ArrayBuffer>], { type: frame.mime }))
        if (closed) return decoded.close()
        bitmap?.close()
        bitmap = decoded
        failed = undefined
        draw(turned.current)
      } catch (err) {
        failed = (err as Error).message
      } finally {
        decoding = false
      }
      const waiting = next
      next = undefined
      if (waiting && !closed) void show(waiting)
    }

    const offImage = window.amphix.robot.onImage((frame) => {
      if (frame.robotId !== robotId || frame.topic !== topic) return
      const first = !last
      last = frame
      arrivals.push(performance.now())
      if (frame.error !== undefined) failed = frame.error
      else if (decoding) next = frame
      else void show(frame)
      if (first) report()
    })

    // ---- report
    const report = () => {
      const now = performance.now()
      const latest = arrivals.at(-1)
      arrivals = arrivals.filter((t) => now - t < RATE_WINDOW_MS || t === latest)
      const recent = arrivals.filter((t) => now - t < RATE_WINDOW_MS)
      const span = recent.length > 1 ? recent[recent.length - 1] - recent[0] : 0
      const phase = latest === undefined ? 'waiting' : failed !== undefined ? 'error' : now - latest > STALE_MS ? 'stale' : 'live'
      onState({
        phase,
        message: failed,
        width: last?.width || bitmap?.width || 0,
        height: last?.height || bitmap?.height || 0,
        encoding: last?.encoding ?? '',
        fps: span > 0 ? ((recent.length - 1) * 1000) / span : 0,
      })
    }
    report()
    const reportTimer = setInterval(report, REFRESH_MS)

    return () => {
      closed = true
      offImage()
      clearInterval(watchTimer)
      clearInterval(reportTimer)
      document.removeEventListener('visibilitychange', onVisible)
      void window.amphix.robot.watchImage(viewer, robotId).catch(() => {})
      setPicture(undefined)
      bitmap?.close()
      bitmap = undefined
    }
  }, [canvas, robotId, topic, onState])

  return <canvas ref={canvas} className='h-full w-full object-contain' />
}
