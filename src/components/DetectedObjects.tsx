import { useEffect, useMemo, useState } from 'react'
import { Html } from '@react-three/drei/web/Html'
import * as THREE from 'three'
import type { DetectedObject } from '@shared/ipc'
import { cx } from '@/components/ui'
import { useI18n, type MessageKey } from '@/i18n'

/**
 * Objects a robot recognises (`robot.onObjects`): 3D boxes for the point cloud view and an
 * information table under it. Both share one selection: click a box or a row to highlight it.
 */

/** Objects disappear when the robot sends none for this long (detector stopped, link lost). */
const STALE_MS = 1500
/** Moving faster than this (m/s) draws a velocity arrow (length = 1 s of travel). */
const MOVING_M_S = 0.05

/** Labels with a translation (`label.<name>`); others are shown as the robot sent them. */
const KNOWN_LABELS = [
  'unknown',
  'car',
  'truck',
  'bus',
  'trailer',
  'motorcycle',
  'bicycle',
  'pedestrian',
  'animal',
  'hazard',
  'over_drivable',
  'under_drivable',
  'table',
] as const

const LABEL_COLORS: Record<string, string> = {
  pedestrian: '#f472b6',
  car: '#60a5fa',
  truck: '#60a5fa',
  bus: '#60a5fa',
  trailer: '#60a5fa',
  motorcycle: '#a78bfa',
  bicycle: '#a78bfa',
  animal: '#34d399',
  hazard: '#ef4444',
  unknown: '#8b98a9',
}
const OTHER_COLOR = '#2dd4bf'

export function objectColor(label: string) {
  return LABEL_COLORS[label] ?? OTHER_COLOR
}

/** Stable while the robot tracks the object; untracked detections are keyed by position in the list. */
export function objectKey(o: DetectedObject, index: number) {
  return o.id ?? `#${index}`
}

export function useLabel() {
  const { t } = useI18n()
  return (label: string) =>
    (KNOWN_LABELS as readonly string[]).includes(label) ? t(`label.${label}` as MessageKey) : label
}

/** The robot's latest objects; `received` = it has sent some since this view opened. */
export function useObjects(robotId: string) {
  const [state, setState] = useState<{ objects: DetectedObject[]; received: boolean; at: number }>({
    objects: [],
    received: false,
    at: 0,
  })
  useEffect(() => {
    const off = window.amphix.robot.onObjects((frame) => {
      if (frame.robotId === robotId) setState({ objects: frame.objects, received: true, at: performance.now() })
    })
    const timer = setInterval(() => {
      setState((s) => (s.objects.length && performance.now() - s.at > STALE_MS ? { ...s, objects: [] } : s))
    }, 500)
    return () => {
      off()
      clearInterval(timer)
    }
  }, [robotId])
  return state
}

// ------------------------------------------------------------------ 3D

/** One object, drawn in the robot frame (z up): outline, translucent body, label, velocity arrow. */
function ObjectBox({
  object: o,
  selected,
  onSelect,
}: {
  object: DetectedObject
  selected: boolean
  onSelect(): void
}) {
  const label = useLabel()
  const color = objectColor(o.label)
  const [l, w, h] = o.size.map((v) => Math.max(v, 0.05))
  const cylinder = o.shape === 'cylinder'
  const body = useMemo(() => {
    if (!cylinder) return new THREE.BoxGeometry(l, w, h)
    // Cylinders stand along y in three.js: turn them up the robot's z.
    const g = new THREE.CylinderGeometry(l / 2, l / 2, h, 32)
    g.rotateX(Math.PI / 2)
    return g
  }, [cylinder, l, w, h])
  // Rims only for cylinders: their side faces meet at small angles.
  const edges = useMemo(() => new THREE.EdgesGeometry(body, cylinder ? 30 : 1), [body, cylinder])
  useEffect(
    () => () => {
      body.dispose()
      edges.dispose()
    },
    [body, edges],
  )
  const arrow = useMemo(() => {
    if (!o.speed || o.speed < MOVING_M_S) return undefined
    return new THREE.ArrowHelper(new THREE.Vector3(1, 0, 0), new THREE.Vector3(0, 0, 0.02 - h / 2), o.speed, color, 0.12, 0.08)
  }, [o.speed, h, color])
  useEffect(() => () => arrow?.dispose(), [arrow])

  return (
    <group position={[o.x, o.y, o.z]} rotation={[0, 0, o.yaw]}>
      <lineSegments geometry={edges}>
        <lineBasicMaterial color={selected ? '#ffffff' : color} />
      </lineSegments>
      <mesh
        geometry={body}
        onClick={(e) => {
          e.stopPropagation()
          onSelect()
        }}
      >
        <meshBasicMaterial color={color} transparent opacity={selected ? 0.35 : 0.12} depthWrite={false} />
      </mesh>
      {arrow && <primitive object={arrow} />}
      <Html position={[0, 0, h / 2 + 0.12]} center zIndexRange={[10, 0]}>
        <button
          type='button'
          onClick={onSelect}
          className={cx(
            'whitespace-nowrap rounded px-1.5 py-0.5 font-mono text-[10px] font-semibold text-ink-950',
            selected && 'ring-2 ring-white',
          )}
          style={{ background: color }}
        >
          {label(o.label)} {Math.round(o.confidence * 100)}%
        </button>
      </Html>
    </group>
  )
}

