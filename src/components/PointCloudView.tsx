import { Component, useEffect, useMemo, useRef, useState, type ComponentRef, type ReactNode, type RefObject } from 'react'
import { Canvas, useThree } from '@react-three/fiber'
// Deep imports: drei's index pulls in every helper, some of which start blob workers (blocked by our CSP).
import { OrbitControls } from '@react-three/drei/core/OrbitControls'
import { Html } from '@react-three/drei/web/Html'
import * as THREE from 'three'
import type { DetectedObject, PointCloudFrame } from '@shared/ipc'
import { ArmModel } from '@/components/ArmModel'
import { ObjectBoxes, ObjectList, useObjects } from '@/components/DetectedObjects'
import { LayerPanel, ShowSettingsButton, useViewSettings, type Layers } from '@/components/LayerPanel'
import { Button } from '@/components/ui'
import { UrdfModel } from '@/components/UrdfModel'
import { useI18n } from '@/i18n'

/**
 * Live 3D view of a connected robot's surroundings: the point cloud it streams
 * (`robot.onPointCloud`), drawn around the robot at the origin (its own 3D model when it sends one,
 * see `UrdfModel`, else a marker) with range rings every metre,
 * the objects it recognises (`robot.onObjects`) as labelled boxes, and a table of those objects.
 * A settings column on the left shows and hides those layers.
 *
 * Frames go straight from the push channel into a GPU buffer, never through React state; the
 * canvas renders only when a frame arrives or the camera moves (`frameloop="demand"`).
 *
 * Frames are in the robot's frame (REP 103: x forward, y left, z up). Three.js is y-up, so the
 * cloud sits in a group turned -90° about x: robot (x, y, z) -> scene (x, z, -y).
 */

/** Rings and labels when no frame has said how far the robot sees. */
const DEFAULT_RANGE_M = 5
/** Point colour runs blue (floor) -> red (this height and above), in metres. */
const COLOR_Z_MIN = -0.1
const COLOR_Z_MAX = 2.5
/** Point size in metres, about the voxel size a robot downsamples to. */
const POINT_SIZE_M = 0.045
/** The robot "sends no cloud" after this long without one; also the window the rate is measured over. */
const STALE_MS = 2000
/** Frames larger than this are cut: a cropped, downsampled cloud is far smaller. */
const MAX_POINTS = 1 << 20

const ROBOT_TO_SCENE: [number, number, number] = [-Math.PI / 2, 0, 0]

/** 256 colours along the height ramp, linear RGB bytes. */
const HEIGHT_LUT = (() => {
  const lut = new Uint8Array(256 * 3)
  const c = new THREE.Color()
  for (let i = 0; i < 256; i++) {
    c.setHSL(0.64 * (1 - i / 255), 0.85, 0.55)
    lut[i * 3] = Math.round(c.r * 255)
    lut[i * 3 + 1] = Math.round(c.g * 255)
    lut[i * 3 + 2] = Math.round(c.b * 255)
  }
  return lut
})()

interface CloudStats {
  count: number
  /** `performance.now()` of the frames of the last `STALE_MS` */
  arrivals: number[]
  range: number
}

/** A growable GPU point buffer: int16 positions (the wire format, scaled by the object) + colours. */
class CloudBuffer {
  readonly points: THREE.Points<THREE.BufferGeometry, THREE.PointsMaterial>
  private capacity = 0

  constructor() {
    const material = new THREE.PointsMaterial({ size: POINT_SIZE_M, vertexColors: true, sizeAttenuation: true })
    this.points = new THREE.Points(new THREE.BufferGeometry(), material)
    // The bounding sphere is never recomputed for streamed data; culling would hide the cloud.
    this.points.frustumCulled = false
    this.ensure(1 << 16)
  }

  private ensure(count: number) {
    if (count <= this.capacity) return
    let capacity = Math.max(this.capacity, 1 << 16)
    while (capacity < count) capacity *= 2
    const geometry = new THREE.BufferGeometry()
    const position = new THREE.BufferAttribute(new Int16Array(capacity * 3), 3).setUsage(THREE.DynamicDrawUsage)
    const color = new THREE.BufferAttribute(new Uint8Array(capacity * 3), 3, true).setUsage(THREE.DynamicDrawUsage)
    geometry.setAttribute('position', position)
    geometry.setAttribute('color', color)
    geometry.setDrawRange(0, 0)
    this.points.geometry.dispose()
    this.points.geometry = geometry
    this.capacity = capacity
  }

