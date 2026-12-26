/**
 * IPC contract shared by the main process, the preload script and the renderer.
 *
 * Every channel name and payload type lives here so that all three sides stay
 * in sync. Add a new feature by:
 *   1. declaring its channel(s) + payload types below,
 *   2. handling it in `backend/handlers.ts` (shared by the desktop app and the
 *      web server; host-specific channels live in `electron/main/ipc.ts` and
 *      `server/app.ts`),
 *   3. exposing it through `shared/api.ts` (the `AmphixApi` type below is the
 *      single source of truth for what the renderer can call).
 */

export const IpcChannel = {
  // request / response (renderer -> main, ipcRenderer.invoke)
  AppGetInfo: 'app:get-info',
  RobotList: 'robot:list',
  RobotStatuses: 'robot:statuses',
  RobotConnect: 'robot:connect',
  RobotDisconnect: 'robot:disconnect',
  RobotCommand: 'robot:command',
  RobotModel: 'robot:model',
  RobotImageTopics: 'robot:image-topics',
  RobotWatchImage: 'robot:watch-image',
  RobotDiscover: 'robot:discover',
  BrokerList: 'broker:list',
  BrokerAdd: 'broker:add',
  BrokerRemove: 'broker:remove',
  LogHistory: 'log:history',
  ProvisionDefaultDir: 'provision:default-dir',
  ProvisionChooseDir: 'provision:choose-dir',
  ProvisionOpenDir: 'provision:open-dir',
  ProvisionList: 'provision:list',
  ProvisionDescribe: 'provision:describe',
  ProvisionRun: 'provision:run',
  ProvisionStop: 'provision:stop',
  ProvisionDownload: 'provision:download',
  ProvisionPasswordPending: 'provision:password-pending',
  ProvisionPasswordAnswer: 'provision:password-answer',
  UpdateCheck: 'update:check',
  UpdateDownload: 'update:download',
  UpdateCancel: 'update:cancel',
  UpdateInstall: 'update:install',

  // push events (main -> renderer, webContents.send)
  RobotStatus: 'robot:status',
  RobotListChanged: 'robot:list-changed',
  BrokerChanged: 'broker:changed',
  TelemetryFrame: 'telemetry:frame',
  PointCloudFrame: 'robot:point-cloud',
  ObjectsFrame: 'robot:objects',
  ImageFrame: 'robot:image',
  LogEntry: 'log:entry',
  ProvisionOutput: 'provision:output',
  ProvisionExit: 'provision:exit',
  ProvisionDownloadProgress: 'provision:download-progress',
  ProvisionPasswordRequest: 'provision:password-request',
  ProvisionPasswordDone: 'provision:password-done',
  UpdateAvailable: 'update:available',
  UpdateProgress: 'update:progress',
  UpdateError: 'update:error',
  UpdateDownloaded: 'update:downloaded',
} as const

export type IpcChannelName = (typeof IpcChannel)[keyof typeof IpcChannel]

/** Push channels (main -> renderer). Everything else in `IpcChannel` is request / response. */
export const PUSH_CHANNELS: readonly IpcChannelName[] = [
  IpcChannel.RobotStatus,
  IpcChannel.RobotListChanged,
  IpcChannel.BrokerChanged,
  IpcChannel.TelemetryFrame,
  IpcChannel.PointCloudFrame,
  IpcChannel.ObjectsFrame,
  IpcChannel.ImageFrame,
  IpcChannel.LogEntry,
  IpcChannel.ProvisionOutput,
  IpcChannel.ProvisionExit,
  IpcChannel.ProvisionDownloadProgress,
  IpcChannel.ProvisionPasswordRequest,
  IpcChannel.ProvisionPasswordDone,
  IpcChannel.UpdateAvailable,
  IpcChannel.UpdateProgress,
  IpcChannel.UpdateError,
  IpcChannel.UpdateDownloaded,
]

// ---------------------------------------------------------------- app

/** `desktop` = the Electron app; `web` = the UI served to a browser by `server/`. */
export type AppRuntime = 'desktop' | 'web'

export interface AppInfo {
  name: string
  version: string
  runtime: AppRuntime
  isPackaged: boolean
  /** Platform / arch of the machine running the backend (the server, in the web version). */
  platform: string
  arch: string
  versions: {
    /** Desktop only. */
    electron?: string
    /** Desktop only. */
    chrome?: string
    node: string
    v8: string
  }
  userDataPath: string
}

// ---------------------------------------------------------------- robots

