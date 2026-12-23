import { useEffect, useRef, useState, type ReactNode } from 'react'
import { useFrame, useThree } from '@react-three/fiber'
import type { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js'
import * as THREE from 'three'
import type { URDFRobot } from 'urdf-loader'
import { loadRobot, releaseRobot } from '@/components/urdf'

/**
 * A real robot, drawn from the URDF and meshes it sent (`robot.getModel`) and posed by its telemetry
 * (`robot.onTelemetry`, `jointNames` order: degrees, millimetres for prismatic joints).
 *
 * The model is in the robot's frame (z up); `rotation` turns that into scene coordinates.
 * The model's `frame` link, which clouds and objects are relative to, sits at the origin.
 */

const DEG = Math.PI / 180
/** How fast the shown pose catches up with telemetry (1/s). */
const FOLLOW_RATE = 18
/** From where the camera looks at the robot at first: behind, above and to its right (scene axes). */
const VIEW_DIRECTION = new THREE.Vector3(-2.2, 1.7, 2)

interface Props {
  robotId: string
  /** `descriptor.modelRev` */
  rev: string
  jointNames: string[]
  /** Robot frame -> scene. */
  rotation: [number, number, number]
  /** Shown until the model is loaded, or instead of it when it cannot be. */
  fallback: ReactNode
}

export function UrdfModel({ robotId, rev, jointNames, rotation, fallback }: Props) {
  const [robot, setRobot] = useState<URDFRobot>()

  useEffect(() => {
    let current = true
    loadRobot(robotId, rev).then(
      (loaded) => current && setRobot(loaded),
      (err: unknown) => {
        console.error('Could not load the robot model:', err)
        if (current) setRobot(undefined)
      },
    )
    return () => {
      current = false
    }
  }, [robotId, rev])

  if (!robot) return fallback
  return (
    <group rotation={rotation}>
      <PosedRobot key={robot.uuid} robot={robot} robotId={robotId} jointNames={jointNames} />
    </group>
  )
}

function PosedRobot({ robot, robotId, jointNames }: { robot: URDFRobot; robotId: string; jointNames: string[] }) {
  const invalidate = useThree((s) => s.invalidate)
  const group = useRef<THREE.Group>(null)
  /** Joint name -> reported position, rad or m. */
  const target = useRef(new Map<string, number>())
  const names = useRef(jointNames)
  names.current = jointNames
  const posed = useRef(false)
  const lookOnce = useFirstLook()

  useEffect(() => {
    target.current.clear()
    // The object is reused: it may still be in another robot's pose.
    for (const joint of Object.values(robot.joints)) if (joint.jointType !== 'fixed') joint.setJointValue(0)
    invalidate()
    const off = window.amphix.robot.onTelemetry((frame) => {
      if (frame.robotId !== robotId) return
      frame.joints.forEach((q, i) => {
        const name = names.current[i]
        const joint = robot.joints[name]
        if (!joint || q === null) return // no data: keep the last pose
        const value = joint.jointType === 'prismatic' ? q / 1000 : q * DEG
        if (!target.current.has(name)) joint.setJointValue(value) // the first pose, without a swing from zero
        target.current.set(name, value)
      })
      posed.current = true
      invalidate()
    })
    return () => {
      off()
      releaseRobot(robot)
    }
  }, [robot, robotId, invalidate])

  useFrame((_, dt) => {
    const k = Math.min(1, dt * FOLLOW_RATE)
    let moving = false
    for (const [name, goal] of target.current) {
      const joint = robot.joints[name]
      const now = Number(joint.angle)
      // Continuous joints are reported within ±180°: turn the short way across that seam.
      const diff = joint.jointType === 'continuous' ? shortestTurn(goal - now) : goal - now
      if (Math.abs(diff) > 1e-4) {
        joint.setJointValue(now + diff * k)
        moving = true
      }
    }
    if (group.current) {
      centreOn(robot, group.current)
      if (posed.current) lookOnce(group.current)
    }
    // The canvas renders on demand: keep asking for frames until the pose has caught up.
    if (moving) invalidate()
  })

  return (
    <>
      {/* Lights are in the robot's frame, like the model. */}
      <ambientLight intensity={0.9} />
      <directionalLight position={[-3, 2, 6]} intensity={2} />
      <directionalLight position={[4, -3, 3]} intensity={0.9} />
      <group ref={group} matrixAutoUpdate={false}>
        <primitive object={robot} />
      </group>
    </>
  )
}

/** `angle` within ±π. */
function shortestTurn(angle: number) {
  return angle - 2 * Math.PI * Math.round(angle / (2 * Math.PI))
}

const offset = new THREE.Matrix4()

/** Move `parent`, which holds `robot`, so that the model's frame link is at the origin whatever the pose. */
function centreOn(robot: URDFRobot, parent: THREE.Group) {
  offset.identity()
  const link = robot.links[robot.userData.frame as string]
  for (let o: THREE.Object3D | null = link ?? null; o && o !== robot; o = o.parent) {
    o.updateMatrix()
    offset.premultiply(o.matrix)
  }
  parent.matrix.copy(offset).invert()
  parent.matrixWorldNeedsUpdate = true
}

/**
 * Returns a function that, the first time, brings the camera in on `object`, unless the user has moved it
 * already; "Reset view" then returns there.
 */
function useFirstLook() {
  const camera = useThree((s) => s.camera)
  const controls = useThree((s) => s.controls) as OrbitControls | null
  const invalidate = useThree((s) => s.invalidate)
  const done = useRef(false)

  return (object: THREE.Object3D) => {
    if (done.current || !controls) return
    done.current = true
    if (camera.position.distanceTo(controls.position0) > 1e-3) return
    object.updateWorldMatrix(true, true)
    const sphere = new THREE.Box3().setFromObject(object).getBoundingSphere(new THREE.Sphere())
    if (!(sphere.radius > 0)) return
    const fov = (camera as THREE.PerspectiveCamera).fov * DEG
    controls.target.copy(sphere.center)
    camera.position.copy(VIEW_DIRECTION).setLength((sphere.radius * 1.15) / Math.sin(fov / 2)).add(sphere.center)
    controls.update()
    controls.saveState()
    invalidate()
  }
}