  apply(frame: PointCloudFrame) {
    const count = Math.min(frame.count, MAX_POINTS, Math.floor(frame.points.byteLength / 6))
    this.ensure(count)
    const { points: bytes, scale } = frame
    // Little-endian int16 on the wire, viewed as-is: every platform Forge runs on is little-endian.
    const xyz =
      bytes.byteOffset % 2 === 0
        ? new Int16Array(bytes.buffer, bytes.byteOffset, count * 3)
        : new Int16Array(bytes.slice(0, count * 6).buffer)
    const geometry = this.points.geometry
    const position = geometry.getAttribute('position') as THREE.BufferAttribute
    const color = geometry.getAttribute('color') as THREE.BufferAttribute
    ;(position.array as Int16Array).set(xyz)
    const rgb = color.array as Uint8Array
    const zToLut = 255 / ((COLOR_Z_MAX - COLOR_Z_MIN) / scale)
    const zMin = COLOR_Z_MIN / scale
    for (let i = 0; i < count; i++) {
      const k = Math.max(0, Math.min(255, Math.round((xyz[i * 3 + 2] - zMin) * zToLut))) * 3
      rgb[i * 3] = HEIGHT_LUT[k]
      rgb[i * 3 + 1] = HEIGHT_LUT[k + 1]
      rgb[i * 3 + 2] = HEIGHT_LUT[k + 2]
    }
    for (const attribute of [position, color]) {
      attribute.clearUpdateRanges()
      attribute.addUpdateRange(0, count * 3)
      attribute.needsUpdate = true
    }
    geometry.setDrawRange(0, count)
    this.points.scale.setScalar(scale)
  }

  clear() {
    this.points.geometry.setDrawRange(0, 0)
  }

  dispose() {
    this.points.geometry.dispose()
    this.points.material.dispose()
  }
}

/**
 * Feeds the robot's frames into the buffer; lives inside the canvas to reach `invalidate`.
 * Hidden, it still takes frames (the stats stay live and showing it again is instant) but no longer redraws for them.
 */
function Cloud({
  robotId,
  stats,
  onRange,
  visible,
}: {
  robotId: string
  stats: RefObject<CloudStats>
  onRange(range: number): void
  visible: boolean
}) {
  const invalidate = useThree((s) => s.invalidate)
  const buffer = useMemo(() => new CloudBuffer(), [])
  const shown = useRef(visible)
  shown.current = visible

  useEffect(() => {
    const off = window.amphix.robot.onPointCloud((frame) => {
      if (frame.robotId !== robotId) return
      buffer.apply(frame)
      const s = stats.current
      const now = performance.now()
      s.arrivals.push(now)
      while (s.arrivals[0] < now - STALE_MS) s.arrivals.shift()
      s.count = frame.count
      if (frame.range !== s.range) {
        s.range = frame.range
        onRange(frame.range)
      }
      if (shown.current) invalidate()
    })
    return () => {
      off()
      buffer.clear()
    }
  }, [robotId, buffer, stats, onRange, invalidate])

  useEffect(() => () => buffer.dispose(), [buffer])

  return (
    <group rotation={ROBOT_TO_SCENE}>
      <primitive object={buffer.points} visible={visible} />
      {/* Robot frame axes, RViz colours: x red (forward), y green (left), z blue (up). */}
      <axesHelper args={[0.6]} />
    </group>
  )
}

/** A robot without a 3D model, at the origin, nose along +x (forward). */
function RobotMarker() {
  return (
    <group>
      <mesh position={[0, 0.02, 0]}>
        <cylinderGeometry args={[0.22, 0.22, 0.04, 32]} />
        <meshBasicMaterial color='#f59e0b' transparent opacity={0.85} />
      </mesh>
      <mesh position={[0.32, 0.02, 0]} rotation={[0, 0, -Math.PI / 2]}>
        <coneGeometry args={[0.07, 0.18, 16]} />
        <meshBasicMaterial color='#fbbf24' />
      </mesh>
    </group>
  )
}

