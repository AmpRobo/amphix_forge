#!/usr/bin/env bash
#
# AmphiX Forge - development environment setup
#
# Installs everything needed to develop, test and package the app:
#   1. OS packages  - compiler toolchain (for native npm modules), Electron runtime
#                     libraries, Xvfb (headless e2e), packaging tools (deb/AppImage)
#   2. Node.js      - via nvm, version pinned in .nvmrc (skipped if a matching Node exists)
#   3. npm deps     - from package-lock.json, plus the Electron binary. Includes the 3D
#                     environment's libraries: three, @react-three/fiber, @react-three/drei
#                     and urdf-loader (draws a robot from the URDF and meshes it sends)
#   4. Linux checks - Chromium sandbox (AppArmor), AppImage FUSE runtime,
#                     Intel iGPU VA-API (hardware video) driver
#   5. Verification - typecheck + unit tests
#
# Supported: Ubuntu/Debian (apt), Fedora/RHEL (dnf), macOS. Safe to re-run.
#
# Usage: ./setup-dev-env.sh [options]   (see --help)

set -Eeuo pipefail

NVM_VERSION="v0.41.0"
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
NODE_VERSION="$(tr -d '[:space:]' < "$ROOT/.nvmrc" 2>/dev/null || echo 22)"
NODE_MAJOR="${NODE_VERSION%%.*}"

# What the Robots page's 3D environment needs. npm installs them with everything else (versions:
# package.json / package-lock.json); listed here so that an outdated node_modules is noticed.
VIEW3D_PKGS=(three @react-three/fiber @react-three/drei urdf-loader)

SKIP_SYSTEM=0
SKIP_NODE=0
SKIP_NPM=0
VERIFY=1
SANDBOX_FIX=0
VAAPI_FIX=1
ASSUME_YES=0

# ------------------------------------------------------------------ output

if [[ -t 1 ]]; then
  C_BLUE=$'\033[1;34m' C_GREEN=$'\033[1;32m' C_YELLOW=$'\033[1;33m' C_RED=$'\033[1;31m' C_OFF=$'\033[0m'
else
  C_BLUE='' C_GREEN='' C_YELLOW='' C_RED='' C_OFF=''
fi
step() { printf '\n%s==>%s %s\n' "$C_BLUE" "$C_OFF" "$*"; }
ok()   { printf '%s  ✓%s %s\n' "$C_GREEN" "$C_OFF" "$*"; }
warn() { printf '%s  !%s %s\n' "$C_YELLOW" "$C_OFF" "$*" >&2; }
die()  { printf '%s  ✗%s %s\n' "$C_RED" "$C_OFF" "$*" >&2; exit 1; }

on_err() { die "Failed at line $1: $2"; }
strict() { set -Eeuo pipefail; trap 'on_err $LINENO "$BASH_COMMAND"' ERR; }
# nvm's shell functions are not compatible with errexit/nounset; run them relaxed.
relaxed() { trap - ERR; set +Eeu; "$@"; local rc=$?; strict; return $rc; }
strict

usage() {
  cat <<EOF
Usage: ./setup-dev-env.sh [options]

Options:
  --skip-system    Do not install OS packages (no sudo needed)
  --skip-node      Do not install nvm / Node.js (use the node already on PATH)
  --skip-npm       Do not install npm dependencies
  --no-verify      Skip the typecheck + unit test run at the end
  --sandbox-fix    Ubuntu 23.10+: install an AppArmor profile so Electron's
                   Chromium sandbox works for this checkout (needs sudo)
  --no-vaapi-fix   Ubuntu + Intel iGPU: do NOT auto-install the newer VA-API driver.
                   By default, when 'vainfo' fails or is missing, the script adds
                   Intel's graphics PPA (ppa:kobuk-team/intel-graphics), upgrades
                   libva + the iHD driver and adds you to the render/video groups.
                   Fixes "vaInitialize failed" on new GPUs such as Lunar Lake.
  -y, --yes        Do not prompt (passes -y to the package manager)
  -h, --help       Show this help

Node.js version is read from .nvmrc (currently: ${NODE_VERSION}).
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --skip-system) SKIP_SYSTEM=1 ;;
    --skip-node)   SKIP_NODE=1 ;;
    --skip-npm)    SKIP_NPM=1 ;;
    --no-verify)   VERIFY=0 ;;
    --sandbox-fix) SANDBOX_FIX=1 ;;
    --no-vaapi-fix) VAAPI_FIX=0 ;;
    -y|--yes)      ASSUME_YES=1 ;;
    -h|--help)     usage; exit 0 ;;
    *) usage >&2; die "Unknown option: $1" ;;
  esac
  shift
