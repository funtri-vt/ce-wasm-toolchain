#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
UPSTREAM_DIR="$ROOT_DIR/upstream"
BUILD_DIR="$ROOT_DIR/build"
DIST_DIR="$ROOT_DIR/dist"
WASM_DIST="$DIST_DIR/wasm"
SYSROOT_DIST="$DIST_DIR/sysroot"
PUBLIC_DIR="$ROOT_DIR/public"

NATIVE_CEDEV="${NATIVE_CEDEV:-$ROOT_DIR/CEdev-toolchain/CEdev}"

JOBS="$(nproc 2>/dev/null || echo 4)"

require_emscripten() {
  if ! command -v emcc >/dev/null 2>&1 && [[ -f "$ROOT_DIR/emsdk/emsdk_env.sh" ]]; then
    # shellcheck disable=SC1091
    EMSDK_QUIET=1 source "$ROOT_DIR/emsdk/emsdk_env.sh"
  fi
  if ! command -v emcc >/dev/null 2>&1; then
    echo "Error: emcc not found. Run 'make bootstrap' first." >&2
    exit 1
  fi
  echo "Using $(emcc --version | head -n 1)"
}

export EM_COMMON_CFLAGS="-O3 -DNDEBUG -msimd128"
export EM_COMMON_LDFLAGS="\
  -O3 \
  -sMODULARIZE=1 \
  -sEXPORT_ES6=1 \
  -sALLOW_MEMORY_GROWTH=1 \
  -sINITIAL_MEMORY=64MB \
  -sMAXIMUM_MEMORY=2GB \
  -sSTACK_SIZE=8MB \
  -sFORCE_FILESYSTEM=1 \
  -lproxyfs.js \
  -sEXPORTED_RUNTIME_METHODS=[\"callMain\",\"FS\",\"PROXYFS\"] \
  -sINVOKE_RUN=0 \
  -sEXIT_RUNTIME=0"