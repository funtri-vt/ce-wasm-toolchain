#!/usr/bin/env bash
set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/common.sh"
require_emscripten

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
BINUTILS_BUILD="$BUILD_DIR/binutils-wasm"
mkdir -p "$BINUTILS_BUILD" "$WASM_DIST"
cd "$BINUTILS_BUILD"

if [[ ! -f Makefile ]]; then
  echo "==> Configuring binutils-gdb for z80-none-elf -> wasm32-emscripten..."
  emconfigure "$UPSTREAM_DIR/binutils-gdb/configure" \
    --target=z80-none-elf \
    --build="$(gcc -dumpmachine)" \
    --host=wasm32-unknown-emscripten \
    --disable-gdb \
    --disable-gdbserver \
    --disable-sim \
    --disable-nls \
    --disable-werror \
    --disable-plugins \
    --disable-shared \
    --enable-static \
    --with-system-zlib=no \
    ac_cv_func_psignal=yes \
    MAKEINFO=true \
    CFLAGS="$EM_COMMON_CFLAGS -DHAVE_PSIGNAL=1" \
    CXXFLAGS="$EM_COMMON_CFLAGS" \
    LDFLAGS="$EM_COMMON_LDFLAGS"
fi

echo "==> Compiling gas (assembler), ld (linker), and strip..."
emmake make all-gas all-ld all-binutils -j"$JOBS" MAKEINFO=true LDFLAGS="$EM_COMMON_LDFLAGS"

# emcc -o <tool> outputs JS to <tool> (without .js) and WASM to <tool>.wasm
for pair in \
  "gas/as-new:z80-none-elf-as" \
  "ld/ld-new:z80-none-elf-ld" \
  "binutils/strip-new:z80-none-elf-strip"; do
  src="${pair%%:*}"
  dst="${pair##*:}"
  if [[ -f "$BINUTILS_BUILD/${src}.js" ]]; then
    cp "$BINUTILS_BUILD/${src}.js" "$WASM_DIST/${dst}.js"
  else
    cp "$BINUTILS_BUILD/${src}"    "$WASM_DIST/${dst}.js"
  fi
  cp "$BINUTILS_BUILD/${src}.wasm" "$WASM_DIST/${dst}.wasm"
done

if [[ -d "$REPO_ROOT/public/wasm" ]]; then
  cp "$WASM_DIST"/z80-none-elf-* "$REPO_ROOT/public/wasm/"
fi

echo "Binutils WASM artifacts written to $WASM_DIST"