done

cd "$ROOT"

# ------------------------------------------------------------------ helpers

have() { command -v "$1" >/dev/null 2>&1; }

SUDO=''
need_sudo() {
  if [[ $EUID -eq 0 ]]; then SUDO=''
  elif have sudo; then SUDO='sudo'
  else die "Root privileges are required for OS packages. Install sudo or re-run with --skip-system."
  fi
}

OS="$(uname -s)"
PKG=''
if [[ "$OS" == "Linux" ]]; then
  if have apt-get; then PKG=apt
  elif have dnf; then PKG=dnf
  fi
fi

# ------------------------------------------------------------------ 1. OS packages

# Debian/Ubuntu renamed many libs with a t64 suffix (Ubuntu 24.04+, Debian 13+).
apt_pick() {
  local name cand
  for name in "$@"; do
    cand="$(apt-cache policy "$name" 2>/dev/null | awk '/Candidate:/ {print $2}')"
    if [[ -n "$cand" && "$cand" != "(none)" ]]; then
      echo "$name"; return
    fi
  done
  warn "No installable candidate among: $*" ; return 0
}

install_apt() {
  need_sudo
  local yes=()
  [[ $ASSUME_YES -eq 1 ]] && yes=(-y)

  local pkgs=(
    # toolchain for native node modules (node-gyp) + nvm
    build-essential python3 git curl ca-certificates
    # Electron / Chromium runtime libraries
    libnss3 libgbm1 libxss1 libnotify4 libsecret-1-0 libxkbcommon0
    libxcomposite1 libxdamage1 libxrandr2 libdrm2 libxshmfence1
    "$(apt_pick libgtk-3-0t64 libgtk-3-0)"
    "$(apt_pick libasound2t64 libasound2)"
    "$(apt_pick libatk-bridge2.0-0t64 libatk-bridge2.0-0)"
    "$(apt_pick libcups2t64 libcups2)"
    # headless e2e tests (Playwright + Electron)
    xvfb
    # electron-builder: .deb target, and FUSE to run the produced AppImage
    fakeroot dpkg "$(apt_pick libfuse2t64 libfuse2)"
  )
  local filtered=()
  for p in "${pkgs[@]}"; do [[ -n "$p" ]] && filtered+=("$p"); done

  $SUDO apt-get update
  DEBIAN_FRONTEND=noninteractive $SUDO apt-get install "${yes[@]}" --no-install-recommends "${filtered[@]}"
}

install_dnf() {
  need_sudo
  local yes=()
  [[ $ASSUME_YES -eq 1 ]] && yes=(-y)
  $SUDO dnf install "${yes[@]}" \
    gcc-c++ make python3 git curl ca-certificates \
    gtk3 nss alsa-lib libXScrnSaver libnotify libsecret cups-libs mesa-libgbm \
    libxkbcommon libXcomposite libXdamage libXrandr libdrm at-spi2-atk \
    xorg-x11-server-Xvfb \
    fakeroot dpkg fuse-libs
}

install_macos() {
  if ! xcode-select -p >/dev/null 2>&1; then
    xcode-select --install || true
    die "Xcode Command Line Tools are being installed. Re-run this script when that finishes."
  fi
  ok "Xcode Command Line Tools present"
}

