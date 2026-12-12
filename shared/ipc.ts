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
  RobotConnect: 'robot:connect',
  RobotDisconnect: 'robot:disconnect',
  RobotCommand: 'robot:command',
  RobotDiscover: 'robot:discover',
  RobotAdd: 'robot:add',
  RobotRemove: 'robot:remove',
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
  TelemetryFrame: 'telemetry:frame',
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
  IpcChannel.TelemetryFrame,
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

export type RobotTransport = 'simulated' | 'serial' | 'tcp' | 'ros2'

export interface RobotDescriptor {
  id: string
  name: string
  model: string
  transport: RobotTransport
  address: string
  jointNames: string[]
  /** [min, max] in degrees per joint */
  jointLimits: [number, number][]
  /** Added by the user (Robots > Add robot) and removable; built-in robots are not. */
  removable?: boolean
  /** Telemetry rate in Hz, when known. */
  telemetryHz?: number
  /** What `TelemetryFrame.temperature` measures, e.g. `CPU temp`; default: motor temperature. */
  temperatureLabel?: string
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
  mode: RobotMode
}

export type RobotMode = 'idle' | 'running' | 'homing' | 'estop'

export type RobotCommand =
  | { type: 'home' }
  | { type: 'run' }
  | { type: 'stop' }
  | { type: 'estop' }

export interface CommandResult {
  ok: boolean
  message?: string
}

/** A robot running the `amphix_forge_bridge` ROS 2 node, reached over TCP. */
export interface Ros2BridgeTarget {
  /** IP address or host name. */
  host: string
  /** TCP port; default 47801. */
  port?: number
  /** The bridge's `auth_token`, if it has one. Stored in `<data-dir>/robots.json`. */
  token?: string
  /** Display name until the robot reports its own. */
  name?: string
}

/** A bridge that answered a LAN discovery broadcast. */
export interface DiscoveredRobot {
  id: string
  name: string
  model: string
  /** Address the reply came from (what the app connects to). */
  host: string
  /** The robot's own host name. */
  hostname: string
  port: number
  rosDistro: string
  domainId: number
  /** The bridge wants a token. */
  auth: boolean
  /** Id of the registered robot at this address, if it is already added. */
  registeredId?: string
}

export interface RobotAddResult {
  ok: boolean
  robot?: RobotDescriptor
  message?: string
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
    connect(robotId: string): Promise<RobotStatus>
    disconnect(robotId: string): Promise<RobotStatus>
    command(robotId: string, command: RobotCommand): Promise<CommandResult>
    /** Broadcast on the LAN for `amphix_forge_bridge` nodes; resolves after `timeoutMs` (default 1500). */
    discover(timeoutMs?: number): Promise<DiscoveredRobot[]>
    /** Register a ROS 2 bridge robot (saved across restarts). Adding the same address again updates it. */
    add(target: Ros2BridgeTarget): Promise<RobotAddResult>
    /** Disconnect and forget a robot added with `add`. */
    remove(robotId: string): Promise<CommandResult>
    /** The robot list changed (added, removed, or a robot reported new details). */
    onListChanged(listener: (robots: RobotDescriptor[]) => void): Unsubscribe
    onStatus(listener: (status: RobotStatus) => void): Unsubscribe
    onTelemetry(listener: (frame: TelemetryFrame) => void): Unsubscribe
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