export type RobotTransport = 'simulated' | 'serial' | 'tcp' | 'ros2' | 'mqtt'

export interface RobotDescriptor {
  id: string
  name: string
  model: string
  transport: RobotTransport
  address: string
  jointNames: string[]
  /** [min, max] in degrees per joint */
  jointLimits: [number, number][]
  /** MQTT robots: the broker it was announced on. */
  brokerId?: string
  /** MQTT robots: presence from its retained `status` (last will = offline). */
  online?: boolean
  /** MQTT robots: last retained `state`, known without streaming telemetry. */
  lastState?: RobotLastState
  /** Telemetry rate in Hz, when known. */
  telemetryHz?: number
  /** What `TelemetryFrame.temperature` measures, e.g. `CPU temp`; default: motor temperature. */
  temperatureLabel?: string
  /**
   * The robot's 3D model is ready to load (`robot.getModel`); a new value means a new model.
   * Set after connecting, for robots whose bridge sends one.
   */
  modelRev?: string
}

export type ConnectionState = 'disconnected' | 'connecting' | 'connected' | 'error'

export interface RobotStatus {
  robotId: string
  state: ConnectionState
  message?: string
}

export interface TelemetryFrame {
  robotId: string
  /** ms since epoch */
  timestamp: number
  /** joint positions in degrees, same order as `RobotDescriptor.jointNames`; `null` = no data */
  joints: (number | null)[]
  /** 0..100; absent when the robot does not report it */
  battery?: number
  /** degrees Celsius; absent when the robot does not report it */
  temperature?: number
  /** host CPU usage 0..100; absent when the robot does not report it */
  cpu?: number
  /** host memory in use 0..100; absent when the robot does not report it */
  memory?: number
  mode: RobotMode
}

export type RobotMode = 'idle' | 'running' | 'homing' | 'estop'

/**
 * The 3D surroundings of a connected robot: points within `range` metres of it, in its base
 * frame (REP 103: x forward, y left, z up). Streams while connected, for robots that have a
 * 3D sensor (the simulator, or a bridge that publishes `cloud`).
 */
export interface PointCloudFrame {
  robotId: string
  /** capture time, ms since epoch (robot clock) */
  timestamp: number
  count: number
  /** `count` points as x, y, z little-endian int16, in units of `scale` metres */
  points: Uint8Array
  /** metres per coordinate unit */
  scale: number
  /** metres: the robot sends only points this close to itself */
  range: number
}

/** An object the robot recognised, in its base frame (same axes as `PointCloudFrame`). */
export interface DetectedObject {
  /** Tracker id; absent for untracked detections. */
  id?: string
  /** e.g. `pedestrian`, `car`, `unknown` */
  label: string
  /** 0..1: how sure the robot is of `label` */
  confidence: number
  /** centre, metres */
  x: number
  y: number
  z: number
  /** heading, radians about z */
  yaw: number
  /** metres along the object's own x, y, z: length, width, height */
  size: [number, number, number]
  shape: 'box' | 'cylinder' | 'polygon'
  /** m/s, when the robot knows it */
  speed?: number
}

/** The objects a connected robot currently recognises (streams while connected), nearest first. */
export interface ObjectsFrame {
  robotId: string
  /** ms since epoch (robot clock) */
  timestamp: number
  /** the robot's base frame name, e.g. `base_link` */
  frame: string
  objects: DetectedObject[]
}

/** A ROS topic with images a robot can send: cameras, depth, debug pictures, ... */
export interface ImageTopic {
  /** e.g. `/camera/camera/color/image_raw` */
  topic: string
  /** `sensor_msgs/Image` or `sensor_msgs/CompressedImage` */
  type: 'raw' | 'compressed'
}

export interface ImageTopicsResult {
  ok: boolean
  /** The image topics somebody publishes right now, by name. */
  topics: ImageTopic[]
  message?: string
  /** The robot's bridge is too old to send images. */
  unsupported?: boolean
}

/** A picture from an image topic somebody watches (`robot.watchImage`). */
export interface ImageFrame {
  robotId: string
  topic: string
  /** when the robot received the image, ms since epoch (robot clock) */
  timestamp: number
  /** Size of the ROS image, which may have been scaled down for sending; 0 = that of the picture. */
  width: number
  height: number
  /** Encoding of the ROS image, e.g. `rgb8`, `16UC1`; for compressed topics their format */
  encoding: string
  mime: 'image/jpeg' | 'image/png'
  /** The picture as a file; empty when there is an `error`. */
  data: Uint8Array
  /** Why the robot cannot show this topic. */
  error?: string
}

