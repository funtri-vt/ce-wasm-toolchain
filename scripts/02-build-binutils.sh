#!/usr/bin/env bash
set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/common.sh"
require_emscripten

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
    MAKEINFO=true \
    CFLAGS="$EM_COMMON_CFLAGS" \
    CXXFLAGS="$EM_COMMON_CFLAGS" \
    LDFLAGS="$EM_COMMON_LDFLAGS"
fi

echo "==> Compiling gas (assembler) and ld (linker)..."
emmake make all-gas all-ld -j"$JOBS" MAKEINFO=true LDFLAGS="$EM_COMMON_LDFLAGS"

cp "$BINUTILS_BUILD/gas/as-new.js"   "$WASM_DIST/z80-none-elf-as.js"
cp "$BINUTILS_BUILD/gas/as-new.wasm" "$WASM_DIST/z80-none-elf-as.wasm"
cp "$BINUTILS_BUILD/ld/ld-new.js"    "$WASM_DIST/z80-none-elf-ld.js"
cp "$BINUTILS_BUILD/ld/ld-new.wasm"  "$WASM_DIST/z80-none-elf-ld.wasm"

echo "Binutils WASM artifacts written to $WASM_DIST"