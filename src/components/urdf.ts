import * as THREE from 'three'
import { MTLLoader } from 'three/examples/jsm/loaders/MTLLoader.js'
import { OBJLoader } from 'three/examples/jsm/loaders/OBJLoader.js'
import { STLLoader } from 'three/examples/jsm/loaders/STLLoader.js'
import URDFLoader, { type URDFRobot } from 'urdf-loader'
import type { RobotModel } from '@shared/ipc'
import { normalizeUri } from '@shared/modelUri'

/** Builds the three.js object of a robot's 3D model (`robot.getModel`): its URDF, meshes and materials. */

/** Textures up to this size are taken for colour palettes: a texel per part colour, not a picture. */
const PALETTE_MAX_PX = 128
/** Added to every surface: black parts, common on robots, would vanish on the view's near-black background. */
const BLACK_LIFT = '#20262e'
const MIN_SPECULAR = 0.18

function gunzip(data: Uint8Array): Promise<ArrayBuffer> {
  const stream = new Blob([data as BlobPart]).stream().pipeThrough(new DecompressionStream('gzip'))
  return new Response(stream).arrayBuffer()
}

/** Lets the UI breathe between meshes: parsing a large one takes a few hundred ms. */
const nextTask = () => new Promise<void>((resolve) => setTimeout(resolve))

export async function buildRobot(model: RobotModel): Promise<URDFRobot> {
  const packed = new Map(model.files.map((f) => [f.uri, f.gzip]))
  const read = async (uri: string) => {
    const data = packed.get(uri)
    return data && gunzip(data)
  }
  const readText = async (uri: string) => {
    const data = await read(uri)
    return data && new TextDecoder().decode(data)
  }

  // Textures are the only files three.js loads itself: hand it the ones we have as blob URLs.
  const textureUrls = new Map<string, string>()
  for (const uri of packed.keys()) {
    const type = /\.png$/i.test(uri) ? 'image/png' : /\.jpe?g$/i.test(uri) ? 'image/jpeg' : undefined
    if (type) textureUrls.set(uri, URL.createObjectURL(new Blob([(await read(uri))!], { type })))
  }
  const manager = new THREE.LoadingManager()
  manager.setURLModifier((url) => textureUrls.get(normalizeUri(url)) ?? url)
  let texturesLoading = false
  let texturesLoaded = () => {}
  manager.onStart = () => void (texturesLoading = true)
  manager.onLoad = () => {
    texturesLoading = false
    texturesLoaded()
  }

  try {
    const loader = new URDFLoader(manager)
    loader.packages = (name) => `package://${name}`
    // `parse` asks for one mesh per visual; many visuals share a file, so collect the requests first.
    const uses = new Map<string, Array<{ material: THREE.Material; add(object: THREE.Object3D): void }>>()
    loader.loadMeshCb = (url, _manager, material, add) => {
      const uri = normalizeUri(url)
      uses.set(uri, [...(uses.get(uri) ?? []), { material, add }])
    }
    const robot = loader.parse(model.urdf)

    for (const [uri, visuals] of uses) {
      await nextTask()
      if (/\.stl$/i.test(uri)) {
        const data = await read(uri)
        if (!data) continue
        const geometry = new STLLoader().parse(data)
        for (const { material, add } of visuals) add(new THREE.Mesh(geometry, material))
      } else if (/\.obj$/i.test(uri)) {
        const text = await readText(uri)
        if (text === undefined) continue
        const folder = uri.slice(0, uri.lastIndexOf('/') + 1)
        const library = /^mtllib\s+(.+?)\s*$/m.exec(text)?.[1]
        const mtl = library && (await readText(normalizeUri(folder + library)))
        const objLoader = new OBJLoader()
        if (mtl) objLoader.setMaterials(new MTLLoader(manager).parse(mtl, folder))
        const object = objLoader.parse(text)
        for (const { material, add } of visuals) {
          const copy = object.clone() // shares geometry and materials
          if (!mtl) copy.traverse((child) => child instanceof THREE.Mesh && (child.material = material))
          add(copy)
        }
      }
    }

    if (texturesLoading) await new Promise<void>((resolve) => (texturesLoaded = resolve))
    forEachMaterial(robot, (material) => {
      if (material instanceof THREE.MeshPhongMaterial) {
        if (material.emissive.getHex() === 0) material.emissive.set(BLACK_LIFT)
        const { r, g, b } = material.specular
        if (Math.max(r, g, b) < MIN_SPECULAR) material.specular.setScalar(MIN_SPECULAR)
      }
      const { map } = material as THREE.MeshPhongMaterial
      const image = map?.image as { width: number; height: number } | undefined
      if (!map || !image || Math.max(image.width, image.height) > PALETTE_MAX_PX) return
      // Filtering would mix a palette's neighbouring colours, all the more in the smaller mipmaps.
      map.magFilter = THREE.NearestFilter
      map.minFilter = THREE.NearestFilter
      map.generateMipmaps = false
      map.needsUpdate = true
    })
    robot.userData.frame = model.frame
    // The controller's limits need not match the URDF's: draw what the robot reports.
    for (const joint of Object.values(robot.joints)) joint.ignoreLimits = true
    return robot
  } finally {
    for (const url of textureUrls.values()) URL.revokeObjectURL(url)
  }
}

function forEachMaterial(root: THREE.Object3D, visit: (material: THREE.Material) => void) {
  const seen = new Set<THREE.Material>()
  root.traverse((child) => {
    if (!(child instanceof THREE.Mesh)) return
    for (const material of [child.material].flat() as THREE.Material[]) {
      if (seen.has(material)) continue
      seen.add(material)
      visit(material)
    }
  })
}

/** Free what the GPU holds for `robot`. It can be drawn again: three.js uploads it anew. */
export function releaseRobot(robot: URDFRobot) {
  robot.traverse((child) => {
    if (child instanceof THREE.Mesh) (child.geometry as THREE.BufferGeometry).dispose()
  })
  forEachMaterial(robot, (material) => {
    ;(material as THREE.MeshPhongMaterial).map?.dispose()
    material.dispose()
  })
}

let last: { rev: string; robot: Promise<URDFRobot | undefined> } | undefined

/**
 * The model of a connected robot, `undefined` if it has none. The last one stays in memory: leaving
 * the page and coming back, or another robot of the same build, needs no download and no parsing.
 */
export function loadRobot(robotId: string, rev: string): Promise<URDFRobot | undefined> {
  if (last?.rev === rev) return last.robot
  const entry = {
    rev,
    robot: window.amphix.robot.getModel(robotId).then((model) => model && buildRobot(model)),
  }
  entry.robot.catch(() => {
    if (last === entry) last = undefined // try again next time
  })
  last = entry
  return entry.robot
}