/** How often a viewer repeats `robot.watchImage`; it counts for 3x this. */
export const IMAGE_WATCH_PERIOD_MS = 2000

/** A robot's 3D model: its URDF and the files that uses, for drawing it posed by the joint telemetry. */
export interface RobotModel {
  rev: string
  /** The link at the origin of the 3D view: the frame clouds and objects are in. */
  frame: string
  /** URDF text; visuals refer to `files` by URI */
  urdf: string
  /**
   * Meshes (OBJ, STL), materials (MTL) and textures. A file refers to others relative to its own
   * `uri` (`package://<package>/<path>` or `file:///<path>`, without `.` / `..`).
   */
  files: { uri: string; gzip: Uint8Array }[]
}

export type RobotCommand =
  | { type: 'home' }
  | { type: 'run' }
  | { type: 'stop' }
  | { type: 'estop' }

export interface CommandResult {
  ok: boolean
  message?: string
}

/** An MQTT broker that `amphix_forge_bridge` robots publish to. Robots on it appear automatically. */
export interface BrokerConfig {
  /** `mqtt://host[:1883]`, `mqtts://host[:8883]`, `ws://` / `wss://`, or just `host[:port]`. */
  url: string
  username?: string
  /** Stored in `<data-dir>/brokers.json` (owner-only). */
  password?: string
  /** Display name; default: the URL's host. */
  name?: string
  /** Topic namespace; default `amphix/v1`. Must match the bridges' `topic_prefix`. */
  topicPrefix?: string
}

/** A configured broker as the UI sees it (never includes the password). */
export interface BrokerInfo {
  id: string
  name: string
  url: string
  username?: string
  topicPrefix: string
  state: ConnectionState
  message?: string
  /** Robots this broker has announced. */
  robotCount: number
}

export interface BrokerAddResult {
  ok: boolean
  broker?: BrokerInfo
  message?: string
}

/** A bridge that answered a LAN discovery broadcast, and the broker it publishes to. */
export interface DiscoveredRobot {
  id: string
  name: string
  model: string
  /** The robot's own host name. */
  hostname: string
  /** Address the reply came from. */
  address: string
  rosDistro: string
  domainId: number
  /** Broker the bridge uses, as reachable from this computer. */
  brokerUrl: string
  topicPrefix: string
  /** Id of the configured broker with this URL and prefix, if it is already added. */
  registeredBrokerId?: string
}

/** Last retained `state` a robot published: known even while not streaming telemetry. */
export interface RobotLastState {
  mode: RobotMode
  battery?: number
  temperature?: number
  /** ms since epoch, robot clock */
  timestamp: number
}

// ---------------------------------------------------------------- logs

export type LogLevel = 'debug' | 'info' | 'warn' | 'error'

export interface LogEntry {
  id: number
  timestamp: number
  level: LogLevel
  source: string
  message: string
}

// ---------------------------------------------------------------- provision

/** A runnable `*.sh` file found directly inside the chosen provision folder. */
export interface ProvisionScript {
  name: string
  path: string
  size: number
  /** ms since epoch */
  modified: number
}

/** A sub-folder directly inside the current provision folder. */
export interface ProvisionFolder {
  name: string
  path: string
}

export interface ProvisionListResult {
  ok: boolean
  /** Absolute, normalised path of the listed folder. */
  dir: string
  /** Parent folder, or `undefined` at the filesystem root. */
  parent?: string
  /** Non-hidden sub-folders, sorted by name. */
  folders: ProvisionFolder[]
  scripts: ProvisionScript[]
  message?: string
}

/**
 * A configurable value declared in a script's header comment, e.g.
 *
 *     # @option PORT select:/dev/ttyUSB0|/dev/ttyACM0 "Serial port" /dev/ttyUSB0 -- Controller port
 *
 * The chosen value reaches the script as the environment variable `NAME`.
 */
export type ProvisionOptionType = 'string' | 'number' | 'bool' | 'select'

/**
 * A `# @command NAME ["Label"] [args:WORDS] [-- help]` header line: one entry of
 * the form's Command picker. The script runs as `bash script <args...> <option args...>`.
 */
export interface ProvisionCommand {
  name: string
  label: string
  help?: string
  /** Leading arguments: `[name]` unless the header gives `args:`. */
  args: string[]
}

/**
 * `if:NAME=a|b` (or `if:NAME!=a|b`) after an option's default: the option is
 * shown, and passed to the script, only while option NAME's value is (or is
 * not) one of the listed values.
 */