if [[ $SKIP_SYSTEM -eq 0 ]]; then
  step "Installing OS packages"
  case "$OS/$PKG" in
    Linux/apt) install_apt ;;
    Linux/dnf) install_dnf ;;
    Darwin/*)  install_macos ;;
    Linux/*)   warn "Unsupported package manager. Install manually: C/C++ toolchain, python3, git, curl,"
               warn "GTK3, NSS, ALSA, libgbm, libXScrnSaver, libnotify, libsecret, Xvfb, fakeroot, libfuse2." ;;
    *)         die "Unsupported OS: $OS (on Windows, install Node ${NODE_MAJOR}+ and run 'npm ci')." ;;
  esac
  ok "OS packages done"
else
  step "Skipping OS packages (--skip-system)"
fi

# ------------------------------------------------------------------ 2. Node.js

node_major() { node -p 'process.versions.node.split(".")[0]' 2>/dev/null || echo 0; }

shell_rc() {
  case "$(basename "${SHELL:-bash}")" in
    zsh) echo "$HOME/.zshrc" ;;
    *)   echo "$HOME/.bashrc" ;;
  esac
}

source_nvm() {
  # --no-use: skip nvm's auto "use default", which returns non-zero when no
  # Node version is installed/aliased yet (always the case on a fresh nvm).
  # shellcheck disable=SC1091
  . "$NVM_DIR/nvm.sh" --no-use
  type nvm >/dev/null 2>&1 || { echo "nvm did not load from $NVM_DIR/nvm.sh" >&2; return 1; }
}
load_nvm() {
  export NVM_DIR="${NVM_DIR:-$HOME/.nvm}"
  relaxed source_nvm
}

if [[ $SKIP_NODE -eq 0 ]]; then
  step "Setting up Node.js ${NODE_VERSION}"
  export NVM_DIR="${NVM_DIR:-$HOME/.nvm}"

  if [[ -s "$NVM_DIR/nvm.sh" ]]; then
    load_nvm
    ok "nvm found at $NVM_DIR"
  elif have node && [[ "$(node_major)" -ge "$NODE_MAJOR" ]]; then
    ok "Using existing Node.js $(node -v) at $(command -v node)"
  else
    have git || die "git is required to install nvm (run without --skip-system, or install git)."
    git clone --quiet --depth 1 --branch "$NVM_VERSION" https://github.com/nvm-sh/nvm.git "$NVM_DIR"
    rc="$(shell_rc)"
    if ! grep -q 'NVM_DIR' "$rc" 2>/dev/null; then
      cat >> "$rc" <<'EOF'

# nvm (Node Version Manager)
export NVM_DIR="$HOME/.nvm"
[ -s "$NVM_DIR/nvm.sh" ] && \. "$NVM_DIR/nvm.sh"
[ -s "$NVM_DIR/bash_completion" ] && \. "$NVM_DIR/bash_completion"
EOF
      ok "Added nvm init to $rc"
    fi
    load_nvm
    ok "Installed nvm $NVM_VERSION"
  fi

  if type nvm >/dev/null 2>&1; then
    relaxed nvm install "$NODE_VERSION" >/dev/null || die "nvm install $NODE_VERSION failed"
    relaxed nvm use "$NODE_VERSION" >/dev/null
    if [[ "$(relaxed nvm version default 2>/dev/null || true)" == N/A ]]; then
      relaxed nvm alias default "$NODE_VERSION" >/dev/null
    fi
  fi
  ok "Node.js $(node -v), npm $(npm -v)"
else
  step "Skipping Node.js setup (--skip-node)"
  have node || die "node is not on PATH."
fi

[[ "$(node_major)" -ge "$NODE_MAJOR" ]] || die "Node.js ${NODE_MAJOR}+ required, found $(node -v)."

# ------------------------------------------------------------------ 3. npm dependencies

if [[ $SKIP_NPM -eq 0 ]]; then
  step "Installing npm dependencies"
  if [[ -f package-lock.json ]]; then
    npm ci --no-fund
  else
    # npm 10's resolver crashes on this dependency tree; npm 11 resolves it fine.
    npx --yes npm@11 install --no-fund
  fi
  ok "node_modules ready"

  step "Fetching Electron binary"
  node node_modules/electron/install.js
  ok "Electron $(node -p "require('./node_modules/electron/package.json').version")"
else
  step "Skipping npm dependencies (--skip-npm)"
fi

step "Checking the 3D environment's libraries"
missing_3d=()
for pkg in "${VIEW3D_PKGS[@]}"; do
  if [[ -f "node_modules/$pkg/package.json" ]]; then
    ok "$pkg $(node -p "require('./node_modules/$pkg/package.json').version")"
  else
    missing_3d+=("$pkg")
  fi
done
if [[ ${#missing_3d[@]} -gt 0 ]]; then
  if [[ $SKIP_NPM -eq 1 ]]; then
    warn "Not installed: ${missing_3d[*]}. Run 'npm ci', or this script without --skip-npm."
  else
    die "npm did not install: ${missing_3d[*]}. Is package-lock.json up to date with package.json?"
  fi
fi

# ------------------------------------------------------------------ 4. Chromium sandbox (Ubuntu 23.10+)

ELECTRON_BIN="$ROOT/node_modules/electron/dist/electron"
APPARMOR_PROFILE="/etc/apparmor.d/amphix-forge-electron"

userns_restricted() {
  [[ "$OS" == Linux ]] &&
    [[ "$(cat /proc/sys/kernel/apparmor_restrict_unprivileged_userns 2>/dev/null || echo 0)" == 1 ]]
}

if userns_restricted && [[ -x "$ELECTRON_BIN" ]]; then
  step "Checking Chromium sandbox support"
  if [[ -f "$APPARMOR_PROFILE" ]] && grep -qF "$ELECTRON_BIN" "$APPARMOR_PROFILE"; then
    ok "AppArmor profile already installed ($APPARMOR_PROFILE)"
  elif [[ $SANDBOX_FIX -eq 1 ]]; then
    need_sudo
    $SUDO tee "$APPARMOR_PROFILE" >/dev/null <<EOF
# Allow the AmphiX Forge dev Electron binary to create user namespaces
# (needed by the Chromium sandbox). Generated by setup-dev-env.sh.
abi <abi/4.0>,
include <tunables/global>

profile amphix-forge-electron "$ELECTRON_BIN" flags=(unconfined) {
  userns,
  include if exists <local/amphix-forge-electron>
}
EOF
    $SUDO apparmor_parser -r "$APPARMOR_PROFILE"
    ok "Installed AppArmor profile $APPARMOR_PROFILE"
  else
    warn "This system restricts unprivileged user namespaces (kernel.apparmor_restrict_unprivileged_userns=1)."
    warn "If 'npm run dev' aborts with a sandbox error, re-run with --sandbox-fix"
    warn "(installs an AppArmor profile scoped to $ELECTRON_BIN)."
  fi
fi

# ------------------------------------------------------------------ 4b. AppImage runtime (FUSE 2)

# AppImages need libfuse.so.2. Ubuntu 22.04+ ships only FUSE 3 by default.
# (no grep -q: it exits early, ldconfig gets SIGPIPE, and pipefail reports failure)
if [[ "$OS" == Linux ]] && have ldconfig && ! ldconfig -p | grep 'libfuse\.so\.2' >/dev/null; then
  warn "libfuse.so.2 is missing, so built AppImages will not start (\"AppImages require FUSE\")."
  if [[ "$PKG" == apt ]]; then
    warn "Fix: sudo apt install $(apt_pick libfuse2t64 libfuse2)"
    warn "Do NOT install the 'fuse' package on Ubuntu: it removes fuse3 and can break the desktop."
  elif [[ "$PKG" == dnf ]]; then
    warn "Fix: sudo dnf install fuse-libs"
  fi
  warn "Or run without FUSE: ./<App>.AppImage --appimage-extract-and-run"
fi

# ------------------------------------------------------------------ 4c. Intel iGPU VA-API driver

# Chromium logs "vaInitialize failed: unknown libva error" when libva cannot load
# a driver for the GPU. It is harmless (falls back to software video decode), but
# on new Intel GPUs (e.g. Lunar Lake, Xe2) the distro driver is often too old:
# Ubuntu 24.04 ships intel-media-driver 24.1 / libva 2.20, which do not support it.

intel_gpu_present() {
  local v
  for v in /sys/class/drm/card*/device/vendor; do
    [[ -r "$v" && "$(cat "$v")" == 0x8086 ]] && return 0
  done
  return 1
}
vaapi_works() { have vainfo && vainfo >/dev/null 2>&1; }
vaapi_works_ihd() { have vainfo && LIBVA_DRIVER_NAME=iHD vainfo >/dev/null 2>&1; }
os_id() { ( . /etc/os-release 2>/dev/null && echo "${ID:-}" ); }

