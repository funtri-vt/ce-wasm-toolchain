#!/usr/bin/env bash
set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/common.sh"
require_emscripten

TOOLS_SRC="$UPSTREAM_DIR/toolchain/tools"
TOOLS_BUILD="$BUILD_DIR/tools-wasm"
mkdir -p "$TOOLS_BUILD" "$WASM_DIST"

# Copy tools source to build/ so we don't dirty upstream/toolchain with .o/.wasm artifacts
rm -rf "$TOOLS_BUILD"
cp -R "$TOOLS_SRC" "$TOOLS_BUILD"

for tool in cedev-obj convbin convimg convfont; do
  echo "==> Building $tool.wasm..."
  emmake make -C "$TOOLS_BUILD/$tool" clean || true
  emmake make -C "$TOOLS_BUILD/$tool" -j"$JOBS" \
    CC="emcc" \
    CXX="em++" \
    CFLAGS="$EM_COMMON_CFLAGS" \
    CXXFLAGS="$EM_COMMON_CFLAGS -std=c++17" \
    LDFLAGS="$EM_COMMON_LDFLAGS"

  # Locate produced binary (some Makefiles output bin/<tool> or <tool> directly)
  BIN_PATH="$(find "$TOOLS_BUILD/$tool" -maxdepth 2 -type f \( -name "$tool" -o -name "$tool.js" \) | head -n 1)"
  BASE_PATH="${BIN_PATH%.js}"

  cp "${BASE_PATH}.js"   "$WASM_DIST/${tool}.js"
  cp "${BASE_PATH}.wasm" "$WASM_DIST/${tool}.wasm"
done

echo "CE tools WASM artifacts written to $WASM_DIST"