export interface ProvisionCondition {
  name: string
  negate: boolean
  values: string[]
}

export interface ProvisionOption {
  /** Environment variable name. */
  name: string
  type: ProvisionOptionType
  label: string
  /** Always a string; bools are `'true'` / `'false'`. */
  default: string
  help?: string
  /** `select` only. */
  choices?: string[]
  /** `number` only. */
  min?: number
  max?: number
  /** Show only while every condition holds; see `ProvisionCondition`. */
  when?: ProvisionCondition[]
  /** `for:a|b` / `for:!a|b`: the commands this option belongs to. */
  commands?: { negate: boolean; names: string[] }
  /** `required` (always) or `required:a|b` (for those commands): must not be empty. */
  required?: boolean | string[]
  /** `arg:WORDS`: passed as these command-line words (`{}` = the value) instead of as an environment variable. */
  arg?: string[]
}

/** What a script's header comment declares. See `shared/scriptHeader.ts` for the syntax. */
export interface ProvisionScriptInfo {
  ok: boolean
  /** From `# @title`, if present. */
  title?: string
  /** `# @description` lines joined with newlines. */
  description?: string
  /** `# @command` lines, in order; the first is the default. */
  commands?: ProvisionCommand[]
  /** The command `options` were picked for (see `describe`). */
  command?: string
  options: ProvisionOption[]
  /** Header lines that could not be parsed, with line numbers. */
  warnings: string[]
  message?: string
}

/** Option values keyed by option name. */
export type ProvisionValues = Record<string, string>

export interface ProvisionRunResult {
  ok: boolean
  runId?: number
  message?: string
}

export interface ProvisionOutput {
  runId: number
  stream: 'stdout' | 'stderr'
  data: string
}

export interface ProvisionExit {
  runId: number
  code: number | null
  signal: string | null
  /** ms the script ran for */
  durationMs: number
}

/** A running script's `sudo` wants a password (see `backend/askpass.ts`). */
export interface ProvisionPasswordRequest {
  runId: number
  requestId: string
  /** Script file name. */
  name: string
  /** sudo's prompt, e.g. `[sudo] password for alice: `. */
  prompt: string
}

/** A password request was answered, cancelled, or its script ended. */
export interface ProvisionPasswordDone {
  requestId: string
}

/** Download a file or folder from a GitHub repository into a local folder. */
export interface ProvisionDownloadRequest {
  /** `owner/repo`, a repo URL, or a `/tree/<branch>/<path>` URL copied from GitHub. */
  url: string
  /** Branch, tag or commit; empty = the ref in the URL, else the default branch. */
  ref?: string
  /** Path inside the repository (folder or single file); empty = the path in the URL, else repo root. */
  path?: string
  /** Local folder to write into. */
  destDir: string
  /** Optional GitHub token for private repositories. Not stored. */
  token?: string
}

export interface ProvisionDownloadResult {
  ok: boolean
  /** Commit the files were taken from. */
  commit?: string
  /** Paths written, relative to `destDir`. */
  files?: string[]
  message?: string
}

// ---------------------------------------------------------------- updater

export interface UpdateAvailability {
  update: boolean
  version: string
  newVersion?: string
}

export interface UpdateProgress {
  percent: number
  bytesPerSecond?: number
  transferred?: number
  total?: number
}

export interface UpdateCheckResult {
  ok: boolean
  message?: string
}

// ---------------------------------------------------------------- bridge

export type Unsubscribe = () => void