install_intel_vaapi() {
  need_sudo
  local yes=()
  [[ $ASSUME_YES -eq 1 ]] && yes=(-y)

  if ! grep -rqs 'kobuk-team/intel-graphics' /etc/apt/sources.list /etc/apt/sources.list.d/; then
    have add-apt-repository ||
      DEBIAN_FRONTEND=noninteractive $SUDO apt-get install "${yes[@]}" --no-install-recommends software-properties-common
    $SUDO add-apt-repository -y ppa:kobuk-team/intel-graphics
  fi
  $SUDO apt-get update
  # List the libva libs explicitly so they are upgraded together with the driver.
  DEBIAN_FRONTEND=noninteractive $SUDO apt-get install "${yes[@]}" \
    intel-media-va-driver-non-free libva2 libva-drm2 libva-x11-2 libva-wayland2 vainfo

  local g missing=()
  for g in render video; do
    if getent group "$g" >/dev/null && [[ " $(id -nG "$USER") " != *" $g "* ]]; then
      missing+=("$g")
    fi
  done
  if [[ ${#missing[@]} -gt 0 ]]; then
    $SUDO usermod -aG "$(IFS=,; echo "${missing[*]}")" "$USER"
    ok "Added $USER to group(s): ${missing[*]} (log out and back in to apply)"
  fi

  # libva 2.20 maps the 'xe' kernel driver to a non-existent xe_drv_video.so;
  # pin the Intel iHD driver if auto-detection still fails.
  if ! vaapi_works && vaapi_works_ihd && ! grep -qs 'LIBVA_DRIVER_NAME' "$HOME/.profile"; then
    printf '\n# VA-API: use the Intel iHD driver (added by setup-dev-env.sh)\nexport LIBVA_DRIVER_NAME=iHD\n' >> "$HOME/.profile"
    ok "Added 'export LIBVA_DRIVER_NAME=iHD' to ~/.profile"
  fi
}

if [[ "$OS" == Linux ]] && intel_gpu_present; then
  step "Checking Intel GPU hardware video acceleration (VA-API)"
  if vaapi_works; then
    ok "VA-API works"
  elif [[ $VAAPI_FIX -eq 1 && $SKIP_SYSTEM -eq 0 ]]; then
    if [[ "$PKG" == apt && "$(os_id)" == ubuntu ]]; then
      if have vainfo; then warn "vainfo fails: installing a newer Intel VA-API driver"
      else warn "vainfo is not installed: installing the Intel VA-API driver"; fi
      install_intel_vaapi
      if vaapi_works || vaapi_works_ihd; then
        ok "VA-API works (open a new login session to pick up group/env changes)"
      else
        warn "vainfo still fails. Log out and back in (or reboot), then run 'vainfo' to check."
      fi
    else
      warn "VA-API is not working, and the automatic fix only supports Ubuntu. Install a recent"
      warn "Intel media driver manually"
      warn "(Debian: intel-media-va-driver-non-free from non-free; Fedora: intel-media-driver from RPM Fusion)."
    fi
  else
    if have vainfo; then
      warn "VA-API is not working on this Intel GPU (vainfo fails), so 'npm run dev' logs"
    else
      warn "'vainfo' is not installed, so VA-API could not be checked. If 'npm run dev' logs"
    fi
    warn "\"vaInitialize failed: unknown libva error\". This is harmless (software decode is used),"
    warn "but on new GPUs (e.g. Lunar Lake) the distro driver is too old. Skipped the automatic"
    warn "fix (--skip-system / --no-vaapi-fix); re-run without them to install it on Ubuntu."
  fi
fi

# ------------------------------------------------------------------ 5. verify

if [[ $VERIFY -eq 1 && $SKIP_NPM -eq 0 ]]; then
  step "Verifying (typecheck + unit tests)"
  npm run --silent typecheck
  VITE_CONFIG_NATIVE_IGNORE_WARNING=true npx vitest run
  ok "Typecheck and unit tests passed"
fi

step "Done"
cat <<EOF
  Start developing:   npm run dev
  Package installers: npm run build
  End-to-end tests:   npm run test:e2e

EOF
if [[ $SKIP_NODE -eq 0 && -s "${NVM_DIR:-$HOME/.nvm}/nvm.sh" ]]; then
  echo "  Open a new terminal (or run 'source $(shell_rc)') so 'node' is on your PATH."
fi
