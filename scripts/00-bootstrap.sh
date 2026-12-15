#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

# 1. Install required host packages (flex, bison, texinfo, ninja, cmake)
MISSING_PKGS=()
for cmd_pkg in "flex:flex" "bison:bison" "makeinfo:texinfo" "ninja:ninja-build" "cmake:cmake" "curl:curl"; do
  cmd="${cmd_pkg%%:*}"
  pkg="${cmd_pkg##*:}"
  if ! command -v "$cmd" >/dev/null 2>&1; then
    MISSING_PKGS+=("$pkg")
  fi
done

if [[ ${#MISSING_PKGS[@]} -gt 0 ]]; then
  echo "==> Installing missing system packages: ${MISSING_PKGS[*]}..."
  if command -v apt-get >/dev/null 2>&1; then
    sudo apt-get update
    sudo apt-get install -y "${MISSING_PKGS[@]}"
  else
    echo "Error: Please install ${MISSING_PKGS[*]} manually." >&2
    exit 1
  fi
fi

# 2. Initialize upstream submodules (toolchain, llvm-project, binutils-gdb)
echo "==> Initializing git submodules..."
git submodule update --init --recursive --depth 1

# 3. Install & activate Emscripten SDK in ./emsdk
if [[ ! -f "$ROOT_DIR/emsdk/emsdk_env.sh" ]]; then
  echo "==> Cloning emsdk..."
  git clone --depth 1 https://github.com/emscripten-core/emsdk.git "$ROOT_DIR/emsdk"
fi

if [[ ! -d "$ROOT_DIR/emsdk/upstream/emscripten" ]]; then
  echo "==> Installing latest Emscripten SDK..."
  "$ROOT_DIR/emsdk/emsdk" install latest
  "$ROOT_DIR/emsdk/emsdk" activate latest
fi

# 4. Download prebuilt v15.0 CEdev sysroot (include, lib, meta)
if [[ ! -d "$ROOT_DIR/CEdev-toolchain/CEdev/lib" ]]; then
  echo "==> Downloading CEdev v15.0 sysroot..."
  curl -fsSL "https://github.com/CE-Programming/toolchain/releases/download/v15.0/CEdev-Linux.tar.gz" \
    -o "$ROOT_DIR/CEdev-Linux.tar.gz"
  mkdir -p "$ROOT_DIR/CEdev-toolchain"
  tar -xzf "$ROOT_DIR/CEdev-Linux.tar.gz" -C "$ROOT_DIR/CEdev-toolchain"
  rm -f "$ROOT_DIR/CEdev-Linux.tar.gz"
fi

echo "==> Bootstrap complete. Run 'make all' to build the WASM toolchain."