/** The API on `window.amphix`: exposed by the preload script (desktop) or `src/platform.ts` (web). */
export interface AmphixApi {
  app: {
    getInfo(): Promise<AppInfo>
  }
  robot: {
    list(): Promise<RobotDescriptor[]>
    /**
     * Current connection state of every robot in `list()`. `onStatus` only reports
     * changes, so a UI that starts (or reloads) after a connect seeds itself from this.
     */
    statuses(): Promise<RobotStatus[]>
    /** Resolves with the robot's state afterwards; an already connected robot resolves `connected` without an `onStatus` event. */
    connect(robotId: string): Promise<RobotStatus>
    disconnect(robotId: string): Promise<RobotStatus>
    command(robotId: string, command: RobotCommand): Promise<CommandResult>
    /** The 3D model `RobotDescriptor.modelRev` announces; `undefined` when the robot has none. A few MB. */
    getModel(robotId: string): Promise<RobotModel | undefined>
    /** Ask a connected robot which image topics it has right now. */
    imageTopics(robotId: string): Promise<ImageTopicsResult>
    /**
     * `viewerId` (any string of the caller's own) shows this image topic of a robot, or none:
     * its frames then come through `onImage`. Repeat every `IMAGE_WATCH_PERIOD_MS`: a viewer that
     * falls silent is forgotten, and a topic without viewers is not sent.
     */
    watchImage(viewerId: string, robotId: string, topic?: string): Promise<void>
    /** Broadcast on the LAN for `amphix_forge_bridge` nodes and the brokers they use; resolves after `timeoutMs` (default 1500). */
    discover(timeoutMs?: number): Promise<DiscoveredRobot[]>
    /** The robot list changed (added, removed, or a robot reported new details / presence). */
    onListChanged(listener: (robots: RobotDescriptor[]) => void): Unsubscribe
    onStatus(listener: (status: RobotStatus) => void): Unsubscribe
    onTelemetry(listener: (frame: TelemetryFrame) => void): Unsubscribe
    onPointCloud(listener: (frame: PointCloudFrame) => void): Unsubscribe
    onObjects(listener: (frame: ObjectsFrame) => void): Unsubscribe
    /** Frames of every watched image topic, those of other viewers included. */
    onImage(listener: (frame: ImageFrame) => void): Unsubscribe
  }
  /** MQTT brokers; robots announced on them join the robot list by themselves. */
  broker: {
    list(): Promise<BrokerInfo[]>
    /** Save and connect a broker. The same URL + prefix again updates its credentials / name. */
    add(config: BrokerConfig): Promise<BrokerAddResult>
    /** Disconnect and forget a broker; its robots leave the list. */
    remove(brokerId: string): Promise<CommandResult>
    onChanged(listener: (brokers: BrokerInfo[]) => void): Unsubscribe
  }
  log: {
    history(): Promise<LogEntry[]>
    onEntry(listener: (entry: LogEntry) => void): Unsubscribe
  }
  provision: {
    /** `<userData>/provision`, created if missing. */
    defaultDir(): Promise<string>
    /** Native folder picker; resolves `undefined` when cancelled. Desktop only (web resolves `undefined`). */
    chooseDir(current?: string): Promise<string | undefined>
    /** Open the folder in the system file manager. Desktop only (no-op on web). */
    openDir(dir: string): Promise<void>
    list(dir: string): Promise<ProvisionListResult>
    /**
     * Read the header comment of `<dir>/<name>` from disk: title, description,
     * commands, and the options `command` uses (default: the first command).
     */
    describe(dir: string, name: string, command?: string): Promise<ProvisionScriptInfo>
    /**
     * Run `<dir>/<name>` with bash for `command`: the header is read again and
     * `values` become command-line arguments (`arg:`) or environment variables.
     * Values are checked against the declared options. Only one script runs at a time.
     */
    run(dir: string, name: string, values?: ProvisionValues, command?: string): Promise<ProvisionRunResult>
    stop(runId: number): Promise<void>
    /** Fetch a branch's file/folder from GitHub into `destDir`, overwriting existing files. */
    download(request: ProvisionDownloadRequest): Promise<ProvisionDownloadResult>
    onDownloadProgress(listener: (message: string) => void): Unsubscribe
    onOutput(listener: (output: ProvisionOutput) => void): Unsubscribe
    onExit(listener: (exit: ProvisionExit) => void): Unsubscribe
    /** Password prompts still waiting for an answer. */
    pendingPasswords(): Promise<ProvisionPasswordRequest[]>
    /**
     * Answer a password prompt; `undefined` cancels it. Resolves `false` when the
     * prompt is no longer open. The password is passed to sudo and not stored.
     */
    answerPassword(requestId: string, password?: string): Promise<boolean>
    onPasswordRequest(listener: (request: ProvisionPasswordRequest) => void): Unsubscribe
    onPasswordDone(listener: (done: ProvisionPasswordDone) => void): Unsubscribe
  }
  /** Desktop only: on web, `check()` reports that updates are unavailable. */
  updater: {
    check(): Promise<UpdateCheckResult>
    download(): Promise<void>
    cancel(): Promise<void>
    install(): Promise<void>
    onAvailable(listener: (info: UpdateAvailability) => void): Unsubscribe
    onProgress(listener: (progress: UpdateProgress) => void): Unsubscribe
    onError(listener: (message: string) => void): Unsubscribe
    onDownloaded(listener: () => void): Unsubscribe
  }
}
