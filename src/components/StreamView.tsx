import { useEffect, useRef } from 'react'
import type { Camera } from '@/state/cameras'

/** What a player reports to its tile. */
export type StreamState = { phase: 'connecting' } | { phase: 'live' } | { phase: 'error'; message?: string }

type OnState = (state: StreamState) => void

/** Plays one camera. Remount it (change its `key`) to reconnect. */
export function StreamView({ camera, label, onState }: { camera: Camera; label: string; onState: OnState }) {
  switch (camera.kind) {
    case 'whep':
      return <WhepPlayer url={camera.url} onState={onState} />
    case 'mjpeg':
      return <MjpegPlayer url={camera.url} alt={camera.name} onState={onState} />
    case 'video':
      return <NativeVideo url={camera.url} onState={onState} />
    case 'test':
      return <TestPattern label={label} onState={onState} />
  }
}

const fill = 'h-full w-full object-contain'

// ------------------------------------------------------------------ WHEP (WebRTC)

/** How long to wait for ICE candidates before sending the offer anyway. */
const ICE_GATHER_TIMEOUT_MS = 2000

function waitForIceGathering(pc: RTCPeerConnection) {
  if (pc.iceGatheringState === 'complete') return Promise.resolve()
  return new Promise<void>((resolve) => {
    const done = () => {
      pc.removeEventListener('icegatheringstatechange', check)
      clearTimeout(timer)
      resolve()
    }
    const check = () => pc.iceGatheringState === 'complete' && done()
    const timer = setTimeout(done, ICE_GATHER_TIMEOUT_MS)
    pc.addEventListener('icegatheringstatechange', check)
  })
}

/**
 * WebRTC-HTTP Egress Protocol (RFC 9725): POST an SDP offer, get the answer back.
 * The offer carries all ICE candidates (no trickle), which every WHEP server accepts.
 */
function WhepPlayer({ url, onState }: { url: string; onState: OnState }) {
  const video = useRef<HTMLVideoElement>(null)

  useEffect(() => {
    let closed = false
    let session: string | undefined
    const pc = new RTCPeerConnection()
    const stream = new MediaStream()
    pc.addTransceiver('video', { direction: 'recvonly' })
    pc.addTransceiver('audio', { direction: 'recvonly' })
    pc.ontrack = (e) => {
      stream.addTrack(e.track)
      if (video.current && video.current.srcObject !== stream) video.current.srcObject = stream
    }
    pc.onconnectionstatechange = () => {
      if (closed) return
      if (pc.connectionState === 'connected') onState({ phase: 'live' })
      else if (pc.connectionState === 'failed') onState({ phase: 'error', message: 'ICE failed' })
      else if (pc.connectionState === 'disconnected') onState({ phase: 'connecting' })
    }

    const start = async () => {
      onState({ phase: 'connecting' })
      await pc.setLocalDescription(await pc.createOffer())
      await waitForIceGathering(pc)
      const response = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/sdp' },
        body: pc.localDescription!.sdp,
      })
      if (!response.ok) throw new Error(`${response.status} ${response.statusText}`.trim())
      const location = response.headers.get('Location')
      if (location) session = new URL(location, url).href
      const answer = await response.text()
      if (closed) return
      await pc.setRemoteDescription({ type: 'answer', sdp: answer })
    }
    start().catch((err: Error) => !closed && onState({ phase: 'error', message: err.message }))

    return () => {
      closed = true
      pc.close()
      // Let the server free the session now rather than when it times out.
      if (session) void fetch(session, { method: 'DELETE' }).catch(() => {})
    }
  }, [url, onState])

  return <video ref={video} autoPlay muted playsInline className={fill} />
}

// ------------------------------------------------------------------ MJPEG / image

function MjpegPlayer({ url, alt, onState }: { url: string; alt: string; onState: OnState }) {
  useEffect(() => onState({ phase: 'connecting' }), [url, onState])
  return (
    <img
      src={url}
      alt={alt}
      className={fill}
      // An MJPEG stream fires `load` with its first frame.
      onLoad={() => onState({ phase: 'live' })}
      onError={() => onState({ phase: 'error' })}
    />
  )
}

// ------------------------------------------------------------------ native <video>

function NativeVideo({ url, onState }: { url: string; onState: OnState }) {
  useEffect(() => onState({ phase: 'connecting' }), [url, onState])
  return (
    <video
      src={url}
      autoPlay
      muted
      loop
      playsInline
      className={fill}
      onPlaying={() => onState({ phase: 'live' })}
      onWaiting={() => onState({ phase: 'connecting' })}
      onError={(e) => onState({ phase: 'error', message: e.currentTarget.error?.message || undefined })}
    />
  )
}

// ------------------------------------------------------------------ test pattern

const BARS = ['#c0c0c0', '#c0c000', '#00c0c0', '#00c000', '#c000c0', '#c00000', '#0000c0']
const WIDTH = 1280
const HEIGHT = 720

/** SMPTE-style colour bars with a moving marker and a clock, like GStreamer's videotestsrc. */
function TestPattern({ label, onState }: { label: string; onState: OnState }) {
  const canvas = useRef<HTMLCanvasElement>(null)

  useEffect(() => {
    const ctx = canvas.current?.getContext('2d')
    if (!ctx) return
    onState({ phase: 'live' })
    let frame = 0
    const start = performance.now()
    const draw = (now: number) => {
      const t = (now - start) / 1000
      const barW = WIDTH / BARS.length
      BARS.forEach((c, i) => {
        ctx.fillStyle = c
        ctx.fillRect(i * barW, 0, barW + 1, HEIGHT * 0.75)
      })
      ctx.fillStyle = '#10161d'
      ctx.fillRect(0, HEIGHT * 0.75, WIDTH, HEIGHT * 0.25)
      // A box sweeping across shows that frames are moving.
      const x = ((t * 240) % (WIDTH + 120)) - 120
      ctx.fillStyle = '#f59e0b'
      ctx.fillRect(x, HEIGHT * 0.8, 120, HEIGHT * 0.15)
      ctx.fillStyle = '#f1f4f8'
      ctx.font = '600 36px ui-monospace, monospace'
      ctx.textBaseline = 'middle'
      ctx.fillText(label, 32, HEIGHT * 0.875)
      const clock = new Date().toLocaleTimeString(undefined, { hour12: false }) + `.${String(Math.floor((now % 1000) / 10)).padStart(2, '0')}`
      ctx.textAlign = 'right'
      ctx.fillText(clock, WIDTH - 32, HEIGHT * 0.875)
      ctx.textAlign = 'left'
      frame = requestAnimationFrame(draw)
    }
    frame = requestAnimationFrame(draw)
    return () => cancelAnimationFrame(frame)
  }, [label, onState])

  return <canvas ref={canvas} width={WIDTH} height={HEIGHT} className={fill} />
}
