import type {
  CommandResult,
  ImageFrame,
  ImageTopicsResult,
  ObjectsFrame,
  PointCloudFrame,
  RobotCommand,
  RobotDescriptor,
  RobotLastState,
  RobotModel,
  TelemetryFrame,
} from '../../shared/ipc'
import { createLogger } from '../logger'
import { decodeCloud, decodeImage, mergeDescriptor, parseModelManifest, parseObjects, telemetryToFrame, type ModelManifest } from './bridgeProtocol'
import type { RobotDriver } from './drivers'
import type { ModelStore } from './modelStore'
import type { BrokerConnection } from './mqttBroker'

const log = createLogger('robot')

/** Connect gives up when no telemetry arrives within this time. */
const FIRST_FRAME_TIMEOUT_MS = 5000
/** Silence this long on a streaming robot means the link is gone. */
const SILENCE_TIMEOUT_MS = 3000

/**
 * A robot announced on an MQTT broker by `amphix_forge_bridge`. `connect()` starts its
 * telemetry stream (the `watch` heartbeat), `disconnect()` stops it; info, presence and
 * last state arrive all the time through the broker connection.
 */
export class MqttRobotDriver implements RobotDriver {
  private current: RobotDescriptor
  private streaming = false
  private silenceTimer: NodeJS.Timeout | null = null
  private firstFrame: ((ok: boolean, message?: string) => void) | null = null
  private telemetryListener: ((frame: TelemetryFrame) => void) | null = null
  private cloudListener: ((frame: PointCloudFrame) => void) | null = null
  private objectsListener: ((frame: ObjectsFrame) => void) | null = null
  private imageListener: ((frame: ImageFrame) => void) | null = null
  private images: readonly string[] = []
  private descriptorListener: (() => void) | null = null
  private linkLostListener: ((message: string) => void) | null = null
  /** The model `descriptor.modelRev` names: complete in the store. */
  private model: ModelManifest | undefined
  /** The model last announced: shown already, or still downloading. */
  private announced: ModelManifest | undefined

  constructor(
    readonly robotId: string,
    descriptor: RobotDescriptor,
    private readonly broker: BrokerConnection,
    /** Where 3D models go; without it the robot has none. */
    private readonly models?: ModelStore,
  ) {
    this.current = descriptor
  }

  get descriptor(): RobotDescriptor {
    return this.current
  }

