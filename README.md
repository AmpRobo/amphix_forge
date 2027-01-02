# AmphiX Forge

AmphiX Robotics Toolkit: a desktop workbench for connecting to, monitoring and
commanding AmphiX robots. It also runs as a web app: the same UI served to a
browser by a small Node.js server (see [Web version](#web-version)).

Built with **Electron + Vite + React + TypeScript + Tailwind CSS**, based on
[electron-vite-react](https://github.com/electron-vite/electron-vite-react).

> Status: early scaffold (v0.1.0). Two simulated arms are built in; ROS 2 robots
> connect through an MQTT broker and the `amphix_forge_bridge` node (see
> [ROS 2 robots](#ros-2-robots-over-mqtt)). Other transports plug in behind the same driver interface.

## Quick start

Requires Node.js 22+ (pinned in `.nvmrc`).

On a fresh Linux or macOS machine, run the setup script once. It installs the
OS packages (compiler toolchain, Electron runtime libraries, Xvfb, packaging
tools), Node.js via nvm, the npm dependencies and the Electron binary, then runs
the typecheck and unit tests:

```bash
./setup-dev-env.sh            # add -y to skip prompts, --help for all options
```

| Option | Effect |
| --- | --- |
| `--skip-system` | Skip OS packages (no sudo needed) |
| `--skip-node` | Use the `node` already on PATH instead of nvm |
| `--skip-npm` | Skip `npm ci` and the Electron download |
| `--no-verify` | Skip the typecheck and unit tests at the end |
| `--sandbox-fix` | Ubuntu 23.10+: install an AppArmor profile so Electron's sandbox can start (needs sudo) |

Supported: Ubuntu/Debian (apt), Fedora/RHEL (dnf), macOS. On Windows, install
Node.js 22+ and run `npm ci`.

Then:

```bash
npm run dev        # Vite dev server + Electron with HMR
```

| Script | What it does |
| --- | --- |
| `npm run dev` | Start the app in development mode |
| `npm run typecheck` | Type-check renderer and main/preload |
| `npm test` | Unit tests (Vitest) |
| `npm run test:e2e` | End-to-end tests against the built app (Playwright) |
| `npm run build` | Type-check, bundle and package installers into `release/<version>/` |
| `npm run build:dir` | Bundle and produce an unpacked app (fast, no installer) |
| `npm run dev:web` | Web version in development mode (Vite HMR), see [Web version](#web-version) |
| `npm run build:web` | Build the web version into `dist-web/` (UI) and `dist-server/` (server) |
| `npm run start:web` | Run the built web version |

DevTools stay closed by default; set `AMPHIX_DEVTOOLS=1` to open them during `npm run dev`.
> **npm version note:** `npm ci` / `npm install` from the committed lockfile
> works on npm 10 (bundled with Node 22). Adding or upgrading dependencies,
> which re-resolves the tree, crashes npm 10's resolver on vitest's optional
> peers (`Cannot read properties of null (reading 'edgesOut')`); use npm 11
> for that: `npx npm@11 install <pkg>`.

## Project layout

```text
amphix_forge/
├── backend/                  Node.js core shared by the desktop app and the web server (no Electron)
│   ├── handlers.ts           Request handlers keyed by channel; data-dir default
│   ├── events.ts             Push-event fan-out to whichever host is listening
│   ├── logger.ts             Ring-buffer logger, streamed to the UI
│   ├── provision.ts          Lists and runs *.sh scripts from a chosen folder
│   ├── github.ts             Downloads scripts from GitHub (unit tested)
│   └── robots/
│       ├── manager.ts        Robot registry, connection state, telemetry fan-out, brokers.json
│       ├── drivers.ts        RobotDriver interface + SimulatedArmDriver
│       ├── mqttBroker.ts     One MQTT connection per broker: fleet subscriptions, watch, commands
│       ├── mqttRobot.ts      MqttRobotDriver: a robot announced on a broker
│       ├── discovery.ts      UDP broadcast scan: which broker each LAN robot uses
│       ├── modelStore.ts     Disk cache of the robots' 3D models (unit tested)
│       ├── simCamera.ts      Test-pattern image topics of the simulated robot (unit tested)
│       ├── bridgeProtocol.ts MQTT topic layout and payloads (unit tested)
│       └── simulation.ts     Pure 6-DOF arm simulation (unit tested)
├── electron/                 Desktop host
│   ├── main/
│   │   ├── index.ts          App lifecycle, window creation, events -> windows
│   │   ├── ipc.ts            Registers backend handlers + folder picker / file manager on ipcMain
│   │   └── update.ts         electron-updater wiring (GitHub releases)
│   └── preload/
│       └── index.ts          contextBridge: exposes typed `window.amphix` over IPC
├── server/                   Web host
│   ├── app.ts                HTTP server: token sign-in, /api/rpc, /api/events (SSE), static UI
│   └── index.ts              Production entry (`npm run start:web`)
├── shared/
│   ├── ipc.ts                IPC channel names + payload types (single source of truth)
│   ├── api.ts                Builds `AmphixApi` on top of a transport (IPC or HTTP)
│   ├── modelUri.ts           Resolves file references inside a robot's 3D model (unit tested)
│   └── scriptHeader.ts       Parses `# @option` headers of provision scripts (unit tested)
├── src/                      Renderer (React), identical for desktop and web
│   ├── platform.ts           Installs the web transport when no preload ran; `isWeb`
│   ├── App.tsx               Shell: sidebar, page switch, status bar
│   ├── state/robots.tsx      Robot list / status / telemetry context
│   ├── pages/                Dashboard, Robots, Logs, Provision, Settings
│   └── components/           UI primitives, joint chart & table, 3D environment, web folder picker
├── test/                     Vitest unit tests + Playwright e2e
├── build/                    App icons for electron-builder
├── scripts/dev-web.mjs       `npm run dev:web`: web server with Vite middleware
├── electron-builder.json     Packaging config (Win / macOS / Linux)
├── vite.config.ts            Vite + vite-plugin-electron config (`--mode web`: browser build)
└── vite.server.config.ts     Bundles the web server for Node
```

## Architecture

```text
 Renderer (React)               Transport                       Backend (backend/)
 ───────────────────           ─────────────────────────       ──────────────────────────
                     desktop:  ipcRenderer.invoke ─► ipcMain ─┐
 window.amphix.robot.connect ─┤                                ├─► handlers ─► RobotManager ─► RobotDriver
                     web:      fetch POST /api/rpc ──────────┘
                     desktop:  ipcRenderer.on ◄── webContents.send ─┐
 useRobots() ◄────────────────┤                                     ├── broadcast(telemetry:frame)
                     web:      EventSource /api/events ◄── SSE ─────┘
```

- The renderer runs with `contextIsolation: true` and `nodeIntegration: false`.
  It can only reach the backend through the typed `AmphixApi` in
  [`shared/ipc.ts`](shared/ipc.ts), so the same build works in Electron and in a browser.
- Telemetry is pushed at 20 Hz per robot and batched in the renderer once per
  animation frame.

### Adding a feature end-to-end

1. Declare the channel and payload types in `shared/ipc.ts` (and extend `AmphixApi`).
2. Handle it in `backend/handlers.ts` (logic in a module under `backend/`); push
   events go through `broadcast()` from `backend/events.ts`. Both hosts pick it up.
   Only desktop-specific features (native dialogs, the shell) go in
   `electron/main/ipc.ts`, with a fallback in `server/app.ts`.
3. Expose it in `shared/api.ts`.
4. Call `window.amphix.<feature>` from the renderer (check `isWeb` from
   `src/platform.ts` to hide desktop-only UI).

### Adding a real robot transport

Implement `RobotDriver` from `backend/robots/drivers.ts` (`connect`,
`disconnect`, `command`, `onTelemetry`) and register an instance in
`backend/robots/manager.ts`. Native modules such as `serialport` belong in
`dependencies` so Vite keeps them external.

## ROS 2 robots over MQTT

The app does not need ROS 2. Each robot runs the `amphix_forge_bridge` node
(`asr_sdm_robo/src/asr_sdm_tools/amphix_forge_bridge`), which publishes to an MQTT broker; the
app connects to the same broker. The broker can run on the robot (LAN) or on a shared server /
in the cloud (remote access, several robots): both sides only connect outbound to it. Broker
setup, ACLs and topics are described in the bridge's README.

**Robots → Add broker**: the dialog broadcasts on UDP 47800 and lists LAN robots with the broker
they use; pick one or type a broker address (`mqtt://host:1883`, `mqtts://host:8883`,
`ws://` / `wss://`), add credentials, and every robot announced on that broker joins the robot
list with its presence (online / offline, from the bridge's last will) and last known state.
**Connect** starts its 20 Hz telemetry (the bridge only streams while an app is watching).
Brokers and their passwords are saved in `<data-dir>/brokers.json` (owner-only). In the web
version the MQTT connection and the LAN scan run on the server's machine.

| Topic under `amphix/v1/robots/<id>/` | Used for |
| --- | --- |
| `info` (retained) | Name, model, joints, limits |
| `status` (retained, last will) | Online / offline |
| `state` (retained) | Last known mode / battery, shown in the robot list |
| `telemetry` + `watch` | Dashboard stream, only while connected |
| `cloud`, `objects` | 3D environment: point cloud and recognised objects, only while connected |
| `image/<ROS topic>` | Video: frames of the chosen image topic, only while it is shown |
| `model/manifest`, `model/blob/<sha256>/<part>` (retained) | 3D environment: the robot's URDF and meshes, downloaded once |
| `command` → `result/<client>` | Home / Run / Stop / E-STOP and the bridge's reply; also the list of image topics |

| Dashboard | ROS 2 source (bridge defaults) |
| --- | --- |
| Joints, limits | `/control/joint_states` (`sensor_msgs/JointState`), limits from `/robot/robot_description` |
| Robot in the 3D environment | URDF from `/robot/robot_description` with its visual meshes, posed by the joints above |
| Video | Any `sensor_msgs/Image` or `sensor_msgs/CompressedImage` topic, see below |
| Battery | `/battery_state` (`sensor_msgs/BatteryState`) |
| Temperature | `sensor_msgs/Temperature` topic if configured, else the robot's CPU temperature |
| Mode | `/amphix_forge/mode` (`std_msgs/String`) if published, else tracked from commands |
| Home / Run / Stop / E-STOP | published on `/amphix_forge/command` (`std_msgs/String`) and `/amphix_forge/estop` (`std_msgs/Bool`) |

### Camera images

The **Video** panel on a robot's page works like ROS's `rqt_image_view`. The list holds the image
topics that somebody publishes on the robot (cameras, depth, debug pictures); the button next to it
scans for them again. Pick one to see it, turn it by 90°, save the current picture as PNG, or view
it full screen. The app remembers topic and rotation per robot.

- Only the topic on screen is sent: the bridge subscribes to it when a viewer picks it and stops when
  the last one leaves.
- Raw images arrive as JPEG, by default at up to 10 Hz and 1280 px wide. Rate, size and quality are
  parameters of the bridge (`image_rate`, `image_max_width`, `image_quality`). `CompressedImage`
  topics are passed on as they are.
- Depth images (`16UC1`, `32FC1`) run from black (near) to white (far), points without depth are
  black. The range follows each image unless the bridge's `image_depth_max` fixes it.
- The simulated arm has two test-pattern topics to try the panel without ROS.

It needs an `amphix_forge_bridge` that can send images; the panel says so when the robot's is older.

### The robot in the 3D environment

A robot is drawn from its own URDF: the app holds no robot models. On **Connect** it reads the
model's manifest from the broker, downloads the files it does not have yet (a few MB, compressed)
and checks each against its SHA-256. They are kept in `<data-dir>/models/`, named by content, so
later connects and robots of the same build need no download. When the URDF or a mesh changes on the
robot, the new model appears by itself.

`src/components/urdf.ts` builds the model with [urdf-loader](https://github.com/gkjohnson/urdf-loaders)
(OBJ with MTL and textures, and STL; visuals only) and `UrdfModel.tsx` poses it from the telemetry.
The pose is what `/control/joint_states` says: if a controller publishes computed joint angles there,
that is what you see, not measured ones. Joint limits of the URDF are not applied. Robots that send
no model are drawn as an orange marker. **Settings → Layer Menu → Robot Model** hides the robot.

## Provision script options

When you select a script on the **Provision** page, the app reads the comment
block at the top of the file (up to the first line of code) and builds a form
from it. Each option's value is passed to the script as an environment variable
of the same name, and the app remembers the last values used for each script.

```bash
#!/usr/bin/env bash
# @title       Flash controller firmware
# @description Flashes the motor controller over serial.
# @description Repeat the tag for more lines.
#
# @option PORT    select:/dev/ttyUSB0|/dev/ttyACM0  "Serial port"  /dev/ttyUSB0
# @option BAUD    number:9600..921600               "Baud rate"    115200 -- Must match the bootloader
# @option VERIFY  bool                              "Verify after flashing"  true
# @option HOST    string                            "Robot host"   "robot 1.local"
set -euo pipefail

echo "Flashing via $PORT at $BAUD baud (verify=$VERIFY, host=$HOST)"
```

Syntax: `# @option NAME TYPE "Label" [DEFAULT] [-- help text]`

| Type | Field | Value passed |
| --- | --- | --- |
| `string` | text box | as typed |
| `number`, `number:MIN..MAX` | number box (either bound optional) | the number as typed; may be left empty (not set) |
| `bool` | checkbox | `true` / `false` |
| `select:A\|B\|C` | dropdown (quote the whole type for choices with spaces: `"select:Fast mode\|Safe mode"`) | the chosen item |

Quote the label or default if it contains spaces. Values are checked again in
the main process before the script starts. Header lines that cannot be parsed
show up as warnings under the form. Reserved variables such as `PATH`, `HOME`
and `LD_*` cannot be used as option names.

## Web version

The web version serves the same UI to a browser. The backend (robots, logs,
provision scripts) runs in the server process, on the server's machine.

```bash
npm run build:web
npm run start:web -- --port 5180      # or: node dist-server/index.js --help
```

On startup the server prints a link such as
`http://127.0.0.1:5180/?token=…`. Open it once; the server exchanges the token
for an HttpOnly cookie. The token is stored in `<data-dir>/web-token` (created
on first run, owner-only) and survives restarts; delete the file to rotate it.

| Option | Env | Default |
| --- | --- | --- |
| `--host` | `AMPHIX_WEB_HOST` | `127.0.0.1` |
| `--port` | `AMPHIX_WEB_PORT` | `5180` |
| `--data-dir` | `AMPHIX_DATA_DIR` | same folder as the desktop app, so both share the default provision folder |
| `--token` | `AMPHIX_WEB_TOKEN` | contents of `<data-dir>/web-token` |
| `--cert`, `--key` | `AMPHIX_WEB_CERT`, `AMPHIX_WEB_KEY` | none (plain HTTP) |

For development, `npm run dev:web` runs the server with the UI served by Vite
(HMR for `src/`; restart it after changing `backend/` or `server/`).

Differences from the desktop app:

- **Choose folder** opens a built-in folder browser (path box, `..`, sub-folders,
  default folder) listing folders on the server's machine, where scripts run,
  instead of the native dialog. **Open** (file manager) and the updater are hidden. Update the web
  version by redeploying the server.
- Settings shows the server's platform and Node.js version instead of
  Electron/Chromium.

> **Security.** A signed-in browser can run provision scripts (arbitrary bash)
> and browse the server's filesystem as the user running the server, and can
> command the robots. The server binds to `127.0.0.1` by default. Only use
> `--host 0.0.0.0` on a trusted network, keep the token secret, and pass
> `--cert`/`--key` so the token and cookie are not sent in clear text. Behind a
> reverse proxy, forward the original `Host` header (cross-origin API calls are
> refused) and disable response buffering for `/api/events`.

## Packaging and releases

`npm run build` writes installers to `release/<version>/`: NSIS on Windows,
DMG/ZIP on macOS, AppImage/DEB on Linux. Auto-update reads GitHub releases from
`AmpRobo/amphix_forge` (see `electron-builder.json`).

## License

[Apache-2.0](LICENSE)