/** Every object; place inside the robot-frame group. */
export function ObjectBoxes({
  objects,
  selected,
  onSelect,
}: {
  objects: DetectedObject[]
  selected?: string
  onSelect(key: string): void
}) {
  return (
    <>
      {objects.map((o, i) => {
        const key = objectKey(o, i)
        return <ObjectBox key={key} object={o} selected={key === selected} onSelect={() => onSelect(key)} />
      })}
    </>
  )
}

// ------------------------------------------------------------------ table

const m = (v: number) => v.toFixed(2)

export function ObjectList({
  objects,
  received,
  selected,
  onSelect,
}: {
  objects: DetectedObject[]
  received: boolean
  selected?: string
  onSelect(key: string | undefined): void
}) {
  const { t } = useI18n()
  const label = useLabel()
  if (!objects.length) {
    return <p className='py-2 text-sm text-ink-400'>{t(received ? 'objects.none' : 'objects.waiting')}</p>
  }
  return (
    <div className='overflow-x-auto'>
      <table className='w-full text-left text-sm'>
        <thead className='text-[11px] uppercase tracking-[0.14em] text-ink-400'>
          <tr>
            <th className='pb-2 font-semibold'>{t('objects.col.object')}</th>
            <th className='pb-2 font-semibold'>{t('objects.col.confidence')}</th>
            <th className='pb-2 font-semibold'>{t('objects.col.distance')}</th>
            <th className='pb-2 font-semibold'>{t('objects.col.position')}</th>
            <th className='pb-2 font-semibold'>{t('objects.col.size')}</th>
            <th className='pb-2 font-semibold'>{t('objects.col.heading')}</th>
            <th className='pb-2 font-semibold'>{t('objects.col.speed')}</th>
          </tr>
        </thead>
        <tbody className='divide-y divide-ink-800 font-mono text-xs'>
          {objects.map((o, i) => {
            const key = objectKey(o, i)
            const active = key === selected
            return (
              <tr
                key={key}
                onClick={() => onSelect(active ? undefined : key)}
                aria-selected={active}
                className={cx('cursor-pointer transition', active ? 'bg-ink-800' : 'hover:bg-ink-850')}
              >
                <td className='py-2 pr-3 font-sans text-sm'>
                  <span className='inline-flex items-center gap-2'>
                    <span className='h-2.5 w-2.5 shrink-0 rounded-sm' style={{ background: objectColor(o.label) }} />
                    <span className='font-medium text-ink-50'>{label(o.label)}</span>
                    {o.id && (
                      <span className='font-mono text-[11px] text-ink-600' title={o.id}>
                        {o.id.slice(0, 8)}
                      </span>
                    )}
                  </span>
                </td>
                <td className='py-2 pr-3'>{Math.round(o.confidence * 100)}%</td>
                <td className='py-2 pr-3'>{m(Math.hypot(o.x, o.y))} m</td>
                <td className='py-2 pr-3 text-ink-200'>
                  {m(o.x)}, {m(o.y)}, {m(o.z)}
                </td>
                <td className='py-2 pr-3 text-ink-200'>{o.size.map(m).join(' × ')} m</td>
                <td className='py-2 pr-3'>{Math.round((o.yaw * 180) / Math.PI)}°</td>
                <td className='py-2'>{o.speed === undefined ? '—' : `${o.speed.toFixed(2)} m/s`}</td>
              </tr>
            )
          })}
        </tbody>
      </table>
    </div>
  )
}