  async connect() {
    await this.disconnect()
    if (!this.broker.connected) throw new Error(`Broker ${this.broker.settings.name} is not connected.`)
    if (this.current.online === false) throw new Error('The robot is offline (its bridge is not connected to the broker).')
    this.broker.watch(this.robotId)
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => done(false, `No telemetry from the robot within ${FIRST_FRAME_TIMEOUT_MS / 1000} s.`), FIRST_FRAME_TIMEOUT_MS)
      const done = (ok: boolean, message?: string) => {
        clearTimeout(timer)
        this.firstFrame = null
        if (ok) resolve()
        else {
          this.broker.unwatch(this.robotId)
          reject(new Error(message))
        }
      }
      this.firstFrame = done
    })
    this.streaming = true
    this.armSilenceTimer()
    this.broker.watchImages(this.robotId, this.images)
  }

  async disconnect() {
    this.firstFrame?.(false, 'Disconnected')
    this.stopStreaming()
  }

  command(command: RobotCommand): Promise<CommandResult> {
    if (!this.streaming) return Promise.resolve({ ok: false, message: 'Robot is not connected.' })
    return this.broker.request(this.robotId, command)
  }

  onTelemetry(listener: (frame: TelemetryFrame) => void) {
    this.telemetryListener = listener
  }

  onPointCloud(listener: (frame: PointCloudFrame) => void) {
    this.cloudListener = listener
  }

  onObjects(listener: (frame: ObjectsFrame) => void) {
    this.objectsListener = listener
  }

  async imageTopics(): Promise<ImageTopicsResult> {
    if (!this.streaming) return { ok: false, topics: [], message: 'Robot is not connected.' }
    return this.broker.listImages(this.robotId)
  }

  watchImages(rosTopics: readonly string[]) {
    this.images = rosTopics
    if (this.streaming) this.broker.watchImages(this.robotId, rosTopics)
  }

  onImage(listener: (frame: ImageFrame) => void) {
    this.imageListener = listener
  }

  onDescriptorChanged(listener: () => void) {
    this.descriptorListener = listener
  }

  onLinkLost(listener: (message: string) => void) {
    this.linkLostListener = listener
  }

  async getModel(): Promise<RobotModel | undefined> {
    return this.model && this.models?.load(this.model)
  }

  // ------------------------------------------------------------ fed by the manager

  updateInfo(info: Record<string, unknown>) {
    this.current = mergeDescriptor(this.current, info)
    this.descriptorListener?.()
  }

  updatePresence(online: boolean) {
    if (this.current.online === online) return
    this.current = { ...this.current, online }
    this.descriptorListener?.()
    if (!online) {
      this.firstFrame?.(false, 'The robot went offline.')
      this.lose('The robot went offline (its bridge left the broker).')
    }
  }

  updateState(state: RobotLastState) {
    this.current = { ...this.current, lastState: state }
    this.descriptorListener?.()
  }

  handleTelemetry(payload: Record<string, unknown>) {
    const frame = telemetryToFrame(this.current.id, payload)
    if (!frame) return
    this.firstFrame?.(true)
    if (!this.streaming) return
    this.armSilenceTimer()
    this.telemetryListener?.(frame)
  }

  /** A `cloud` payload. Telemetry alone keeps the link alive: clouds are optional. */
  handleCloud(payload: Uint8Array) {
    if (!this.streaming) return
    const frame = decodeCloud(this.current.id, payload)
    if (frame) this.cloudListener?.(frame)
  }

  /** An `objects` payload; optional like clouds. */
  handleObjects(payload: Record<string, unknown>) {
    if (!this.streaming) return
    const frame = parseObjects(this.current.id, payload)
    if (frame) this.objectsListener?.(frame)
  }

  /** An `image` payload of a topic asked for with `watchImages`. */
  handleImage(rosTopic: string, payload: Uint8Array) {
    if (!this.streaming) return
    const frame = decodeImage(this.current.id, rosTopic, payload)
    if (frame) this.imageListener?.(frame)
  }

  /** `model/manifest`: comes on every connect and when the robot's model changes; `undefined` = withdrawn. */
  async handleModelManifest(payload: Record<string, unknown> | undefined) {
    if (!this.models) return
    if (!payload) {
      this.announced = undefined
      this.showModel(undefined)
      return
    }
    const manifest = parseModelManifest(payload)
    if (!manifest) {
      log.warn(`${this.current.name}: ignoring a malformed 3D model announcement`)
      return
    }
    if (manifest.rev === this.announced?.rev) return
    this.announced = manifest
    if (manifest.missing.length > 0) {
      log.warn(`${this.current.name}: its 3D model lacks ${manifest.missing.length} file(s): ${manifest.missing.slice(0, 5).join(', ')}`)
    }
    try {
      const bytes = await this.models.sync(manifest, (blob) => this.broker.fetchModelBlob(this.robotId, blob))
      if (this.announced !== manifest) return // replaced meanwhile
      if (bytes > 0) log.info(`${this.current.name}: 3D model downloaded (${(bytes / 1e6).toFixed(1)} MB)`)
      this.showModel(manifest)
    } catch (err) {
      if (this.announced !== manifest) return
      this.announced = undefined // the next connect tries again
      log.warn(`${this.current.name}: no 3D model: ${(err as Error).message}`)
    }
  }

  /** The broker connection dropped (it reconnects by itself; the stream must be restarted). */
  brokerLost(message: string) {
    this.firstFrame?.(false, message)
    this.lose(message)
  }

  // ------------------------------------------------------------ internals

  private showModel(manifest: ModelManifest | undefined) {
    this.model = manifest
    if (this.current.modelRev === manifest?.rev) return
    this.current = { ...this.current, modelRev: manifest?.rev }
    this.descriptorListener?.()
  }

  private lose(message: string) {
    if (!this.streaming) return
    this.stopStreaming()
    this.linkLostListener?.(message)
  }

  private stopStreaming() {
    this.streaming = false
    if (this.silenceTimer) clearTimeout(this.silenceTimer)
    this.silenceTimer = null
    this.broker.unwatch(this.robotId)
  }

  private armSilenceTimer() {
    if (this.silenceTimer) clearTimeout(this.silenceTimer)
    this.silenceTimer = setTimeout(() => this.lose(`No telemetry for ${SILENCE_TIMEOUT_MS / 1000} s.`), SILENCE_TIMEOUT_MS)
  }
}
