import { useEffect, useRef, type ReactNode, type RefObject } from 'react'
import { useFrame, useThree } from '@react-three/fiber'
import type * as THREE from 'three'

/**
 * A virtual twin of the simulated 6-DOF arm (AX-6): a simple kinematic chain whose joints
 * follow the robot's telemetry (`robot.onTelemetry`, degrees, in `jointNames` order:
 * base, shoulder, elbow, wrist_1, wrist_2, wrist_3). At the zero pose it stands upright.
 *
 * Built in scene coordinates (y up, robot forward = +x); pitch joints turn about z, so the arm
 * leans forward / back. Joints ease toward each telemetry frame, so 20 Hz data moves smoothly.
 */

const DEG = Math.PI / 180
/** How fast the shown pose catches up with telemetry (1/s). */
const FOLLOW_RATE = 18

type Axis = 'x' | 'y' | 'z'
/** Rotation axis of each joint, in order. */
const AXES: Axis[] = ['y', 'z', 'z', 'z', 'x', 'y']

const LINK = '#cdd5df'
const JOINT = '#f59e0b'
const DARK = '#384658'

function Mat({ color, metal = 0.35 }: { color: string; metal?: number }) {
  return <meshStandardMaterial color={color} metalness={metal} roughness={0.45} />
}

/** Upright cylinder centred at `y`. */
function Rod({ r, h, y, color = LINK }: { r: number; h: number; y: number; color?: string }) {
  return (
    <mesh position={[0, y, 0]}>
      <cylinderGeometry args={[r, r, h, 32]} />
      <Mat color={color} />
    </mesh>
  )
}

/** A joint housing: a short drum lying along `axis`. */
function Drum({ r, len, y = 0, axis }: { r: number; len: number; y?: number; axis: Axis }) {
  const rotation: [number, number, number] = axis === 'z' ? [Math.PI / 2, 0, 0] : axis === 'x' ? [0, 0, Math.PI / 2] : [0, 0, 0]
  return (
    <mesh position={[0, y, 0]} rotation={rotation}>
      <cylinderGeometry args={[r, r, len, 32]} />
      <Mat color={JOINT} metal={0.2} />
    </mesh>
  )
}

type Joints = RefObject<(THREE.Group | null)[]>

/** Joint `i`: a group at `y` (in its parent) that turns about its axis. */
function J({ i, y, joints, children }: { i: number; y: number; joints: Joints; children: ReactNode }) {
  return (
    <group position={[0, y, 0]} ref={(g) => void (joints.current[i] = g)}>
      {children}
    </group>
  )
}

export function ArmModel({ robotId }: { robotId: string }) {
  const invalidate = useThree((s) => s.invalidate)
  const joints = useRef<(THREE.Group | null)[]>([])
  const target = useRef<number[]>(AXES.map(() => 0))

  useEffect(
    () =>
      window.amphix.robot.onTelemetry((frame) => {
        if (frame.robotId !== robotId) return
        frame.joints.forEach((q, i) => {
          if (i < AXES.length && q !== null) target.current[i] = q * DEG
        })
        invalidate()
      }),
    [robotId, invalidate],
  )

  useFrame((_, dt) => {
    const k = Math.min(1, dt * FOLLOW_RATE)
    let moving = false
    joints.current.forEach((joint, i) => {
      if (!joint) return
      const axis = AXES[i]
      const diff = target.current[i] - joint.rotation[axis]
      if (Math.abs(diff) > 1e-4) {
        joint.rotation[axis] += diff * k
        moving = true
      } else {
        joint.rotation[axis] = target.current[i]
      }
    })
    // The canvas renders on demand: keep asking for frames until the pose has caught up.
    if (moving) invalidate()
  })

  return (
    <group>
      {/* Pedestal */}
      <Rod r={0.13} h={0.03} y={0.015} color={DARK} />
      <Rod r={0.1} h={0.12} y={0.09} />
      <J joints={joints} i={0} y={0.15}>
        <Rod r={0.075} h={0.12} y={0.04} color={DARK} />
        <J joints={joints} i={1} y={0.14}>
          <Drum r={0.075} len={0.17} axis='z' />
          <Rod r={0.05} h={0.42} y={0.21} />
          <J joints={joints} i={2} y={0.42}>
            <Drum r={0.06} len={0.14} axis='z' />
            <Rod r={0.04} h={0.36} y={0.18} />
            <J joints={joints} i={3} y={0.36}>
              <Drum r={0.045} len={0.11} axis='z' />
              <Rod r={0.038} h={0.1} y={0.05} color={DARK} />
              <J joints={joints} i={4} y={0.1}>
                <Drum r={0.042} len={0.1} axis='x' />
                <Rod r={0.035} h={0.08} y={0.04} color={DARK} />
                <J joints={joints} i={5} y={0.08}>
                  {/* Tool flange and a two-finger gripper */}
                  <Rod r={0.04} h={0.025} y={0.0125} color={JOINT} />
                  <mesh position={[0, 0.04, 0]}>
                    <boxGeometry args={[0.1, 0.03, 0.04]} />
                    <Mat color={DARK} />
                  </mesh>
                  {[-0.035, 0.035].map((x) => (
                    <mesh key={x} position={[x, 0.09, 0]}>
                      <boxGeometry args={[0.016, 0.075, 0.03]} />
                      <Mat color={LINK} />
                    </mesh>
                  ))}
                </J>
              </J>
            </J>
          </J>
        </J>
      </J>
    </group>
  )
}
