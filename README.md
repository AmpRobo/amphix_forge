# AmphiX Forge

AmphiX Robotics Toolkit: a desktop workbench for connecting to, monitoring and
commanding AmphiX robots.

Built with **Electron + Vite + React + TypeScript + Tailwind CSS**, based on
[electron-vite-react](https://github.com/electron-vite/electron-vite-react).

> Status: early scaffold (v0.1.0). Robots are simulated; real transports
> (serial / TCP / ROS 2) plug in behind the same driver interface.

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

Set `AMPHIX_NO_DEVTOOLS=1` to keep DevTools closed during `npm run dev`.
> **npm version note:** `npm ci` / `npm install` from the committed lockfile
> works on npm 10 (bundled with Node 22). Adding or upgrading dependencies,
> which re-resolves the tree, crashes npm 10's resolver on vitest's optional
> peers (`Cannot read properties of null (reading 'edgesOut')`); use npm 11
> for that: `npx npm@11 install <pkg>`.

## Project layout

```text
amphix_forge/
├── electron/                 Main + preload processes (Node.js side)
│   ├── main/
│   │   ├── index.ts          App lifecycle, window creation
│   │   ├── ipc.ts            ipcMain request/response handlers
│   │   ├── logger.ts         Ring-buffer logger, streamed to the UI
│   │   ├── provision.ts      Lists and runs *.sh scripts from a chosen folder
│   │   ├── update.ts         electron-updater wiring (GitHub releases)
│   │   └── robots/
│   │       ├── manager.ts    Robot registry, connection state, telemetry fan-out
│   │       ├── drivers.ts    RobotDriver interface + SimulatedArmDriver
│   │       └── simulation.ts Pure 6-DOF arm simulation (unit tested)
│   └── preload/
│       └── index.ts          contextBridge: exposes typed `window.amphix`
├── shared/
│   ├── ipc.ts                IPC channel names + payload types (single source of truth)
│   └── scriptHeader.ts       Parses `# @option` headers of provision scripts (unit tested)
├── src/                      Renderer (React)
│   ├── App.tsx               Shell: sidebar, page switch, status bar
│   ├── state/robots.tsx      Robot list / status / telemetry context
│   ├── pages/                Dashboard, Robots, Logs, Provision, Settings
│   └── components/           UI primitives, joint chart & table
├── test/                     Vitest unit tests + Playwright e2e
├── build/                    App icons for electron-builder
├── electron-builder.json     Packaging config (Win / macOS / Linux)
└── vite.config.ts            Vite + vite-plugin-electron config
```

## Architecture

```text
 Renderer (React)                Preload                     Main process
 ───────────────────            ──────────────────          ──────────────────────────
 window.amphix.robot.connect ─► ipcRenderer.invoke ───────► ipcMain.handle
                                                             └─ RobotManager ─► RobotDriver
 useRobots() ◄──────────────── ipcRenderer.on ◄──────────── webContents.send(telemetry:frame)
```

- The renderer runs with `contextIsolation: true` and `nodeIntegration: false`.
  It can only reach the main process through the typed `AmphixApi` in
  [`shared/ipc.ts`](shared/ipc.ts).
- Telemetry is pushed at 20 Hz per robot and batched in the renderer once per
  animation frame.

### Adding a feature end-to-end

1. Declare the channel and payload types in `shared/ipc.ts` (and extend `AmphixApi`).
2. Handle it in `electron/main/ipc.ts` (or a new module under `electron/main/`).
3. Expose it in `electron/preload/index.ts`.
4. Call `window.amphix.<feature>` from the renderer.

### Adding a real robot transport

Implement `RobotDriver` from `electron/main/robots/drivers.ts` (`connect`,
`disconnect`, `command`, `onTelemetry`) and register an instance in
`electron/main/robots/manager.ts`. Native modules such as `serialport` belong in
`dependencies` so Vite keeps them external.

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

## Packaging and releases

`npm run build` writes installers to `release/<version>/`: NSIS on Windows,
DMG/ZIP on macOS, AppImage/DEB on Linux. Auto-update reads GitHub releases from
`AmpRobo/amphix_forge` (see `electron-builder.json`).

## License

[Apache-2.0](LICENSE)