/** Range rings every metre out to `range`, with distance labels on the robot's right. */
function RangeRings({ range }: { range: number }) {
  const rings = Math.max(1, Math.round(range))
  const grid = useMemo(() => new THREE.PolarGridHelper(range, 8, rings, 96, '#384658', '#263140'), [range, rings])
  useEffect(() => () => grid.dispose(), [grid])
  return (
    <>
      <primitive object={grid} />
      {Array.from({ length: rings }, (_, i) => {
        const r = ((i + 1) * range) / rings
        return (
          // Robot -y (right) is scene +z.
          <Html key={i} position={[0, 0, r]} center zIndexRange={[10, 0]}>
            <span className='pointer-events-none select-none whitespace-nowrap font-mono text-[10px] text-ink-400'>{Number(r.toFixed(1))} m</span>
          </Html>
        )
      })}
    </>
  )
}

/** Without it, a failed WebGL context (no GPU, remote desktop, locked-down browser) blanks the whole app. */
class WebGLBoundary extends Component<{ fallback: (message: string) => ReactNode; children: ReactNode }, { error?: Error }> {
  state: { error?: Error } = {}

  static getDerivedStateFromError(error: Error) {
    return { error }
  }

  render() {
    return this.state.error ? this.props.fallback(this.state.error.message) : this.props.children
  }
}

/** Point count, rate and range, refreshed twice a second (not per frame). */
function useStatsSnapshot(stats: RefObject<CloudStats>) {
  const [snapshot, setSnapshot] = useState({ count: 0, hz: 0, range: DEFAULT_RANGE_M, stale: true })
  useEffect(() => {
    const timer = setInterval(() => {
      const { count, arrivals, range } = stats.current
      const first = arrivals[0]
      const last = arrivals[arrivals.length - 1]
      const stale = last === undefined || performance.now() - last > STALE_MS
      const hz = arrivals.length > 1 ? ((arrivals.length - 1) * 1000) / (last - first) : 0
      setSnapshot({ count, hz, range, stale })
    }, 500)
    return () => clearInterval(timer)
  }, [stats])
  return snapshot
}

interface RobotProps {
  robotId: string
  /** Draw the simulated arm's virtual twin, posed by its telemetry. */
  arm?: boolean
  /** `descriptor.modelRev`: draw the robot's own 3D model, posed by its telemetry. */
  modelRev?: string
  jointNames: string[]
}

export default function PointCloudView({ robotId, arm = false, modelRev, jointNames }: RobotProps) {
  const { t } = useI18n()
  const { objects, received } = useObjects(robotId)
  const [selected, setSelected] = useState<string>()
  const view = useViewSettings()
  return (
    <div className='flex flex-col gap-3'>
      {/* `isolate`: the labels' and overlays' z-indexes stay inside this box (menus above it win). */}
      <div className='relative isolate flex h-[28rem] overflow-hidden rounded-lg border border-ink-800 bg-ink-950'>
        {view.panelOpen && (
          <LayerPanel
            layers={view.layers}
            onLayer={view.setLayer}
            menuOpen={view.layerMenuOpen}
            onMenuOpen={view.setLayerMenuOpen}
            onHide={() => view.setPanelOpen(false)}
          />
        )}
        <div className='relative min-w-0 flex-1'>
          <WebGLBoundary
            fallback={(message) => (
              <div className='grid h-full place-items-center px-6 text-center text-sm text-ink-400'>
                <div className='flex max-w-md flex-col gap-1'>
                  <span className='font-semibold text-ink-200'>{t('cloud.unavailable')}</span>
                  <span className='text-xs text-ink-600'>{message}</span>
                </div>
              </div>
            )}
          >
            <Viewer
              robotId={robotId}
              arm={arm}
              modelRev={modelRev}
              jointNames={jointNames}
              layers={view.layers}
              objects={objects}
              selected={selected}
              onSelect={setSelected}
              onShowSettings={view.panelOpen ? undefined : () => view.setPanelOpen(true)}
            />
          </WebGLBoundary>
        </div>
      </div>
      <section>
        <h3 className='mb-1 text-[11px] font-semibold uppercase tracking-[0.14em] text-ink-400'>
          {t('objects.title')}
          {objects.length > 0 && (
            <span className='ml-2 font-normal normal-case tracking-normal text-ink-600'>
              {t('objects.count', { count: objects.length })}
            </span>
          )}
        </h3>
        <ObjectList objects={objects} received={received} selected={selected} onSelect={setSelected} />
      </section>
    </div>
  )
}

function Viewer({
  robotId,
  arm,
  modelRev,
  jointNames,
  layers,
  objects,
  selected,
  onSelect,
  onShowSettings,
}: RobotProps & {
  layers: Layers
  objects: DetectedObject[]
  selected?: string
  onSelect(key: string | undefined): void
  /** Set while the settings column is hidden: draws the button that opens it again. */
  onShowSettings?: () => void
}) {
  const { t } = useI18n()
  const stats = useRef<CloudStats>({ count: 0, arrivals: [], range: DEFAULT_RANGE_M })
  const [range, setRange] = useState(DEFAULT_RANGE_M)
  const controls = useRef<ComponentRef<typeof OrbitControls>>(null)
  const snapshot = useStatsSnapshot(stats)

  return (
    <>
      <Canvas
        frameloop='demand'
        dpr={[1, 2]}
        // Behind and above the robot, looking forward; closer in (from its right) when there is an arm to see.
        camera={{ position: arm ? [-2.7, 2.1, 1.7] : [-5.5, 4.5, -2.5], fov: 50, near: 0.05, far: 200 }}
        onPointerMissed={() => onSelect(undefined)}
      >
        <color attach='background' args={['#0b0f14']} />
        <RangeRings range={range} />
        <group visible={layers.robotModel}>
          {arm ? (
            <>
              <ambientLight intensity={0.6} />
              <directionalLight position={[-3, 6, -2]} intensity={2.2} />
              <directionalLight position={[4, 3, 3]} intensity={0.6} />
              <ArmModel robotId={robotId} />
            </>
          ) : modelRev ? (
            <UrdfModel robotId={robotId} rev={modelRev} jointNames={jointNames} rotation={ROBOT_TO_SCENE} fallback={<RobotMarker />} />
          ) : (
            <RobotMarker />
          )}
        </group>
        <Cloud robotId={robotId} stats={stats} onRange={setRange} visible={layers.pointCloud} />
        {/* Unmounted rather than hidden: the boxes' labels are HTML, which `visible` would not hide. */}
        {layers.objects && (
          <group rotation={ROBOT_TO_SCENE}>
            <ObjectBoxes objects={objects} selected={selected} onSelect={onSelect} />
          </group>
        )}
        <OrbitControls ref={controls} makeDefault enableDamping={false} maxDistance={40} />
      </Canvas>

      <div className='pointer-events-none absolute inset-x-3 top-3 z-20 flex items-start justify-between gap-3'>
        <div className='flex min-w-0 items-start gap-2'>
          {onShowSettings && <ShowSettingsButton onClick={onShowSettings} />}
          <div className='rounded-md bg-ink-950/80 px-2 py-1 font-mono text-[11px] text-ink-200'>
            {snapshot.stale ? (
              <span className='text-ink-400'>—</span>
            ) : (
              <>
                {t('cloud.points', { count: snapshot.count.toLocaleString() })} · {snapshot.hz.toFixed(1)} Hz ·{' '}
                {t('cloud.range', { range: Number(snapshot.range.toFixed(1)) })}
                {objects.length > 0 && <> · {t('objects.count', { count: objects.length })}</>}
              </>
            )}
          </div>
        </div>
        <Button variant='ghost' className='pointer-events-auto bg-ink-950/80 px-2 py-1 text-xs' onClick={() => controls.current?.reset()}>
          {t('cloud.resetView')}
        </Button>
      </div>

      {snapshot.stale && (
        <div className='pointer-events-none absolute inset-x-0 bottom-12 z-20 flex justify-center px-6'>
          <p className='max-w-md rounded-md bg-ink-950/85 px-3 py-2 text-center text-xs text-ink-400'>{t('cloud.waiting')}</p>
        </div>
      )}
      <div className='pointer-events-none absolute bottom-2 left-3 z-20 text-[11px] text-ink-600'>{t('cloud.hint')}</div>
    </>
  )
}
